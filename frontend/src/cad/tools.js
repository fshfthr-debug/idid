// CAD tools: a small pure state machine for each tool.
//
// A tool session holds what the user has clicked so far. Click / move / finish /
// cancel / text return a new session and sometimes a result:
//   { type: 'create', entity }                      draw a new entity
//   { type: 'command', command: 'MOVE', ... }       run an editing command
//   { type: 'select', ids, additive }               change the selection
//   { type: 'error', message }                      the click was not valid
// applyToolResult(drawing, result) applies a result and returns { drawing, selection }.
//
// The session never touches the DOM. The canvas component supplies world-space
// points (already snapped) and the picked entity id for pick tools.

import {
  DEFAULT_TEXT_HEIGHT,
  MAX_TEXT_LENGTH,
  addEntity,
  getEntity,
  isEntityEditable,
  isLayerVisible,
  layerByName
} from './model';
import {
  angleFromCenter,
  arcSweep,
  distance,
  normalizeArcAngles,
  normalizeDegrees,
  samePoint,
  translateEntity,
  rotateEntity
} from './geometry';
import { offsetEntity } from './offset';
import {
  CadEditError,
  copyEntities,
  eraseEntities,
  moveEntities,
  offsetEntityCommand,
  rotateEntities,
  trimEntityCommand
} from './commands';

export const TOOL_DEFINITIONS = [
  { id: 'select', label: 'Select', group: 'edit' },
  { id: 'line', label: 'Line', group: 'draw' },
  { id: 'polyline', label: 'Polyline', group: 'draw' },
  { id: 'rectangle', label: 'Rectangle', group: 'draw' },
  { id: 'circle', label: 'Circle', group: 'draw' },
  { id: 'arc', label: 'Arc', group: 'draw' },
  { id: 'point', label: 'Point', group: 'draw' },
  { id: 'text', label: 'Text', group: 'draw' },
  { id: 'move', label: 'Move', group: 'modify' },
  { id: 'copy', label: 'Copy', group: 'modify' },
  { id: 'rotate', label: 'Rotate', group: 'modify' },
  { id: 'offset', label: 'Offset', group: 'modify' },
  { id: 'trim', label: 'Trim', group: 'modify' },
  { id: 'erase', label: 'Erase', group: 'modify' }
];

const TOOL_IDS = TOOL_DEFINITIONS.map(tool => tool.id);
const DRAFT_TOOLS = ['line', 'polyline', 'rectangle', 'circle', 'arc', 'point', 'text'];
const TRANSFORM_TOOLS = ['move', 'copy', 'rotate'];
const PICK_TOOLS = ['offset', 'trim', 'erase'];

export function isDraftTool(tool) {
  return DRAFT_TOOLS.includes(tool);
}

export function isTransformTool(tool) {
  return TRANSFORM_TOOLS.includes(tool);
}

function isFinitePoint(value) {
  return Array.isArray(value) && value.length === 2
    && Number.isFinite(value[0]) && Number.isFinite(value[1]);
}

function initialStage(tool) {
  if (TRANSFORM_TOOLS.includes(tool)) return 'base';
  if (PICK_TOOLS.includes(tool)) return 'pick';
  return 'idle';
}

export function createToolSession(tool = 'select', options = {}) {
  const id = TOOL_IDS.includes(tool) ? tool : 'select';
  return {
    tool: id,
    stage: initialStage(id),
    points: [],
    entityId: null,
    text: '',
    textHeight: Number.isFinite(options.textHeight) && options.textHeight > 0
      ? options.textHeight
      : DEFAULT_TEXT_HEIGHT,
    selection: Array.isArray(options.selection) ? options.selection.slice() : [],
    layer: typeof options.layer === 'string' && options.layer ? options.layer : '0',
    distance: Number.isFinite(options.distance) && options.distance > 0 ? options.distance : null,
    cursor: null
  };
}

function resetInput(session, changes = {}) {
  return {
    ...session,
    stage: initialStage(session.tool),
    points: [],
    entityId: null,
    text: '',
    ...changes
  };
}

export function setToolLayer(session, layer) {
  if (typeof layer !== 'string' || !layer) return session;
  return { ...session, layer };
}

export function setToolSelection(session, ids) {
  return { ...session, selection: Array.isArray(ids) ? ids.slice() : [] };
}

export function setToolDistance(session, distanceValue) {
  const distance = Number(distanceValue);
  if (!Number.isFinite(distance) || distance <= 0) return session;
  return { ...session, distance };
}

