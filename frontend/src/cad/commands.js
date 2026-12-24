// Editing commands for the CAD drawing. Every command is pure:
//   input:  drawing (unchanged) + target ids + parameters
//   output: { drawing, label, selection }
// A command throws CadEditError when it cannot run (locked layer, missing entity, bad input).

import {
  addEntities,
  deleteEntities,
  getEntity,
  isLayerLocked,
  isLayerVisible
} from './model';
import { rotateEntity, translateEntity } from './geometry';
import { offsetEntity } from './offset';
import { trimEntityGeometry } from './trim';

export class CadEditError extends Error {
  constructor(message) {
    super(message);
    this.name = 'CadEditError';
  }
}

function fail(message) {
  throw new CadEditError(message);
}

function isFinitePoint(value) {
  return Array.isArray(value) && value.length === 2
    && Number.isFinite(value[0]) && Number.isFinite(value[1]);
}

function cleanIds(ids) {
  if (!Array.isArray(ids) || !ids.length) fail('Select at least one entity.');
  return Array.from(new Set(ids.filter(id => typeof id === 'string' && id)));
}

function requireEditable(drawing, entity) {
  if (!entity) fail('The entity was not found.');
  if (isLayerLocked(drawing, entity.layer)) fail(`Layer "${entity.layer}" is locked.`);
  if (!isLayerVisible(drawing, entity.layer)) fail(`Layer "${entity.layer}" is hidden.`);
}

function requireEditableEntities(drawing, ids) {
  const clean = cleanIds(ids);
  const entities = clean.map(id => {
    const entity = getEntity(drawing, id);
    if (!entity) fail(`Entity "${id}" was not found.`);
    requireEditable(drawing, entity);
    return entity;
  });
  return { ids: clean, entities };
}

function checkDelta(delta) {
  if (!isFinitePoint(delta)) fail('The move distance is not a valid point.');
  return [delta[0], delta[1]];
}

function checkCenter(center) {
  if (!isFinitePoint(center)) fail('The base point is not a valid point.');
  return [center[0], center[1]];
}

/** MOVE: translate the selected entities. */
export function moveEntities(drawing, ids, delta) {
  const { ids: clean, entities } = requireEditableEntities(drawing, ids);
  const [dx, dy] = checkDelta(delta);
  const moved = new Map(entities.map(entity => [entity.id, translateEntity(entity, dx, dy)]));
  const next = {
    ...drawing,
    entities: drawing.entities.map(entity => moved.get(entity.id) || entity)
  };
  return { drawing: next, label: 'MOVE', selection: clean, createdIds: [] };
}

/** COPY: add copies of the selected entities, shifted by delta. count copies in a row. */
export function copyEntities(drawing, ids, delta, count = 1) {
  const { entities } = requireEditableEntities(drawing, ids);
  const [dx, dy] = checkDelta(delta);
  if (!Number.isInteger(count) || count < 1 || count > 200) {
    fail('The copy count must be a whole number from 1 to 200.');
  }
  const copies = [];
  for (let step = 1; step <= count; step += 1) {
    entities.forEach(entity => {
      const moved = translateEntity(entity, dx * step, dy * step);
      delete moved.id;
      copies.push(moved);
    });
  }
  const added = addEntities(drawing, copies);
  const createdIds = added.entities.map(entity => entity.id);
  return { drawing: added.drawing, label: 'COPY', selection: createdIds, createdIds };
}

/** ROTATE: rotate the selected entities around a base point by degrees (CCW). */
export function rotateEntities(drawing, ids, center, degrees) {
  const { ids: clean, entities } = requireEditableEntities(drawing, ids);
  const pivot = checkCenter(center);
  if (!Number.isFinite(degrees)) fail('The rotation angle must be a number of degrees.');
  const rotated = new Map(entities.map(entity => [entity.id, rotateEntity(entity, pivot, degrees)]));
  const next = {
    ...drawing,
    entities: drawing.entities.map(entity => rotated.get(entity.id) || entity)
  };
  return { drawing: next, label: 'ROTATE', selection: clean, createdIds: [] };
}

/** OFFSET: add a parallel copy of one entity. distance > 0, sidePoint picks the side. */
export function offsetEntityCommand(drawing, id, distance, sidePoint) {
  const entity = getEntity(drawing, id);
  if (!entity) fail('The entity was not found.');
  requireEditable(drawing, entity);
  if (!Number.isFinite(distance) || distance <= 0) fail('The offset distance must be greater than 0.');
  if (!isFinitePoint(sidePoint)) fail('Pick a point on the side of the offset.');
  const copy = offsetEntity(entity, distance, sidePoint);
  if (!copy) fail('The entity cannot be offset by that distance.');
  delete copy.id;
  const added = addEntities(drawing, [copy]);
  const createdIds = added.entities.map(addedEntity => addedEntity.id);
  return { drawing: added.drawing, label: 'OFFSET', selection: createdIds, createdIds };
}

/**
 * TRIM: cut one entity at its intersections with the cutting edges (cutterIds)
 * and remove the piece nearest to pickPoint. The remaining part is 0, 1 or 2 entities.
 */
export function trimEntityCommand(drawing, id, cutterIds, pickPoint) {
  const entity = getEntity(drawing, id);
  if (!entity) fail('The entity was not found.');
  requireEditable(drawing, entity);
  if (!isFinitePoint(pickPoint)) fail('The trim point is not a valid point.');
  const cutterList = (Array.isArray(cutterIds) ? cutterIds : [])
    .filter(cutterId => cutterId !== id)
    .map(cutterId => getEntity(drawing, cutterId))
    .filter(Boolean);
  // An entity on a locked layer is cut too? No: locked layers stay unchanged as cutting edges
  // still count, but the cut entity must be editable (checked above).
  const pieces = trimEntityGeometry(entity, cutterList, pickPoint);
  if (!pieces) fail('Pick a part of an entity that crosses another entity.');
  const withoutTarget = deleteEntities(drawing, [id]);
  const added = addEntities(withoutTarget, pieces);
  const createdIds = added.entities.map(addedEntity => addedEntity.id);
  return { drawing: added.drawing, label: 'TRIM', selection: createdIds, createdIds };
}

/** ERASE: delete the selected entities. */
export function eraseEntities(drawing, ids) {
  const { ids: clean } = requireEditableEntities(drawing, ids);
  return { drawing: deleteEntities(drawing, clean), label: 'ERASE', selection: [], createdIds: [], removedIds: clean };
}
