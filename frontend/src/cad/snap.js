// Object snap and grid snap math.
//
// findSnap() takes a cursor point in world units and a tolerance in world units
// (the canvas converts a pixel tolerance with pixelsToWorld()). It returns the best
// snap point or null. Nothing is snapped to data that does not exist in the drawing.

import {
  arcEndPoint,
  arcPointAt,
  arcStartPoint,
  boundsOverlap,
  closestPointOnEntity,
  distance,
  entityBounds,
  intersectEntities,
  midpoint
} from './geometry';
import { isLayerVisible } from './model';

export const SNAP_MODES = {
  endpoint: true,
  intersection: true,
  midpoint: true,
  center: true,
  nearest: true,
  grid: true
};

export const SNAP_LABELS = {
  endpoint: 'Endpoint',
  midpoint: 'Midpoint',
  center: 'Center',
  intersection: 'Intersection',
  nearest: 'Nearest',
  grid: 'Grid'
};

// Lower number wins when two snap points are both inside the tolerance.
const SNAP_PRIORITY = {
  endpoint: 0,
  intersection: 1,
  midpoint: 2,
  center: 3,
  nearest: 4,
  grid: 5
};

/**
 * Snap points that belong to one entity: endpoints, midpoints and centres.
 * Returned entries are { type, point }.
 */
export function entitySnapPoints(entity) {
  const points = [];
  if (!entity) return points;
  switch (entity.type) {
    case 'line':
      points.push({ type: 'endpoint', point: entity.start });
      points.push({ type: 'endpoint', point: entity.end });
      points.push({ type: 'midpoint', point: midpoint(entity.start, entity.end) });
      break;

    case 'polyline': {
      const vertices = entity.vertices || [];
      vertices.forEach(vertex => points.push({ type: 'endpoint', point: vertex }));
      for (let i = 0; i < vertices.length - 1; i += 1) {
        points.push({ type: 'midpoint', point: midpoint(vertices[i], vertices[i + 1]) });
      }
      if (entity.closed && vertices.length > 2) {
        points.push({ type: 'midpoint', point: midpoint(vertices[vertices.length - 1], vertices[0]) });
      }
      break;
    }

    case 'circle':
      points.push({ type: 'center', point: entity.center });
      break;

    case 'arc':
      points.push({ type: 'endpoint', point: arcStartPoint(entity) });
      points.push({ type: 'endpoint', point: arcEndPoint(entity) });
      points.push({ type: 'midpoint', point: arcPointAt(entity, entity.startAngle + (entity.endAngle - entity.startAngle) / 2) });
      points.push({ type: 'center', point: entity.center });
      break;

    case 'point':
      points.push({ type: 'endpoint', point: entity.position });
      break;

    case 'text':
      points.push({ type: 'endpoint', point: entity.position });
      break;

    default:
      break;
  }
  return points;
}

function gridSnapPoint(cursor, gridSize) {
  if (!Number.isFinite(gridSize) || gridSize <= 0) return null;
  const x = Number((Math.round(cursor[0] / gridSize) * gridSize).toFixed(9));
  const y = Number((Math.round(cursor[1] / gridSize) * gridSize).toFixed(9));
  return [x, y];
}

function isBetter(candidate, best) {
  if (!best) return true;
  const candidateRank = SNAP_PRIORITY[candidate.type];
  const bestRank = SNAP_PRIORITY[best.type];
  if (candidateRank !== bestRank) return candidateRank < bestRank;
  return candidate.distance < best.distance;
}

/**
 * Find the best snap point for the cursor.
 * options:
 *   modes          which snap types are on (default SNAP_MODES)
 *   tolerance      snap distance in world units (default 0: only grid can snap)
 *   gridSize       world units between grid points (needed for grid snap)
 *   excludeIds     entity ids that do not take part (for example the entity being dragged)
 *   layerVisible   optional predicate (entity) => boolean, default uses the drawing layers
 */
export function findSnap(drawing, cursor, options = {}) {
  const modes = { ...SNAP_MODES, ...(options.modes || {}) };
  const tolerance = Number.isFinite(options.tolerance) && options.tolerance >= 0 ? options.tolerance : 0;
  const excludeIds = new Set(options.excludeIds || []);
  const visible = options.layerVisible || (entity => isLayerVisible(drawing, entity.layer));
  const cursorBox = {
    minX: cursor[0] - tolerance,
    maxX: cursor[0] + tolerance,
    minY: cursor[1] - tolerance,
    maxY: cursor[1] + tolerance
  };

  // Bounds narrow the search to entities that can have a snap point near the cursor.
  const nearby = [];
  (drawing.entities || []).forEach(entity => {
    if (excludeIds.has(entity.id)) return;
    if (!visible(entity)) return;
    const bounds = entityBounds(entity);
    if (!bounds || !boundsOverlap(bounds, cursorBox)) return;
    nearby.push({ entity, closest: closestPointOnEntity(entity, cursor) });
  });

  let best = null;
  const consider = candidate => {
    if (!modes[candidate.type]) return;
    // Grid snap always returns a point; object snaps must be inside the tolerance.
    if (candidate.type !== 'grid' && candidate.distance > tolerance + 1e-9) return;
    if (isBetter(candidate, best)) best = candidate;
  };

  nearby.forEach(({ entity }) => {
    entitySnapPoints(entity).forEach(entry => {
      consider({ ...entry, entityId: entity.id, distance: distance(entry.point, cursor) });
    });
  });

  const nearCurve = nearby.filter(({ closest }) => closest && closest.distance <= tolerance + 1e-9);

  if (modes.nearest) {
    nearCurve.forEach(({ entity, closest }) => {
      consider({ type: 'nearest', point: closest.point, entityId: entity.id, distance: closest.distance });
    });
  }

  if (modes.intersection && nearCurve.length > 1) {
    for (let i = 0; i < nearCurve.length; i += 1) {
      for (let j = i + 1; j < nearCurve.length; j += 1) {
        const first = nearCurve[i].entity;
        const second = nearCurve[j].entity;
        if (first.id === second.id) continue;
        intersectEntities(first, second).forEach(point => {
          consider({ type: 'intersection', point, distance: distance(point, cursor) });
        });
      }
    }
  }

  if (modes.grid) {
    const point = gridSnapPoint(cursor, options.gridSize);
    if (point) {
      consider({ type: 'grid', point, distance: distance(point, cursor) });
    }
  }

  return best ? { ...best, label: SNAP_LABELS[best.type] || best.type } : null;
}