export function toolText(session, text) {
  if (session.tool !== 'text') return session;
  const cleaned = String(text === undefined || text === null ? '' : text)
    .replace(/[\r\n]+/g, ' ')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .slice(0, MAX_TEXT_LENGTH);
  return { ...session, text: cleaned };
}

export function toolMove(session, point) {
  if (!isFinitePoint(point)) return session;
  return { ...session, cursor: [point[0], point[1]] };
}

function makeBase(layer) {
  return { layer };
}

function clickDraft(session, point) {
  const layer = session.layer;
  const points = session.points;

  switch (session.tool) {
    case 'line': {
      if (!points.length) return { session: { ...session, points: [point] }, result: null };
      if (samePoint(points[0], point)) {
        return { session, result: { type: 'error', message: 'A line needs two different points.' } };
      }
      const entity = { ...makeBase(layer), type: 'line', start: [points[0][0], points[0][1]], end: [point[0], point[1]] };
      return { session: resetInput(session), result: { type: 'create', entity } };
    }

    case 'polyline': {
      if (points.length && samePoint(points[points.length - 1], point)) {
        return { session, result: null };
      }
      return { session: { ...session, points: [...points, point] }, result: null };
    }

    case 'rectangle': {
      if (!points.length) return { session: { ...session, points: [point] }, result: null };
      const first = points[0];
      if (first[0] === point[0] || first[1] === point[1]) {
        return { session, result: { type: 'error', message: 'A rectangle needs width and height.' } };
      }
      const minX = Math.min(first[0], point[0]);
      const maxX = Math.max(first[0], point[0]);
      const minY = Math.min(first[1], point[1]);
      const maxY = Math.max(first[1], point[1]);
      const entity = {
        ...makeBase(layer),
        type: 'polyline',
        closed: true,
        vertices: [[minX, minY], [maxX, minY], [maxX, maxY], [minX, maxY]]
      };
      return { session: resetInput(session), result: { type: 'create', entity } };
    }

    case 'circle': {
      if (!points.length) return { session: { ...session, points: [point] }, result: null };
      const radius = distance(points[0], point);
      if (!(radius > 0)) {
        return { session, result: { type: 'error', message: 'A circle needs a radius greater than 0.' } };
      }
      const entity = {
        ...makeBase(layer),
        type: 'circle',
        center: [points[0][0], points[0][1]],
        radius
      };
      return { session: resetInput(session), result: { type: 'create', entity } };
    }

    case 'arc': {
      if (!points.length) return { session: { ...session, points: [point] }, result: null };
      const center = points[0];
      if (points.length === 1) {
        const radius = distance(center, point);
        if (!(radius > 0)) {
          return { session, result: { type: 'error', message: 'An arc needs a radius greater than 0.' } };
        }
        return { session: { ...session, points: [center, point] }, result: null };
      }
      const radius = distance(center, points[1]);
      const startAngle = angleFromCenter(center, points[1]);
      const endAngle = angleFromCenter(center, point);
      const sweep = normalizeDegrees(endAngle - startAngle);
      if (!(sweep > 1e-9)) {
        return { session, result: { type: 'error', message: 'An arc needs a sweep greater than 0 degrees.' } };
      }
      const angles = normalizeArcAngles(startAngle, startAngle + sweep);
      const entity = {
        ...makeBase(layer),
        type: 'arc',
        center: [center[0], center[1]],
        radius,
        startAngle: angles.startAngle,
        endAngle: angles.startAngle + sweep
      };
      return { session: resetInput(session), result: { type: 'create', entity } };
    }

    case 'point': {
      const entity = { ...makeBase(layer), type: 'point', position: [point[0], point[1]] };
      return { session: resetInput(session), result: { type: 'create', entity } };
    }

    case 'text': {
      if (session.stage === 'text') {
        // A click while entering text moves the insertion point.
        return { session: { ...session, points: [point] }, result: null };
      }
      return { session: { ...session, stage: 'text', points: [point], text: '' }, result: null };
    }

    default:
      return { session, result: null };
  }
}

