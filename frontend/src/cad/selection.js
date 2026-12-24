// Selection and hit testing in world coordinates.
// The canvas layer turns pointer pixels into world units and calls these functions.

import {
  boundsContain,
  boundsOverlap,
  closestPointOnEntity,
  entityBounds,
  entityPrimitives,
  intersectPrimitives,
  pointInBounds
} from './geometry';
import { isLayerVisible } from './model';

export function rectFromPoints(first, second) {
  return {
    minX: Math.min(first[0], second[0]),
    minY: Math.min(first[1], second[1]),
    maxX: Math.max(first[0], second[0]),
    maxY: Math.max(first[1], second[1])
  };
}

/** True when the point is within tolerance of the entity (world units). */
export function hitTestEntity(entity, point, tolerance = 0) {
  if (!entity) return false;
  if (entity.type === 'text') {
    const bounds = entityBounds(entity);
    if (pointInBounds(bounds, point, tolerance)) return true;
  }
  const closest = closestPointOnEntity(entity, point);
  return Boolean(closest) && closest.distance <= tolerance;
}

/**
 * Return the topmost entity under the point, or null.
 * Hidden layers are skipped. Locked layers can be picked (so the UI can explain them).
 */
export function pickEntity(drawing, point, tolerance = 0, options = {}) {
  const visibleOnly = options.visibleOnly !== false;
  const includeLocked = options.includeLocked !== false;
  const entities = drawing.entities || [];
  for (let i = entities.length - 1; i >= 0; i -= 1) {
    const entity = entities[i];
    if (visibleOnly && !isLayerVisible(drawing, entity.layer)) continue;
    if (!includeLocked) {
      const layer = (drawing.layers || []).find(entry => entry.name.toLowerCase() === String(entity.layer).toLowerCase());
      if (layer && layer.locked) continue;
    }
    if (hitTestEntity(entity, point, tolerance)) return entity;
  }
  return null;
}

function pointInRect(rect, point, margin = 0) {
  return point[0] >= rect.minX - margin
    && point[0] <= rect.maxX + margin
    && point[1] >= rect.minY - margin
    && point[1] <= rect.maxY + margin;
}

function rectEdges(rect) {
  return [
    { kind: 'segment', a: [rect.minX, rect.minY], b: [rect.maxX, rect.minY] },
    { kind: 'segment', a: [rect.maxX, rect.minY], b: [rect.maxX, rect.maxY] },
    { kind: 'segment', a: [rect.maxX, rect.maxY], b: [rect.minX, rect.maxY] },
    { kind: 'segment', a: [rect.minX, rect.maxY], b: [rect.minX, rect.minY] }
  ];
}

function primitivesInsideOrCrossingRect(primitives, rect) {
  const edges = rectEdges(rect);
  return primitives.some(primitive => {
    const ends = primitive.kind === 'segment' ? [primitive.a, primitive.b] : [];
    if (ends.some(point => pointInRect(rect, point))) return true;
    return edges.some(edge => intersectPrimitives(primitive, edge).length > 0);
  });
}

/** True when the whole entity is inside the rectangle (window selection). */
export function entityInWindow(entity, rect) {
  const bounds = entityBounds(entity);
  return Boolean(bounds) && boundsContain(rect, bounds, 1e-9);
}

/** True when the entity is inside or touches the rectangle (crossing selection). */
export function entityCrossesRect(entity, rect) {
  const bounds = entityBounds(entity);
  if (!bounds || !boundsOverlap(rect, bounds, 1e-9)) return false;
  if (entityInWindow(entity, rect)) return true;
  if (entity.type === 'point' || entity.type === 'text') {
    return pointInRect(rect, entity.position, 1e-9);
  }
  return primitivesInsideOrCrossingRect(entityPrimitives(entity), rect);
}

function selectInRect(drawing, rect, predicate, options = {}) {
  const visibleOnly = options.visibleOnly !== false;
  return (drawing.entities || [])
    .filter(entity => {
      if (visibleOnly && !isLayerVisible(drawing, entity.layer)) return false;
      return predicate(entity, rect);
    })
    .map(entity => entity.id);
}

/** Ids of entities that lie fully inside the rectangle. */
export function selectWindow(drawing, rect, options = {}) {
  return selectInRect(drawing, rect, entityInWindow, options);
}

/** Ids of entities that lie inside or cross the rectangle. */
export function selectCrossing(drawing, rect, options = {}) {
  return selectInRect(drawing, rect, entityCrossesRect, options);
}

/** Two point drag: direction decides the selection mode (left to right = window). */
export function selectByDrag(drawing, startPoint, endPoint, options = {}) {
  const rect = rectFromPoints(startPoint, endPoint);
  if (endPoint[0] >= startPoint[0]) return selectWindow(drawing, rect, options);
  return selectCrossing(drawing, rect, options);
}

export function selectAll(drawing, options = {}) {
  const visibleOnly = options.visibleOnly !== false;
  return (drawing.entities || [])
    .filter(entity => !visibleOnly || isLayerVisible(drawing, entity.layer))
    .map(entity => entity.id);
}
