// Trim: cut the part of an entity between its intersections with cutting edges.
//
// trimEntityGeometry(entity, cutters, pickPoint) removes the piece nearest to the
// picked point. It returns an array of new entity shapes (0, 1 or 2 pieces, without
// ids), or null when nothing can be trimmed there. Intersections come from the real
// geometry (lines, polylines, circles, arcs), not from a screen approximation.

import {
  add,
  closestPointOnSegment,
  distance,
  dot,
  intersectEntities,
  multiply,
  normalizeArcAngles,
  normalizeDegrees,
  samePoint,
  subtract
} from './geometry';

const PARAM_EPSILON = 1e-7;

function withoutId(entity) {
  const { id, ...rest } = entity;
  return rest;
}

function uniqueSorted(values, tolerance) {
  const sorted = values.slice().sort((a, b) => a - b);
  const result = [];
  sorted.forEach(value => {
    if (!result.length || Math.abs(value - result[result.length - 1]) > tolerance) result.push(value);
  });
  return result;
}

function trimLine(entity, cutters, pickPoint) {
  const direction = subtract(entity.end, entity.start);
  const lengthSquared = dot(direction, direction);
  if (lengthSquared === 0) return null;
  const paramAt = point => dot(subtract(point, entity.start), direction) / lengthSquared;

  let cuts = [];
  cutters.forEach(cutter => {
    intersectEntities(entity, cutter).forEach(point => cuts.push(paramAt(point)));
  });
  cuts = uniqueSorted(cuts.filter(value => value > PARAM_EPSILON && value < 1 - PARAM_EPSILON), PARAM_EPSILON);
  if (!cuts.length) return null;

  const pick = paramAt(pickPoint);
  if (pick <= PARAM_EPSILON || pick >= 1 - PARAM_EPSILON) return null;
  const bounds = [0, ...cuts, 1];
  let index = -1;
  for (let i = 0; i < bounds.length - 1; i += 1) {
    if (pick > bounds[i] + PARAM_EPSILON && pick < bounds[i + 1] - PARAM_EPSILON) {
      index = i;
      break;
    }
  }
  if (index < 0) return null;

  const a = bounds[index];
  const b = bounds[index + 1];
  const base = withoutId(entity);
  const pointAt = value => add(entity.start, multiply(direction, value));
  const pieces = [];
  if (a > PARAM_EPSILON) pieces.push({ ...base, start: [...entity.start], end: pointAt(a) });
  if (b < 1 - PARAM_EPSILON) pieces.push({ ...base, start: pointAt(b), end: [...entity.end] });
  return pieces;
}

function trimCircle(entity, cutters, pickPoint) {
  const { center, radius } = entity;
  const angleAt = point => normalizeDegrees(
    Math.atan2(point[1] - center[1], point[0] - center[0]) * 180 / Math.PI
  );

  let cuts = [];
  cutters.forEach(cutter => {
    intersectEntities(entity, cutter).forEach(point => cuts.push(angleAt(point)));
  });
  cuts = uniqueSorted(cuts, 1e-6);
  if (cuts.length > 1 && cuts[0] + 360 - cuts[cuts.length - 1] < 1e-6) cuts.pop();
  if (cuts.length < 2) return null;

  const pickAngle = angleAt(pickPoint);
  const count = cuts.length;
  let index = -1;
  for (let i = 0; i < count; i += 1) {
    const a = cuts[i];
    const b = i === count - 1 ? cuts[0] + 360 : cuts[i + 1];
    let pick = pickAngle;
    if (pick < a) pick += 360;
    if (pick > a + 1e-6 && pick < b - 1e-6) {
      index = i;
      break;
    }
  }
  if (index < 0) return null;

  const a = cuts[index];
  const b = index === count - 1 ? cuts[0] + 360 : cuts[index + 1];
  const start = normalizeDegrees(b);
  const sweep = (a + 360) - b;
  if (!(sweep > 1e-6)) return null;
  return [{ ...withoutId(entity), type: 'arc', center: [...center], radius, startAngle: start, endAngle: start + sweep }];
}

