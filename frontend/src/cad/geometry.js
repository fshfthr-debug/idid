// Pure 2D geometry for the CAD model.
// World axes: x right, y up. Angles are degrees, counter-clockwise from +x.
// Points are [x, y] arrays.

export const EPSILON = 1e-9;
export const ANGLE_EPSILON = 1e-7;

export const add = ([ax, ay], [bx, by]) => [ax + bx, ay + by];
export const subtract = ([ax, ay], [bx, by]) => [ax - bx, ay - by];
export const multiply = ([x, y], factor) => [x * factor, y * factor];
export const dot = ([ax, ay], [bx, by]) => ax * bx + ay * by;
export const cross = ([ax, ay], [bx, by]) => ax * by - ay * bx;
export const length = ([x, y]) => Math.hypot(x, y);
export const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
export const midpoint = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];

export function samePoint(a, b, tolerance = 1e-9) {
  return Math.abs(a[0] - b[0]) <= tolerance && Math.abs(a[1] - b[1]) <= tolerance;
}

export function normalizeDegrees(value) {
  const result = ((value % 360) + 360) % 360;
  return Object.is(result, -0) ? 0 : result;
}

/** Angle in degrees from a centre point to a point, in [0, 360). */
export function angleFromCenter(center, point) {
  return normalizeDegrees(Math.atan2(point[1] - center[1], point[0] - center[0]) * 180 / Math.PI);
}

export function rotatePoint(point, center, degrees) {
  const radians = degrees * Math.PI / 180;
  const cos = Math.cos(radians);
  const sin = Math.sin(radians);
  const dx = point[0] - center[0];
  const dy = point[1] - center[1];
  return [center[0] + dx * cos - dy * sin, center[1] + dx * sin + dy * cos];
}

/**
 * Normalise arc angles the same way the backend does: startAngle in [0, 360),
 * endAngle = startAngle + sweep (so endAngle can exceed 360). A zero sweep gives
 * sweep = 0; callers must reject that for a real arc.
 */
export function normalizeArcAngles(startAngle, endAngle) {
  const start = normalizeDegrees(startAngle);
  const endRaw = normalizeDegrees(endAngle);
  const sweep = ((endRaw - start) % 360 + 360) % 360;
  return { startAngle: start, endAngle: start + sweep, sweep };
}

export function arcSweep(arc) {
  return arc.endAngle - arc.startAngle;
}

export function arcPointAt(arc, angleDegrees) {
  const radians = angleDegrees * Math.PI / 180;
  return [
    arc.center[0] + arc.radius * Math.cos(radians),
    arc.center[1] + arc.radius * Math.sin(radians)
  ];
}

export function arcStartPoint(arc) {
  return arcPointAt(arc, arc.startAngle);
}

export function arcEndPoint(arc) {
  return arcPointAt(arc, arc.endAngle);
}

/** True when the angle (degrees) lies on the CCW sweep from startAngle to endAngle. */
export function angleOnArc(angleDegrees, startAngle, endAngle) {
  const sweep = endAngle - startAngle;
  if (sweep >= 360 - ANGLE_EPSILON) return true;
  const offset = normalizeDegrees(angleDegrees - startAngle);
  return offset <= sweep + ANGLE_EPSILON || offset >= 360 - ANGLE_EPSILON;
}

export function closestPointOnSegment(point, a, b) {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len2 = dx * dx + dy * dy;
  if (len2 === 0) return [a[0], a[1]];
  let t = ((point[0] - a[0]) * dx + (point[1] - a[1]) * dy) / len2;
  t = Math.max(0, Math.min(1, t));
  return [a[0] + dx * t, a[1] + dy * t];
}

export function distancePointToSegment(point, a, b) {
  return distance(point, closestPointOnSegment(point, a, b));
}

// --------------------------------------------------------------------------- primitives

/**
 * Break an entity into simple curves: line segments and circular arcs.
 * Point and text entities have no curve primitives.
 */
