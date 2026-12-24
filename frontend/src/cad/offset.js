// Parallel offset for lines, polylines, circles and arcs.
//
// offsetEntity(entity, distance, sidePoint) makes a parallel copy of an entity.
// distance is the distance in drawing units. sidePoint (any point) selects the side:
// the copy goes to the side of the point. Without sidePoint the copy goes to the
// left of a line (or outward for circles and arcs). Nothing is guessed from pixels.

import {
  add,
  closestPointOnSegment,
  cross,
  distance,
  length,
  multiply,
  subtract
} from './geometry';

/** Which side of the entity the side point lies on: +1 (left / outside) or -1. */
export function offsetSideSign(entity, sidePoint) {
  if (!entity || !sidePoint) return 1;
  switch (entity.type) {
    case 'line': {
      const direction = subtract(entity.end, entity.start);
      return cross(direction, subtract(sidePoint, entity.start)) < 0 ? -1 : 1;
    }

    case 'circle':
    case 'arc':
      return distance(sidePoint, entity.center) >= entity.radius ? 1 : -1;

    case 'polyline': {
      const vertices = entity.vertices || [];
      const count = entity.closed ? vertices.length : vertices.length - 1;
      let best = null;
      for (let i = 0; i < count; i += 1) {
        const a = vertices[i];
        const b = vertices[(i + 1) % vertices.length];
        const closest = closestPointOnSegment(sidePoint, a, b);
        const found = distance(sidePoint, closest);
        if (!best || found < best.distance) best = { distance: found, a, b };
      }
      if (!best) return 1;
      return cross(subtract(best.b, best.a), subtract(sidePoint, best.a)) < 0 ? -1 : 1;
    }

    default:
      return 1;
  }
}

function intersectLines(firstA, firstB, secondA, secondB) {
  const d1 = subtract(firstB, firstA);
  const d2 = subtract(secondB, secondA);
  const denominator = cross(d1, d2);
  const scale = Math.max(1, length(d1) * length(d2));
  if (Math.abs(denominator) <= 1e-12 * scale) return null;
  const t = cross(subtract(secondA, firstA), d2) / denominator;
  return add(firstA, multiply(d1, t));
}

function offsetPolyline(entity, signedDistance) {
  const vertices = entity.vertices || [];
  const count = vertices.length;
  if (count < 2) return null;
  const closed = Boolean(entity.closed);
  const segmentCount = closed ? count : count - 1;
  const shifted = [];

  for (let i = 0; i < segmentCount; i += 1) {
    const a = vertices[i];
    const b = vertices[(i + 1) % count];
    const direction = subtract(b, a);
    const segmentLength = length(direction);
    if (segmentLength < 1e-12) {
      shifted.push(null);
      continue;
    }
    const normal = multiply([-direction[1], direction[0]], signedDistance / segmentLength);
    shifted.push({ a: add(a, normal), b: add(b, normal) });
  }

  const result = [];
  for (let i = 0; i < count; i += 1) {
    const incomingIndex = closed ? (i - 1 + count) % count : i - 1;
    const outgoingIndex = closed ? i : i;
    const incoming = incomingIndex >= 0 && incomingIndex < segmentCount ? shifted[incomingIndex] : null;
    const outgoing = outgoingIndex >= 0 && outgoingIndex < segmentCount ? shifted[outgoingIndex] : null;
    if (incoming && outgoing) {
      const join = intersectLines(incoming.a, incoming.b, outgoing.a, outgoing.b);
      result.push(join || outgoing.a);
    } else if (outgoing) {
      result.push(outgoing.a);
    } else if (incoming) {
      result.push(incoming.b);
    } else {
      result.push([vertices[i][0], vertices[i][1]]);
    }
  }

  return { ...entity, vertices: result, closed };
}

/**
 * Offset one entity. Returns a new entity (same id and layer) or null when the
 * offset is impossible (for example a negative radius or an unsupported type).
 */
export function offsetEntity(entity, distanceValue, sidePoint) {
  if (!entity || !Number.isFinite(distanceValue) || distanceValue === 0) return null;
  const sign = sidePoint ? offsetSideSign(entity, sidePoint) : 1;
  const signedDistance = Math.abs(distanceValue) * sign;

  switch (entity.type) {
    case 'line': {
      const direction = subtract(entity.end, entity.start);
      const lineLength = length(direction);
      if (lineLength < 1e-12) return null;
      const normal = multiply([-direction[1], direction[0]], signedDistance / lineLength);
      return { ...entity, start: add(entity.start, normal), end: add(entity.end, normal) };
    }

    case 'circle':
    case 'arc': {
      const radius = entity.radius + signedDistance;
      if (!(radius > 0)) return null;
      return { ...entity, radius };
    }

    case 'polyline':
      return offsetPolyline(entity, signedDistance);

    default:
      return null;
  }
}