function trimArc(entity, cutters, pickPoint) {
  const { center, startAngle, endAngle } = entity;
  const sweep = endAngle - startAngle;
  const offsetOf = point => {
    const angle = Math.atan2(point[1] - center[1], point[0] - center[0]) * 180 / Math.PI;
    const offset = normalizeDegrees(angle - startAngle);
    return offset > 360 - 1e-6 ? 0 : offset;
  };

  let cuts = [];
  cutters.forEach(cutter => {
    intersectEntities(entity, cutter).forEach(point => {
      const offset = offsetOf(point);
      if (offset > PARAM_EPSILON && offset < sweep - PARAM_EPSILON) cuts.push(startAngle + offset);
    });
  });
  cuts = uniqueSorted(cuts, 1e-6);
  if (!cuts.length) return null;

  const pickOffset = offsetOf(pickPoint);
  if (pickOffset <= PARAM_EPSILON || pickOffset >= sweep - PARAM_EPSILON) return null;
  const pick = startAngle + pickOffset;
  const bounds = [startAngle, ...cuts, endAngle];
  let index = -1;
  for (let i = 0; i < bounds.length - 1; i += 1) {
    if (pick > bounds[i] + PARAM_EPSILON && pick < bounds[i + 1] - PARAM_EPSILON) {
      index = i;
      break;
    }
  }
  if (index < 0) return null;

  const makeArc = (from, to) => {
    const angles = normalizeArcAngles(from, to);
    return {
      ...withoutId(entity),
      center: [...entity.center],
      radius: entity.radius,
      startAngle: angles.startAngle,
      endAngle: angles.endAngle
    };
  };
  const pieces = [];
  if (bounds[index] > startAngle + PARAM_EPSILON) pieces.push(makeArc(startAngle, bounds[index]));
  if (bounds[index + 1] < endAngle - PARAM_EPSILON) pieces.push(makeArc(bounds[index + 1], endAngle));
  return pieces;
}

// --------------------------------------------------------------------------- polylines

function polylineGeometry(entity) {
  const vertices = entity.vertices.map(vertex => [vertex[0], vertex[1]]);
  const closed = Boolean(entity.closed) && vertices.length > 2;
  const points = closed ? [...vertices, vertices[0]] : vertices;
  const segments = [];
  let total = 0;
  for (let i = 0; i < points.length - 1; i += 1) {
    const a = points[i];
    const b = points[i + 1];
    const segmentLength = distance(a, b);
    segments.push({ a, b, length: segmentLength, start: total });
    total += segmentLength;
  }
  return { vertices, closed, points, segments, total };
}

function pointAtParam(geometry, value) {
  const { segments, total, closed, points } = geometry;
  if (total === 0) return [...points[0]];
  let position = value;
  if (closed) position = ((position % total) + total) % total;
  else position = Math.max(0, Math.min(total, position));
  for (let i = 0; i < segments.length; i += 1) {
    const segment = segments[i];
    if (segment.length === 0) continue;
    if (position <= segment.start + segment.length + 1e-12) {
      const local = Math.max(0, Math.min(1, (position - segment.start) / segment.length));
      return [
        segment.a[0] + (segment.b[0] - segment.a[0]) * local,
        segment.a[1] + (segment.b[1] - segment.a[1]) * local
      ];
    }
  }
  return [...geometry.points[geometry.points.length - 1]];
}

function paramAtPoint(geometry, point) {
  const { segments } = geometry;
  let best = { param: 0, distance: Infinity };
  segments.forEach(segment => {
    if (segment.length === 0) return;
    const closest = closestPointOnSegment(point, segment.a, segment.b);
    const found = distance(point, closest);
    if (found < best.distance - 1e-12) {
      const direction = subtract(segment.b, segment.a);
      const local = dot(subtract(closest, segment.a), direction) / (segment.length * segment.length);
      best = {
        param: segment.start + Math.max(0, Math.min(1, local)) * segment.length,
        distance: found
      };
    }
  });
  return best;
}

function vertexParams(geometry) {
  const params = [];
  if (geometry.closed) {
    geometry.segments.forEach(segment => params.push(segment.start));
  } else {
    for (let i = 1; i < geometry.vertices.length; i += 1) {
      const segment = geometry.segments[i - 1];
      params.push(segment.start + segment.length);
    }
  }
  return params;
}