export function entityPrimitives(entity) {
  if (!entity) return [];
  switch (entity.type) {
    case 'line':
      return [{ kind: 'segment', a: entity.start, b: entity.end }];

    case 'polyline': {
      const vertices = entity.vertices || [];
      const primitives = [];
      for (let i = 0; i < vertices.length - 1; i += 1) {
        primitives.push({ kind: 'segment', a: vertices[i], b: vertices[i + 1] });
      }
      if (entity.closed && vertices.length > 2) {
        primitives.push({ kind: 'segment', a: vertices[vertices.length - 1], b: vertices[0] });
      }
      return primitives;
    }

    case 'circle':
      return [{ kind: 'arc', center: entity.center, radius: entity.radius, startAngle: 0, endAngle: 360 }];

    case 'arc':
      return [{
        kind: 'arc',
        center: entity.center,
        radius: entity.radius,
        startAngle: entity.startAngle,
        endAngle: entity.endAngle
      }];

    default:
      return [];
  }
}

// --------------------------------------------------------------------------- intersections

function pushUnique(points, point, tolerance = 1e-6) {
  if (!points.some(existing => samePoint(existing, point, tolerance))) points.push(point);
}

export function intersectSegmentSegment(a, b, c, d) {
  const r = subtract(b, a);
  const s = subtract(d, c);
  const rLen = length(r);
  const sLen = length(s);
  if (rLen === 0 || sLen === 0) return [];
  const rxs = cross(r, s);
  if (Math.abs(rxs) <= 1e-12 * rLen * sLen) return []; // parallel or collinear
  const qp = subtract(c, a);
  const t = cross(qp, s) / rxs;
  const u = cross(qp, r) / rxs;
  const tolerance = 1e-9;
  if (t < -tolerance || t > 1 + tolerance || u < -tolerance || u > 1 + tolerance) return [];
  const clamped = Math.max(0, Math.min(1, t));
  return [add(a, multiply(r, clamped))];
}

export function intersectSegmentArc(a, b, arc) {
  const r = subtract(b, a);
  const A = dot(r, r);
  if (A === 0) return [];
  const f = subtract(a, arc.center);
  const B = 2 * dot(f, r);
  const R2 = arc.radius * arc.radius;
  const C = dot(f, f) - R2;
  const disc = B * B - 4 * A * C;
  const tolerance = 1e-9 * Math.max(1, A, R2);
  if (disc < -tolerance) return [];
  const root = Math.sqrt(Math.max(0, disc));
  const tValues = root === 0 ? [-B / (2 * A)] : [(-B - root) / (2 * A), (-B + root) / (2 * A)];
  const points = [];
  tValues.forEach(t => {
    if (t < -1e-9 || t > 1 + 1e-9) return;
    const clamped = Math.max(0, Math.min(1, t));
    const point = add(a, multiply(r, clamped));
    const angle = angleFromCenter(arc.center, point);
    if (angleOnArc(angle, arc.startAngle, arc.endAngle)) pushUnique(points, point);
  });
  return points;
}

export function intersectArcArc(first, second) {
  const d = distance(first.center, second.center);
  const r1 = first.radius;
  const r2 = second.radius;
  const tolerance = 1e-9 * Math.max(1, d, r1, r2);
  if (d <= tolerance) return []; // concentric or the same circle
  if (d > r1 + r2 + tolerance) return [];
  if (d < Math.abs(r1 - r2) - tolerance) return [];
  const a = (r1 * r1 - r2 * r2 + d * d) / (2 * d);
  const h2 = r1 * r1 - a * a;
  if (h2 < -tolerance * tolerance) return [];
  const h = Math.sqrt(Math.max(0, h2));
  const dx = second.center[0] - first.center[0];
  const dy = second.center[1] - first.center[1];
  const base = [
    first.center[0] + a * dx / d,
    first.center[1] + a * dy / d
  ];
  const offset = [-dy * h / d, dx * h / d];
  const candidates = h <= tolerance
    ? [base]
    : [[base[0] + offset[0], base[1] + offset[1]], [base[0] - offset[0], base[1] - offset[1]]];
  const points = [];
  candidates.forEach(point => {
    const angle1 = angleFromCenter(first.center, point);
    if (!angleOnArc(angle1, first.startAngle, first.endAngle)) return;
    const angle2 = angleFromCenter(second.center, point);
    if (!angleOnArc(angle2, second.startAngle, second.endAngle)) return;
    pushUnique(points, point);
  });
  return points;
}

