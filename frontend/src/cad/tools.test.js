import {
  TOOL_DEFINITIONS,
  applyToolResult,
  createToolSession,
  setToolDistance,
  setToolLayer,
  setToolSelection,
  toolBackspace,
  toolCancel,
  toolClick,
  toolFinish,
  toolMove,
  toolPreview,
  toolPrompt,
  toolText
} from './tools';
import { addEntities, addLayer, createDrawing, getEntity } from './model';

function click(session, point, extra = {}) {
  return toolClick(session, { point, ...extra });
}

function setupDrawing() {
  let drawing = createDrawing({ name: 'Tools' });
  drawing = addLayer(drawing, { name: 'Locked', locked: true });
  return addEntities(drawing, [
    { type: 'line', layer: '0', start: [0, 0], end: [10, 0] }, // e1
    { type: 'line', layer: 'Locked', start: [0, 10], end: [10, 10] }, // e2
    { type: 'line', layer: '0', start: [5, -5], end: [5, 5] } // e3 cutting edge
  ]).drawing;
}

describe('CAD tools', () => {
  test('every tool has a definition and sessions accept the tool id', () => {
    expect(TOOL_DEFINITIONS.map(tool => tool.id)).toEqual([
      'select', 'line', 'polyline', 'rectangle', 'circle', 'arc', 'point', 'text',
      'move', 'copy', 'rotate', 'offset', 'trim', 'erase'
    ]);
    expect(createToolSession('nonsense').tool).toBe('select');
    expect(createToolSession('move').stage).toBe('base');
    expect(createToolSession('offset').stage).toBe('pick');
  });

  test('LINE tool previews the rubber band and creates a line', () => {
    const drawing = createDrawing({ name: 'Line' });
    let session = createToolSession('line', { layer: '0' });
    let step = click(session, [0, 0]);
    expect(step.result).toBeNull();
    session = step.session;
    expect(toolPreview(session, drawing, [5, 0])).toEqual([
      { type: 'line', layer: '0', start: [0, 0], end: [5, 0] }
    ]);

    const duplicate = click(session, [0, 0]);
    expect(duplicate.result).toEqual({ type: 'error', message: 'A line needs two different points.' });
    expect(duplicate.session.points).toHaveLength(1);

    step = click(session, [5, 0]);
    expect(step.result).toEqual({
      type: 'create',
      entity: { layer: '0', type: 'line', start: [0, 0], end: [5, 0] }
    });
    expect(step.session.points).toEqual([]);
    const applied = applyToolResult(drawing, step.result);
    expect(applied.error).toBeUndefined();
    expect(applied.label).toBe('DRAW LINE');
    expect(applied.drawing.entities).toHaveLength(1);
    expect(applied.drawing.entities[0]).toMatchObject({ id: 'e1', type: 'line', start: [0, 0], end: [5, 0] });
  });

  test('POLYLINE tool collects points, ignores repeats, supports Enter and Backspace', () => {
    const drawing = createDrawing({ name: 'Polyline' });
    let session = createToolSession('polyline', { layer: 'Walls' });
    session = click(session, [0, 0]).session;
    session = click(session, [10, 0]).session;
    expect(toolPreview(session, drawing, [10, 5])).toEqual([{
      type: 'polyline',
      layer: 'Walls',
      vertices: [[0, 0], [10, 0], [10, 5]],
      closed: false
    }]);
    const repeated = click(session, [10, 0]);
    expect(repeated.result).toBeNull();
    expect(repeated.session.points).toHaveLength(2);

    session = click(session, [10, 10]).session;
    session = toolBackspace(session);
    expect(session.points).toEqual([[0, 0], [10, 0]]);
    session = click(session, [10, 10]).session;

    const finished = toolFinish(session);
    expect(finished.result.entity).toEqual({
      layer: 'Walls',
      type: 'polyline',
      vertices: [[0, 0], [10, 0], [10, 10]],
      closed: false
    });
    const applied = applyToolResult(drawing, finished.result);
    expect(applied.drawing.entities[0].vertices).toEqual([[0, 0], [10, 0], [10, 10]]);
    expect(applied.drawing.layers.map(layer => layer.name)).toContain('Walls');

    const tooShort = toolFinish(click(createToolSession('polyline'), [1, 1]).session);
    expect(tooShort.result.type).toBe('error');
    expect(tooShort.result.message).toMatch(/two points/);
  });

  test('RECTANGLE, CIRCLE and POINT tools create their entities', () => {
    const drawing = createDrawing({ name: 'Shapes' });

    let rect = createToolSession('rectangle');
    rect = click(rect, [0, 0]).session;
    expect(toolPreview(rect, drawing, [4, 3])).toEqual([{
      type: 'polyline',
      layer: '0',
      closed: true,
      vertices: [[0, 0], [4, 0], [4, 3], [0, 3]]
    }]);
    expect(click(rect, [4, 0]).result.message).toMatch(/width and height/);
    const rectResult = click(rect, [4, 3]).result;
    expect(rectResult.entity).toEqual({
      layer: '0',
      type: 'polyline',
      closed: true,
      vertices: [[0, 0], [4, 0], [4, 3], [0, 3]]
    });
    expect(applyToolResult(drawing, rectResult).label).toBe('DRAW POLYLINE');

    let circle = createToolSession('circle');
    circle = click(circle, [1, 2]).session;
    expect(toolPreview(circle, drawing, [4, 6])[0]).toEqual({ type: 'circle', layer: '0', center: [1, 2], radius: 5 });
    expect(click(circle, [1, 2]).result.message).toMatch(/radius/);
    expect(click(circle, [4, 6]).result.entity).toEqual({
      layer: '0', type: 'circle', center: [1, 2], radius: 5
    });

    const point = click(createToolSession('point'), [2, 3]).result;
    expect(point.entity).toEqual({ layer: '0', type: 'point', position: [2, 3] });
    const preview = toolPreview(createToolSession('point'), drawing, [7, 8]);
    expect(preview).toEqual([{ type: 'point', layer: '0', position: [7, 8] }]);
  });

  test('ARC tool takes centre, start and end points with a CCW sweep', () => {
    const drawing = createDrawing({ name: 'Arc' });
    let session = createToolSession('arc');
    session = click(session, [0, 0]).session;
    expect(toolPreview(session, drawing, [5, 0])).toEqual([
      { type: 'line', layer: '0', start: [0, 0], end: [5, 0] }
    ]);
    session = click(session, [5, 0]).session;
    expect(toolPreview(session, drawing, [0, 5])[0]).toEqual({
      type: 'arc', layer: '0', center: [0, 0], radius: 5, startAngle: 0, endAngle: 90
    });
    expect(click(session, [5, 0]).result.message).toMatch(/sweep/);
    const created = click(session, [0, 5]).result;
    expect(created.entity).toEqual({
      layer: '0', type: 'arc', center: [0, 0], radius: 5, startAngle: 0, endAngle: 90
    });
    const applied = applyToolResult(drawing, created);
    expect(getEntity(applied.drawing, 'e1')).toMatchObject({ type: 'arc', endAngle: 90 });

    // Start at 90 degrees and end at 0 degrees: the arc sweeps 270 degrees CCW.
    let wrap = createToolSession('arc');
    wrap = click(wrap, [0, 0]).session;
    wrap = click(wrap, [0, 5]).session;
    expect(click(wrap, [5, 0]).result.entity).toMatchObject({ startAngle: 90, endAngle: 360 });
  });

  test('TEXT tool places a label at the clicked point', () => {
    const drawing = createDrawing({ name: 'Text' });
    let session = createToolSession('text');
    const placed = click(session, [1, 2]);
    expect(placed.result).toBeNull();
    session = placed.session;
    expect(session.stage).toBe('text');
    session = toolText(session, 'Gate\nA');
    expect(session.text).toBe('Gate A');
    expect(toolPreview(session, drawing, [1, 2])).toEqual([{
      type: 'text', layer: '0', position: [1, 2], text: 'Gate A', height: 2.5
    }]);
    session = toolBackspace(session);
    expect(session.text).toBe('Gate ');
    session = toolText(session, 'Gate');
    const finished = toolFinish(session);
    expect(finished.result.entity).toEqual({
      layer: '0', type: 'text', position: [1, 2], text: 'Gate', height: 2.5
    });
    const applied = applyToolResult(drawing, finished.result);
    expect(applied.drawing.entities[0]).toMatchObject({ type: 'text', text: 'Gate', height: 2.5 });

    const empty = toolFinish(placed.session);
    expect(empty.result.message).toMatch(/Enter text/);
    const early = toolFinish(createToolSession('text'));
    expect(early.result.message).toMatch(/place the text first/);
  });

  test('SELECT tool reports picked ids and the additive flag', () => {
    const drawing = setupDrawing();
    let session = createToolSession('select');
    let step = click(session, [1, 1], { entityId: 'e1' });
    expect(step.result).toEqual({ type: 'select', ids: ['e1'], additive: false });
    expect(applyToolResult(drawing, step.result).selection).toEqual(['e1']);

    step = click(session, [1, 1], { entityId: 'e1', shiftKey: true });
    expect(step.result).toMatchObject({ ids: ['e1'], additive: true });

    step = click(session, [1, 1]);
    expect(step.result).toEqual({ type: 'select', ids: [], additive: false });
  });

  test('MOVE and COPY run from a base point to a target point', () => {
    const drawing = setupDrawing();
    let session = createToolSession('move', { selection: ['e1'] });
    let step = click(session, [0, 0]);
    expect(step.result).toBeNull();
    session = step.session;
    expect(session.stage).toBe('target');
    expect(toolPreview(session, drawing, [5, 5])[0]).toMatchObject({ id: 'e1', start: [5, 5], end: [15, 5] });
    expect(click(session, [0, 0]).result.message).toMatch(/different point/);

    const duplicate = click(session, [0, 0]);
    expect(duplicate.session.points).toEqual([[0, 0]]);

    step = click(session, [5, 5]);
    expect(step.result).toEqual({ type: 'command', command: 'MOVE', ids: ['e1'], delta: [5, 5] });
    const moved = applyToolResult(drawing, step.result);
    expect(moved.label).toBe('MOVE');
    expect(moved.selection).toEqual(['e1']);
    expect(getEntity(moved.drawing, 'e1')).toMatchObject({ start: [5, 5], end: [15, 5] });
    expect(getEntity(drawing, 'e1')).toMatchObject({ start: [0, 0], end: [10, 0] });

    let copy = createToolSession('copy', { selection: ['e1'] });
    copy = click(copy, [0, 0]).session;
    const copyResult = click(copy, [0, 5]).result;
    expect(copyResult).toEqual({ type: 'command', command: 'COPY', ids: ['e1'], delta: [0, 5] });
    const copied = applyToolResult(drawing, copyResult);
    expect(copied.label).toBe('COPY');
    expect(copied.selection).toEqual(['e4']);
    expect(getEntity(copied.drawing, 'e4')).toMatchObject({ start: [0, 5], end: [10, 5] });

    const noSelection = click(createToolSession('move'), [0, 0]);
    expect(noSelection.result.message).toMatch(/Select entities first/);
    // A locked layer stops the command: applyToolResult returns an error and keeps the drawing.
    let locked = createToolSession('move', { selection: ['e2'] });
    locked = click(click(locked, [0, 10]).session, [5, 10]);
    const blocked = applyToolResult(drawing, locked.result);
    expect(blocked.error).toMatch(/locked/);
    expect(blocked.drawing).toBe(drawing);
  });

  test('ROTATE uses the angle from the base point to the target point', () => {
    const drawing = setupDrawing();
    let session = createToolSession('rotate', { selection: ['e1'] });
    session = click(session, [0, 0]).session;
    expect(toolPreview(session, drawing, [0, 10])[0].end[0]).toBeCloseTo(0, 9);
    expect(toolPreview(session, drawing, [0, 10])[0].end[1]).toBeCloseTo(10, 9);
    const result = click(session, [0, 10]).result;
    expect(result).toMatchObject({ type: 'command', command: 'ROTATE', ids: ['e1'], center: [0, 0] });
    expect(result.degrees).toBeCloseTo(90, 9);
    const rotated = applyToolResult(drawing, result);
    expect(rotated.label).toBe('ROTATE');
    expect(getEntity(rotated.drawing, 'e1').end[0]).toBeCloseTo(0, 9);
    expect(getEntity(rotated.drawing, 'e1').end[1]).toBeCloseTo(10, 9);
  });

  test('OFFSET picks an entity, shows a preview and commits on the side point', () => {
    const drawing = setupDrawing();
    let session = createToolSession('offset', { distance: 2 });
    let step = click(session, [5, 0], { entityId: 'e1' });
    expect(step.result).toBeNull();
    session = step.session;
    expect(session.stage).toBe('side');
    expect(toolPreview(session, drawing, [5, 5])[0]).toMatchObject({
      type: 'line', start: [0, 2], end: [10, 2]
    });
    expect(toolPreview(session, drawing, [5, -5])[0]).toMatchObject({
      type: 'line', start: [0, -2], end: [10, -2]
    });
    step = click(session, [5, 5]);
    expect(step.result).toEqual({
      type: 'command', command: 'OFFSET', id: 'e1', distance: 2, sidePoint: [5, 5]
    });
    const applied = applyToolResult(drawing, step.result);
    expect(applied.label).toBe('OFFSET');
    expect(applied.selection).toHaveLength(1);
    expect(getEntity(applied.drawing, applied.selection[0])).toMatchObject({ start: [0, 2], end: [10, 2] });

    const noDistance = toolClick(createToolSession('offset'), { point: [5, 0], entityId: 'e1' });
    expect(noDistance.result.message).toMatch(/offset distance first/);
    const noEntity = toolClick(createToolSession('offset', { distance: 1 }), { point: [50, 50] });
    expect(noEntity.result.message).toMatch(/Pick an entity/);
  });

  test('TRIM and ERASE pick an entity and commit a command', () => {
    const drawing = setupDrawing();
    let trim = createToolSession('trim');
    const pick = click(trim, [8, 0], { entityId: 'e1' });
    expect(pick.result).toEqual({ type: 'command', command: 'TRIM', id: 'e1', pickPoint: [8, 0] });
    const trimmed = applyToolResult(drawing, pick.result);
    expect(trimmed.label).toBe('TRIM');
    expect(getEntity(trimmed.drawing, 'e1')).toBeNull();
    expect(trimmed.selection).toHaveLength(1);
    const piece = getEntity(trimmed.drawing, trimmed.selection[0]);
    expect(piece.start).toEqual([0, 0]);
    expect(piece.end[0]).toBeCloseTo(5, 9);
    expect(trimmed.drawing.entities).toHaveLength(3); // e2, e3 and the new piece

    const noPick = click(trim, [50, 50]);
    expect(noPick.result.message).toMatch(/Pick an entity to trim/);

    const erase = createToolSession('erase');
    const erasePick = click(erase, [1, 0], { entityId: 'e1' });
    expect(erasePick.result).toEqual({ type: 'command', command: 'ERASE', ids: ['e1'] });
    const erased = applyToolResult(drawing, erasePick.result);
    expect(erased.label).toBe('ERASE');
    expect(erased.selection).toEqual([]);
    expect(getEntity(erased.drawing, 'e1')).toBeNull();
    expect(click(createToolSession('erase'), [1, 0]).result.message).toMatch(/Pick an entity to erase/);

    const lockedErase = click(createToolSession('erase'), [1, 10], { entityId: 'e2' });
    const blocked = applyToolResult(drawing, lockedErase.result);
    expect(blocked.error).toMatch(/locked/);
    expect(blocked.drawing).toBe(drawing);
  });

  test('cancel and backspace reset pending input; options update the session', () => {
    let session = createToolSession('line');
    session = toolMove(session, [1, 1]);
    session = click(session, [1, 1]).session;
    const cancelled = toolCancel(session);
    expect(cancelled.cancelled).toBe(true);
    expect(cancelled.session.points).toEqual([]);
    expect(cancelled.session.stage).toBe('idle');
    expect(cancelled.session.cursor).toBeNull();
    expect(toolCancel(createToolSession('select')).cancelled).toBe(false);

    const empty = toolBackspace(createToolSession('line'));
    expect(empty.points).toEqual([]);

    let options = createToolSession('line');
    options = setToolLayer(options, 'Walls');
    options = setToolSelection(options, ['e1', 'e2']);
    options = setToolDistance(options, 7);
    expect(options).toMatchObject({ layer: 'Walls', selection: ['e1', 'e2'], distance: 7 });
    expect(setToolDistance(options, -1).distance).toBe(7);
    expect(setToolLayer(options, '').layer).toBe('Walls');

    const errorResult = applyToolResult(createDrawing({ name: 'Error' }), { type: 'error', message: 'Bad input.' });
    expect(errorResult.error).toBe('Bad input.');
    expect(applyToolResult(createDrawing({ name: 'None' }), null).label).toBeNull();
  });

  test('drawing on a locked or hidden layer is refused', () => {
    const drawing = setupDrawing();

    let lockedLine = createToolSession('line', { layer: 'Locked' });
    lockedLine = click(click(lockedLine, [0, 0]).session, [5, 0]);
    const blocked = applyToolResult(drawing, lockedLine.result);
    expect(blocked.error).toMatch(/locked/);
    expect(blocked.drawing).toBe(drawing);

    const hidden = addLayer(createDrawing({ name: 'Hidden' }), { name: 'Roof', visible: false });
    let hiddenLine = createToolSession('line', { layer: 'Roof' });
    hiddenLine = click(click(hiddenLine, [0, 0]).session, [5, 0]);
    const hiddenBlocked = applyToolResult(hidden, hiddenLine.result);
    expect(hiddenBlocked.error).toMatch(/hidden/);
    expect(hiddenBlocked.drawing).toBe(hidden);
  });

  test('toolPrompt tells the user what the tool expects next', () => {
    expect(toolPrompt(createToolSession('select'), 0)).toMatch(/Click an entity/);
    expect(toolPrompt(createToolSession('select'), 2)).toMatch(/2 selected/);
    expect(toolPrompt(createToolSession('line'), 0)).toMatch(/start point/);
    expect(toolPrompt({ ...createToolSession('line'), points: [[0, 0]] }, 0)).toMatch(/end point/);
    expect(toolPrompt(createToolSession('arc'), 0)).toMatch(/centre/);
    expect(toolPrompt({ ...createToolSession('arc'), points: [[0, 0]] }, 0)).toMatch(/start point/);
    expect(toolPrompt({ ...createToolSession('arc'), points: [[0, 0], [1, 0]] }, 0)).toMatch(/end point/);
    expect(toolPrompt(createToolSession('move'), 0)).toMatch(/select entities first/i);
    expect(toolPrompt({ ...createToolSession('move'), points: [[0, 0]] }, 1)).toMatch(/target point/);
    expect(toolPrompt(createToolSession('offset'), 0)).toMatch(/offset distance/);
    expect(toolPrompt({ ...createToolSession('offset', { distance: 1 }) }, 0)).toMatch(/pick an entity/);
    expect(toolPrompt({ ...createToolSession('offset', { distance: 1 }), stage: 'side', entityId: 'e1' }, 0)).toMatch(/side/);
    expect(toolPrompt({ ...createToolSession('text'), stage: 'text', points: [[0, 0]] }, 0)).toMatch(/command line/);
    expect(toolPrompt(createToolSession('trim'), 0)).toMatch(/remove/);
    expect(toolPrompt(createToolSession('erase'), 0)).toMatch(/erase/);
  });

  test('a locked preview keeps the original entity visible position', () => {
    const drawing = setupDrawing();
    let session = createToolSession('move', { selection: ['e2'] });
    session = click(session, [0, 10]).session;
    expect(toolPreview(session, drawing, [5, 10])).toEqual([]);
  });
});
