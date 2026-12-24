import {
  canRedo,
  canUndo,
  commit,
  createHistory,
  redo,
  redoLabel,
  resetHistory,
  undo,
  undoLabel
} from './history';

describe('CAD undo / redo history', () => {
  test('records states with labels and walks back and forward', () => {
    const initial = { name: 'd0' };
    let history = createHistory(initial);
    expect(canUndo(history)).toBe(false);
    expect(canRedo(history)).toBe(false);

    history = commit(history, { name: 'd1' }, 'DRAW LINE');
    history = commit(history, { name: 'd2' }, 'MOVE');
    expect(history.present).toEqual({ name: 'd2' });
    expect(canUndo(history)).toBe(true);
    expect(undoLabel(history)).toBe('MOVE');
    expect(redoLabel(history)).toBeNull();

    history = undo(history);
    expect(history.present).toEqual({ name: 'd1' });
    expect(undoLabel(history)).toBe('DRAW LINE');
    expect(redoLabel(history)).toBe('MOVE');

    history = undo(history);
    expect(history.present).toBe(initial);
    expect(canUndo(history)).toBe(false);
    expect(redoLabel(history)).toBe('DRAW LINE');

    history = redo(history);
    expect(history.present).toEqual({ name: 'd1' });
    expect(undoLabel(history)).toBe('DRAW LINE');

    // A new edit after undo drops the redo stack.
    history = commit(history, { name: 'd3' }, 'ERASE');
    expect(canRedo(history)).toBe(false);
    expect(history.present).toEqual({ name: 'd3' });
  });

  test('ignores a commit of the same state and keeps only the newest limit entries', () => {
    const initial = { step: 0 };
    let history = createHistory(initial, { limit: 3 });
    expect(commit(history, initial, 'NOOP')).toBe(history);
    for (let step = 1; step <= 5; step += 1) {
      history = commit(history, { step }, `STEP ${step}`);
    }
    expect(history.past).toHaveLength(3);
    expect(history.present).toEqual({ step: 5 });
    history = undo(undo(undo(history)));
    expect(history.present).toEqual({ step: 2 });
    expect(canUndo(history)).toBe(false);
  });

  test('undo and redo on an empty history are no-ops', () => {
    const history = createHistory({ step: 0 });
    expect(undo(history)).toBe(history);
    expect(redo(history)).toBe(history);
  });

  test('resetHistory clears the stacks for a loaded drawing', () => {
    let history = createHistory({ step: 0 });
    history = commit(history, { step: 1 }, 'DRAW');
    history = undo(history);
    const reset = resetHistory(history, { step: 9 });
    expect(reset.present).toEqual({ step: 9 });
    expect(canUndo(reset)).toBe(false);
    expect(canRedo(reset)).toBe(false);
  });
});