export function intersectPrimitives(first, second) {
  if (!first || !second) return [];
  if (first.kind === 'segment' && second.kind === 'segment') {
    return intersectSegmentSegment(first.a, first.b, second.a, second.b);
  }
  if (first.kind === 'segment' && second.kind === 'arc') {
    return intersectSegmentArc(first.a, first.b, second);
  }
  if (first.kind === 'arc' && second.kind === 'segment') {
    return intersectSegmentArc(second.a, second.b, first);
  }
  if (first.kind === 'arc' && second.kind === 'arc') {
    return intersectArcArc(first, second);
  }
  return [];
}

/** All intersection points between two entities. */
export function intersectEntities(first, second) {
  const points = [];
  const firstPrimitives = entityPrimitives(first);
  const secondPrimitives = entityPrimitives(second);
  firstPrimitives.forEach(left => {
    secondPrimitives.forEach(right => {
      intersectPrimitives(left, right).forEach(point => pushUnique(points, point));
    });
  });
  return points;
}

// --------------------------------------------------------------------------- closest point

export function closestPointOnPrimitive(primitive, point) {
  if (primitive.kind === 'segment') {
    const closest = closestPointOnSegment(point, primitive.a, primitive.b);
    return { point: closest, distance: distance(point, closest) };
  }
  if (primitive.kind === 'arc') {
    const angle = angleFromCenter(primitive.center, point);
    if (angleOnArc(angle, primitive.startAngle, primitive.endAngle)) {
      const onCircle = arcPointAt(primitive, angle);
      return { point: onCircle, distance: distance(point, onCircle) };
    }
    const start = arcPointAt(primitive, primitive.startAngle);
    const end = arcPointAt(primitive, primitive.endAngle);
    const startDistance = distance(point, start);
    const endDistance = distance(point, end);
    return startDistance <= endDistance
      ? { point: start, distance: startDistance }
      : { point: end, distance: endDistance };
  }
  return null;
}

/** Closest point on an entity to a point. Point and text use their insertion position. */
export function closestPointOnEntity(entity, point) {
  if (!entity) return null;
  if (entity.type === 'point' || entity.type === 'text') {
    return { point: [entity.position[0], entity.position[1]], distance: distance(point, entity.position) };
  }
  let best = null;
  entityPrimitives(entity).forEach(primitive => {
    const found = closestPointOnPrimitive(primitive, point);
    if (found && (!best || found.distance < best.distance)) best = found;
  });
  return best;
}

// --------------------------------------------------------------------------- bounds

/** Tight bounding box for lines, polylines, circles and arcs. Text width is an estimate. */
export function entityBounds(entity) {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const include = point => {
    minX = Math.min(minX, point[0]);
    minY = Math.min(minY, point[1]);
    maxX = Math.max(maxX, point[0]);
    maxY = Math.max(maxY, point[1]);
  };

  switch (entity.type) {
    case 'line':
      include(entity.start);
      include(entity.end);
      break;

    case 'polyline':
      (entity.vertices || []).forEach(include);
      break;

    case 'circle':
      return {
        minX: entity.center[0] - entity.radius,
        minY: entity.center[1] - entity.radius,
        maxX: entity.center[0] + entity.radius,
        maxY: entity.center[1] + entity.radius
      };

    case 'arc': {
      include(arcStartPoint(entity));
      include(arcEndPoint(entity));
      [0, 90, 180, 270].forEach(angle => {
        if (angleOnArc(angle, entity.startAngle, entity.endAngle)) {
          include(arcPointAt(entity, angle));
        }
      });
      break;
    }

    case 'point':
      include(entity.position);
      break;

    case 'text': {
      const width = entity.height * 0.6 * Math.max(1, String(entity.text || '').length);
      return {
        minX: entity.position[0],
        minY: entity.position[1],
        maxX: entity.position[0] + width,
        maxY: entity.position[1] + entity.height
      };
    }

    default:
      return null;
  }
  if (!Number.isFinite(minX) || !Number.isFinite(minY) || !Number.isFinite(maxX) || !Number.isFinite(maxY)) {
    return null;
  }
  return { minX, minY, maxX, maxY };
}