export function toolClick(session, context = {}) {
  const point = isFinitePoint(context.point) ? [context.point[0], context.point[1]] : null;
  const withCursor = point ? { ...session, cursor: point } : session;
  if (!point) return { session: withCursor, result: null };
  const entityId = typeof context.entityId === 'string' && context.entityId ? context.entityId : null;

  if (session.tool === 'select') {
    const ids = entityId ? [entityId] : [];
    return {
      session: withCursor,
      result: { type: 'select', ids, additive: Boolean(context.shiftKey) }
    };
  }

  if (DRAFT_TOOLS.includes(session.tool)) {
    return clickDraft(withCursor, point);
  }

  if (TRANSFORM_TOOLS.includes(session.tool)) {
    if (!session.selection.length) {
      return { session: withCursor, result: { type: 'error', message: 'Select entities first.' } };
    }
    if (session.stage === 'base' || !session.points.length) {
      return { session: { ...withCursor, stage: 'target', points: [point] }, result: null };
    }
    const base = session.points[0];
    if (samePoint(base, point)) {
      return { session: withCursor, result: { type: 'error', message: 'Choose a different point.' } };
    }
    if (session.tool === 'move') {
      const delta = [point[0] - base[0], point[1] - base[1]];
      return {
        session: resetInput(withCursor),
        result: { type: 'command', command: 'MOVE', ids: session.selection.slice(), delta }
      };
    }
    if (session.tool === 'copy') {
      const delta = [point[0] - base[0], point[1] - base[1]];
      return {
        session: resetInput(withCursor),
        result: { type: 'command', command: 'COPY', ids: session.selection.slice(), delta }
      };
    }
    // ROTATE: the angle is measured from the base point, with +x as 0 degrees.
    const degrees = angleFromCenter(base, point);
    return {
      session: resetInput(withCursor),
      result: { type: 'command', command: 'ROTATE', ids: session.selection.slice(), center: base, degrees }
    };
  }

  if (session.tool === 'offset') {
    if (!session.distance) {
      return { session: withCursor, result: { type: 'error', message: 'Set an offset distance first.' } };
    }
    if (session.stage === 'pick') {
      if (!entityId) {
        return { session: withCursor, result: { type: 'error', message: 'Pick an entity to offset.' } };
      }
      return { session: { ...withCursor, stage: 'side', entityId }, result: null };
    }
    return {
      session: resetInput(withCursor),
      result: {
        type: 'command',
        command: 'OFFSET',
        id: session.entityId,
        distance: session.distance,
        sidePoint: point
      }
    };
  }

  if (session.tool === 'trim') {
    if (!entityId) {
      return { session: withCursor, result: { type: 'error', message: 'Pick an entity to trim.' } };
    }
    return {
      session: { ...withCursor, cursor: null },
      result: { type: 'command', command: 'TRIM', id: entityId, pickPoint: point }
    };
  }

  if (session.tool === 'erase') {
    if (!entityId) {
      return { session: withCursor, result: { type: 'error', message: 'Pick an entity to erase.' } };
    }
    return {
      session: resetInput(withCursor),
      result: { type: 'command', command: 'ERASE', ids: [entityId] }
    };
  }

  return { session: withCursor, result: null };
}

/** Enter or double-click: commit the tool when it has enough input. */
export function toolFinish(session) {
  if (session.tool === 'polyline') {
    if (session.points.length < 2) {
      return { session, result: { type: 'error', message: 'A polyline needs at least two points.' } };
    }
    const entity = {
      ...makeBase(session.layer),
      type: 'polyline',
      vertices: session.points.map(point => [point[0], point[1]]),
      closed: false
    };
    return { session: resetInput(session), result: { type: 'create', entity } };
  }

  if (session.tool === 'text') {
    const text = session.text.replace(/\s+/g, ' ').trim();
    if (session.stage !== 'text' || !session.points.length) {
      return { session, result: { type: 'error', message: 'Click to place the text first.' } };
    }
    if (!text) {
      return { session, result: { type: 'error', message: 'Enter text for the label.' } };
    }
    const entity = {
      ...makeBase(session.layer),
      type: 'text',
      position: [session.points[0][0], session.points[0][1]],
      text,
      height: session.textHeight
    };
    return { session: resetInput(session), result: { type: 'create', entity } };
  }

  if (DRAFT_TOOLS.includes(session.tool)) {
    return { session, result: { type: 'error', message: 'Click to place the remaining points, or press Esc.' } };
  }
  return { session, result: null };
}

/** Backspace: undo the last point (or the last character while typing text). */
export function toolBackspace(session) {
  if (session.tool === 'text' && session.stage === 'text') {
    return { ...session, text: session.text.slice(0, -1) };
  }
  if (!session.points.length) return session;
  const points = session.points.slice(0, -1);
  if (session.tool === 'text') {
    return { ...session, points, stage: 'idle' };
  }
  return { ...session, points };
}

/** Esc: drop the pending input. cancelled is true when input was pending. */
export function toolCancel(session) {
  const hadInput = session.points.length > 0 || session.entityId !== null || session.text !== ''
    || session.stage !== initialStage(session.tool);
  return { session: resetInput(session, { cursor: null }), cancelled: hadInput };
}

