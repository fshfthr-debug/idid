// Undo / redo history for drawing snapshots.
//
// The history keeps whole drawing states, because drawing edits are pure functions that
// return a new document. past and future entries hold { drawing, label }, where the label
// names the action that produced or removed the state.
//   { past, present, presentLabel, future, limit }

export const DEFAULT_HISTORY_LIMIT = 100;

export function createHistory(initialDrawing, options = {}) {
  const limit = Number.isInteger(options.limit) && options.limit > 0 ? options.limit : DEFAULT_HISTORY_LIMIT;
  return {
    past: [],
    present: initialDrawing,
    presentLabel: null,
    future: [],
    limit
  };
}

export function canUndo(history) {
  return history.past.length > 0;
}

export function canRedo(history) {
  return history.future.length > 0;
}

export function undoLabel(history) {
  return canUndo(history) ? history.presentLabel : null;
}

export function redoLabel(history) {
  return canRedo(history) ? history.future[0].label : null;
}

/** Record a new state. A state equal to the present state is ignored. */
export function commit(history, nextDrawing, label = null) {
  if (!nextDrawing || nextDrawing === history.present) return history;
  const past = [...history.past, { drawing: history.present, label: history.presentLabel }];
  while (past.length > history.limit) past.shift();
  return {
    ...history,
    past,
    present: nextDrawing,
    presentLabel: label,
    future: []
  };
}

export function undo(history) {
  if (!canUndo(history)) return history;
  const entry = history.past[history.past.length - 1];
  return {
    ...history,
    past: history.past.slice(0, -1),
    present: entry.drawing,
    presentLabel: entry.label,
    future: [{ drawing: history.present, label: history.presentLabel }, ...history.future]
  };
}

export function redo(history) {
  if (!canRedo(history)) return history;
  const entry = history.future[0];
  const past = [...history.past, { drawing: history.present, label: history.presentLabel }];
  while (past.length > history.limit) past.shift();
  return {
    ...history,
    past,
    present: entry.drawing,
    presentLabel: entry.label,
    future: history.future.slice(1)
  };
}

/** Replace the present drawing without adding a history step (for example after load). */
export function resetHistory(history, drawing) {
  return {
    ...history,
    past: [],
    present: drawing,
    presentLabel: null,
    future: []
  };
}