export function boundsOverlap(first, second, margin = 0) {
  if (!first || !second) return false;
  return first.minX <= second.maxX + margin
    && first.maxX >= second.minX - margin
    && first.minY <= second.maxY + margin
    && first.maxY >= second.minY - margin;
}

export function boundsContain(outer, inner, margin = 0) {
  if (!outer || !inner) return false;
  return inner.minX >= outer.minX - margin
    && inner.maxX <= outer.maxX + margin
    && inner.minY >= outer.minY - margin
    && inner.maxY <= outer.maxY + margin;
}

export function pointInBounds(bounds, point, margin = 0) {
  if (!bounds) return false;
  return point[0] >= bounds.minX - margin
    && point[0] <= bounds.maxX + margin
    && point[1] >= bounds.minY - margin
    && point[1] <= bounds.maxY + margin;
}

export function unionBounds(list) {
  let result = null;
  (list || []).forEach(bounds => {
    if (!bounds) return;
    if (!result) {
      result = { ...bounds };
      return;
    }
    result = {
      minX: Math.min(result.minX, bounds.minX),
      minY: Math.min(result.minY, bounds.minY),
      maxX: Math.max(result.maxX, bounds.maxX),
      maxY: Math.max(result.maxY, bounds.maxY)
    };
  });
  return result;
}

/** Bounds of the drawing (visible layers only unless visibleOnly is false). Null when empty. */
export function drawingBounds(drawing, options = {}) {
  const visibleOnly = options.visibleOnly !== false;
  const layerMap = new Map((drawing.layers || []).map(layer => [layer.name.toLowerCase(), layer]));
  const boxes = [];
  (drawing.entities || []).forEach(entity => {
    if (visibleOnly) {
      const layer = layerMap.get(String(entity.layer).toLowerCase());
      if (layer && layer.visible === false) return;
    }
    const bounds = entityBounds(entity);
    if (bounds) boxes.push(bounds);
  });
  return unionBounds(boxes);
}

export function boundsCenter(bounds) {
  return [(bounds.minX + bounds.maxX) / 2, (bounds.minY + bounds.maxY) / 2];
}

// --------------------------------------------------------------------------- rigid transforms

export function translateEntity(entity, dx, dy) {
  const move = point => [point[0] + dx, point[1] + dy];
  switch (entity.type) {
    case 'line':
      return { ...entity, start: move(entity.start), end: move(entity.end) };
    case 'polyline':
      return { ...entity, vertices: entity.vertices.map(move) };
    case 'circle':
    case 'arc':
      return { ...entity, center: move(entity.center) };
    case 'point':
    case 'text':
      return { ...entity, position: move(entity.position) };
    default:
      return { ...entity };
  }
}

/** Rotate an entity around a centre point. Text position rotates; text stays horizontal. */
export function rotateEntity(entity, center, degrees) {
  const turn = point => rotatePoint(point, center, degrees);
  switch (entity.type) {
    case 'line':
      return { ...entity, start: turn(entity.start), end: turn(entity.end) };
    case 'polyline':
      return { ...entity, vertices: entity.vertices.map(turn) };
    case 'circle':
      return { ...entity, center: turn(entity.center) };
    case 'arc': {
      const angles = normalizeArcAngles(entity.startAngle + degrees, entity.endAngle + degrees);
      return {
        ...entity,
        center: turn(entity.center),
        startAngle: angles.startAngle,
        endAngle: angles.endAngle
      };
    }
    case 'point':
    case 'text':
      return { ...entity, position: turn(entity.position) };
    default:
      return { ...entity };
  }
}