function previewForTransform(session, drawing, cursor) {
  if (!session.points.length || !cursor) return [];
  const base = session.points[0];
  const entities = session.selection
    .map(id => getEntity(drawing, id))
    .filter(entity => entity && isEntityEditable(drawing, entity));
  if (!entities.length) return [];
  if (session.tool === 'rotate') {
    const degrees = angleFromCenter(base, cursor);
    return entities.map(entity => rotateEntity(entity, base, degrees));
  }
  const delta = [cursor[0] - base[0], cursor[1] - base[1]];
  return entities.map(entity => translateEntity(entity, delta[0], delta[1]));
}

/** Rubber-band preview shapes (without ids) for the current session and cursor. */
export function toolPreview(session, drawing, cursorPoint) {
  const cursor = isFinitePoint(cursorPoint) ? [cursorPoint[0], cursorPoint[1]] : null;
  const layer = session.layer;
  const points = session.points;

  if (DRAFT_TOOLS.includes(session.tool)) {
    switch (session.tool) {
      case 'line': {
        if (points.length === 1 && cursor && !samePoint(points[0], cursor)) {
          return [{ type: 'line', layer, start: points[0], end: cursor }];
        }
        return [];
      }

      case 'polyline': {
        if (!points.length) return [];
        const vertices = cursor && !samePoint(cursor, points[points.length - 1])
          ? [...points, cursor]
          : points;
        if (vertices.length < 2) return [];
        return [{ type: 'polyline', layer, vertices, closed: false }];
      }

      case 'rectangle': {
        if (points.length !== 1 || !cursor) return [];
        const first = points[0];
        if (first[0] === cursor[0] || first[1] === cursor[1]) return [];
        const minX = Math.min(first[0], cursor[0]);
        const maxX = Math.max(first[0], cursor[0]);
        const minY = Math.min(first[1], cursor[1]);
        const maxY = Math.max(first[1], cursor[1]);
        return [{
          type: 'polyline',
          layer,
          closed: true,
          vertices: [[minX, minY], [maxX, minY], [maxX, maxY], [minX, maxY]]
        }];
      }

      case 'circle': {
        if (points.length !== 1 || !cursor) return [];
        const radius = distance(points[0], cursor);
        if (!(radius > 0)) return [];
        return [{ type: 'circle', layer, center: points[0], radius }];
      }

      case 'arc': {
        if (!points.length || !cursor) return [];
        const center = points[0];
        if (points.length === 1) {
          if (samePoint(center, cursor)) return [];
          return [{ type: 'line', layer, start: center, end: cursor }];
        }
        const radius = distance(center, points[1]);
        if (!(radius > 0)) return [];
        const startAngle = angleFromCenter(center, points[1]);
        const endAngle = angleFromCenter(center, cursor);
        const sweep = normalizeDegrees(endAngle - startAngle);
        if (!(sweep > 1e-9)) return [];
        const angles = normalizeArcAngles(startAngle, startAngle + sweep);
        return [{
          type: 'arc',
          layer,
          center,
          radius,
          startAngle: angles.startAngle,
          endAngle: angles.startAngle + sweep
        }];
      }

      case 'point':
        return cursor ? [{ type: 'point', layer, position: cursor }] : [];

      case 'text': {
        if (session.stage !== 'text' || !points.length) return [];
        const text = session.text.trim();
        if (!text) return [{ type: 'point', layer, position: points[0] }];
        return [{ type: 'text', layer, position: points[0], text, height: session.textHeight }];
      }

      default:
        return [];
    }
  }

  if (TRANSFORM_TOOLS.includes(session.tool)) {
    return previewForTransform(session, drawing, cursor);
  }

  if (session.tool === 'offset' && session.stage === 'side' && session.entityId && cursor) {
    const entity = getEntity(drawing, session.entityId);
    if (!entity || !isEntityEditable(drawing, entity) || !session.distance) return [];
    const copy = offsetEntity(entity, session.distance, cursor);
    return copy ? [copy] : [];
  }

  return [];
}