// Vertices strictly between s0 and s1, plus both end points. Closed polylines may
// pass s1 > total: the chain then wraps once through the start vertex.
function buildChain(geometry, s0, s1) {
  if (!(s1 - s0 > 1e-9)) return null;
  const values = [];
  vertexParams(geometry).forEach(value => {
    const candidates = geometry.closed ? [value, value + geometry.total] : [value];
    candidates.forEach(candidate => {
      if (candidate > s0 + 1e-9 && candidate < s1 - 1e-9) values.push(candidate);
    });
  });
  values.sort((a, b) => a - b);
  const raw = [pointAtParam(geometry, s0), ...values.map(value => pointAtParam(geometry, value)), pointAtParam(geometry, s1)];
  const cleaned = [];
  raw.forEach(point => {
    if (!cleaned.length || !samePoint(cleaned[cleaned.length - 1], point, 1e-9)) cleaned.push(point);
  });
  return cleaned.length >= 2 ? cleaned : null;
}

function trimPolyline(entity, cutters, pickPoint) {
  const geometry = polylineGeometry(entity);
  if (geometry.total <= 0) return null;
  const epsilon = Math.max(1e-9, geometry.total * 1e-9);

  let cuts = [];
  cutters.forEach(cutter => {
    intersectEntities(entity, cutter).forEach(point => {
      const found = paramAtPoint(geometry, point);
      if (found.distance > 1e-6 * Math.max(1, geometry.total)) return;
      let value = found.param;
      if (geometry.closed) {
        value = ((value % geometry.total) + geometry.total) % geometry.total;
        if (geometry.total - value < epsilon) value = 0;
      }
      cuts.push(value);
    });
  });
  cuts = uniqueSorted(cuts, epsilon);
  if (geometry.closed && cuts.length > 1 && cuts[0] + geometry.total - cuts[cuts.length - 1] < epsilon) cuts.pop();

  const pickResult = paramAtPoint(geometry, pickPoint);
  if (!Number.isFinite(pickResult.distance)) return null;
  const pick = pickResult.param;
  const base = withoutId(entity);
  const pieces = [];

  if (!geometry.closed) {
    cuts = cuts.filter(value => value > epsilon && value < geometry.total - epsilon);
    if (!cuts.length) return null;
    if (pick <= epsilon || pick >= geometry.total - epsilon) return null;
    const bounds = [0, ...cuts, geometry.total];
    let index = -1;
    for (let i = 0; i < bounds.length - 1; i += 1) {
      if (pick > bounds[i] + epsilon && pick < bounds[i + 1] - epsilon) {
        index = i;
        break;
      }
    }
    if (index < 0) return null;
    const a = bounds[index];
    const b = bounds[index + 1];
    if (a > epsilon) {
      const vertices = buildChain(geometry, 0, a);
      if (vertices) pieces.push({ ...base, closed: false, vertices });
    }
    if (b < geometry.total - epsilon) {
      const vertices = buildChain(geometry, b, geometry.total);
      if (vertices) pieces.push({ ...base, closed: false, vertices });
    }
    return pieces;
  }

  if (cuts.length < 2) return null;
  const pickParam = ((pick % geometry.total) + geometry.total) % geometry.total;
  const count = cuts.length;
  let index = -1;
  for (let i = 0; i < count; i += 1) {
    const a = cuts[i];
    const b = i === count - 1 ? cuts[0] + geometry.total : cuts[i + 1];
    let point = pickParam;
    if (point < a) point += geometry.total;
    if (point > a + epsilon && point < b - epsilon) {
      index = i;
      break;
    }
  }
  if (index < 0) return null;
  const a = cuts[index];
  const b = index === count - 1 ? cuts[0] + geometry.total : cuts[index + 1];
  const vertices = buildChain(geometry, b, a + geometry.total);
  if (!vertices) return null;
  return [{ ...base, closed: false, vertices }];
}

/** Remove the piece of an entity nearest to pickPoint. Returns new shapes or null. */
export function trimEntityGeometry(entity, cutters, pickPoint) {
  if (!entity || !Array.isArray(cutters) || !pickPoint) return null;
  const list = cutters.filter(cutter => cutter && cutter !== entity);
  switch (entity.type) {
    case 'line':
      return trimLine(entity, list, pickPoint);
    case 'circle':
      return trimCircle(entity, list, pickPoint);
    case 'arc':
      return trimArc(entity, list, pickPoint);
    case 'polyline':
      return trimPolyline(entity, list, pickPoint);
    default:
      return null;
  }
}