/** Short instruction for the status bar: what the active tool expects next. */
export function toolPrompt(session, selectionCount = 0) {
  const points = session.points.length;
  switch (session.tool) {
    case 'select':
      return selectionCount > 0
        ? `${selectionCount} selected. Click an entity, shift-click to add, or drag a window.`
        : 'Click an entity, shift-click to add, or drag a window.';
    case 'line':
      return points ? 'LINE: click the end point.' : 'LINE: click the start point.';
    case 'polyline':
      return points
        ? 'POLYLINE: click the next point. Enter finishes, Backspace removes the last point.'
        : 'POLYLINE: click the first point.';
    case 'rectangle':
      return points ? 'RECTANGLE: click the opposite corner.' : 'RECTANGLE: click the first corner.';
    case 'circle':
      return points ? 'CIRCLE: click a point on the circle.' : 'CIRCLE: click the centre.';
    case 'arc':
      if (!points) return 'ARC: click the centre.';
      if (points === 1) return 'ARC: click the start point.';
      return 'ARC: click the end point (counter-clockwise sweep).';
    case 'point':
      return 'POINT: click the point position.';
    case 'text':
      return session.stage === 'text'
        ? 'TEXT: type the label in the command line and press Enter.'
        : 'TEXT: click the label position.';
    case 'move':
      if (!selectionCount) return 'MOVE: select entities first.';
      return points ? 'MOVE: click the target point.' : 'MOVE: click the base point.';
    case 'copy':
      if (!selectionCount) return 'COPY: select entities first.';
      return points ? 'COPY: click the target point.' : 'COPY: click the base point.';
    case 'rotate':
      if (!selectionCount) return 'ROTATE: select entities first.';
      return points
        ? 'ROTATE: click a point for the angle (0 degrees is along +X).'
        : 'ROTATE: click the base point.';
    case 'offset':
      if (!session.distance) return 'OFFSET: set an offset distance in the tool panel or type OFFSET <distance>.';
      return session.stage === 'pick'
        ? 'OFFSET: pick an entity to offset.'
        : 'OFFSET: click the side for the offset.';
    case 'trim':
      return 'TRIM: click the part of an entity to remove.';
    case 'erase':
      return 'ERASE: click an entity to erase.';
    default:
      return '';
  }
}

/**
 * Apply the result of a tool click to the drawing.
 * Returns { drawing, selection, label, createdId?, createdIds?, additive?, error? }.
 * Command failures (locked layer and so on) are returned as { error } and the drawing
 * is not changed.
 */
export function applyToolResult(drawing, result) {
  const unchanged = { drawing, selection: null, label: null, createdIds: [] };
  if (!result) return unchanged;
  if (result.type === 'error') return { ...unchanged, error: result.message };
  if (result.type === 'select') {
    return { drawing, selection: result.ids, label: null, additive: Boolean(result.additive), createdIds: [] };
  }
  if (result.type === 'create') {
    // New geometry needs a visible, unlocked layer. Checked here so every tool that
    // creates an entity follows the same layer rules as the editing commands.
    const layer = layerByName(drawing, result.entity.layer);
    if (layer && !layer.visible) {
      return { ...unchanged, error: `Layer "${layer.name}" is hidden. Show it before you draw on it.` };
    }
    if (layer && layer.locked) {
      return { ...unchanged, error: `Layer "${layer.name}" is locked. Unlock it before you draw on it.` };
    }
    try {
      const added = addEntity(drawing, result.entity);
      return {
        drawing: added.drawing,
        selection: null,
        label: `DRAW ${String(result.entity.type || '').toUpperCase()}`,
        createdId: added.entity.id,
        createdIds: [added.entity.id]
      };
    } catch (error) {
      return { ...unchanged, error: error.message };
    }
  }
  if (result.type === 'command') {
    try {
      let outcome;
      switch (result.command) {
        case 'MOVE':
          outcome = moveEntities(drawing, result.ids, result.delta);
          break;
        case 'COPY':
          outcome = copyEntities(drawing, result.ids, result.delta);
          break;
        case 'ROTATE':
          outcome = rotateEntities(drawing, result.ids, result.center, result.degrees);
          break;
        case 'OFFSET':
          outcome = offsetEntityCommand(drawing, result.id, result.distance, result.sidePoint);
          break;
        case 'TRIM': {
          const cutterIds = Array.isArray(result.cutterIds)
            ? result.cutterIds
            : drawing.entities
              .filter(entity => entity.id !== result.id && isLayerVisible(drawing, entity.layer))
              .map(entity => entity.id);
          outcome = trimEntityCommand(drawing, result.id, cutterIds, result.pickPoint);
          break;
        }
        case 'ERASE':
          outcome = eraseEntities(drawing, result.ids);
          break;
        default:
          throw new CadEditError(`Unknown command "${result.command}".`);
      }
      return { ...outcome, createdIds: outcome.createdIds || [] };
    } catch (error) {
      if (error instanceof CadEditError || error.name === 'CadModelError') {
        return { ...unchanged, error: error.message };
      }
      throw error;
    }
  }
  return { ...unchanged, error: 'Unknown tool result.' };
}

// Keep arcSweep and normalizeArcAngles reachable for callers that build arc previews.
export { arcSweep, normalizeArcAngles };
