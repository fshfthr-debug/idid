import { CAD_THEME, drawEntity, drawGrid, drawScene, drawSelectionRect, drawSnapMarker } from './renderer';
import { createViewport } from './viewport';
import { addEntities, addLayer, createDrawing } from './model';

function fakeContext() {
  const ctx = {
    calls: [],
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    globalAlpha: 1,
    font: '',
    textAlign: '',
    textBaseline: '',
    dash: []
  };
  ['save', 'restore', 'beginPath', 'closePath', 'stroke', 'fill', 'moveTo', 'lineTo', 'arc', 'rect',
    'fillRect', 'strokeRect', 'fillText', 'setLineDash'].forEach(name => {
    ctx[name] = (...args) => {
      if (name === 'setLineDash') ctx.dash = args[0];
      ctx.calls.push({
        name,
        args,
        fillStyle: ctx.fillStyle,
        strokeStyle: ctx.strokeStyle,
        lineWidth: ctx.lineWidth,
        globalAlpha: ctx.globalAlpha,
        dash: ctx.dash.slice(),
        font: ctx.font,
        textAlign: ctx.textAlign,
        textBaseline: ctx.textBaseline
      });
    };
  });
  return ctx;
}

function sceneDrawing() {
  let drawing = createDrawing({ name: 'Render' });
  drawing = addLayer(drawing, { name: 'Dashed', color: '#ff0000', lineType: 'dashed' });
  drawing = addLayer(drawing, { name: 'Locked', color: '#00ff00', locked: true });
  drawing = addLayer(drawing, { name: 'Hidden', visible: false });
  drawing = addLayer(drawing, { name: 'Dotted', color: '#0000ff', lineType: 'dotted' });
  const added = addEntities(drawing, [
    { type: 'line', layer: '0', start: [0, 0], end: [10, 0] }, // e1
    { type: 'line', layer: 'Dashed', start: [0, 5], end: [10, 5] }, // e2
    { type: 'line', layer: 'Locked', start: [0, 10], end: [10, 10] }, // e3
    { type: 'line', layer: 'Hidden', start: [0, 15], end: [10, 15] }, // e4
    { type: 'line', layer: 'Dotted', start: [0, 20], end: [10, 20] } // e5
  ]);
  return added.drawing;
}

describe('CAD canvas renderer', () => {
  test('draws background, visible entities with layer colours and skips hidden layers', () => {
    const viewport = createViewport({ width: 800, height: 600, scale: 10, center: [5, 10] });
    const ctx = fakeContext();
    drawScene(ctx, { drawing: sceneDrawing(), viewport, showGrid: false });

    const background = ctx.calls.find(call => call.name === 'fillRect');
    expect(background.fillStyle).toBe(CAD_THEME.background);
    expect(background.args).toEqual([0, 0, 800, 600]);

    const strokes = ctx.calls.filter(call => call.name === 'stroke');
    expect(strokes).toHaveLength(4); // hidden layer line is not drawn

    const continuous = strokes.find(call => call.strokeStyle === '#e2e8f0');
    expect(continuous.dash).toEqual([]);
    expect(continuous.lineWidth).toBe(1.2);
    expect(continuous.globalAlpha).toBe(1);

    const dashed = strokes.find(call => call.strokeStyle === '#ff0000');
    expect(dashed.dash).toEqual([8, 5]);

    const dotted = strokes.find(call => call.strokeStyle === '#0000ff');
    expect(dotted.dash).toEqual([1.5, 4]);

    const locked = strokes.find(call => call.strokeStyle === '#00ff00');
    expect(locked.globalAlpha).toBe(0.55);
  });

  test('highlights selected and hovered entities', () => {
    const viewport = createViewport({ width: 800, height: 600, scale: 10, center: [5, 10] });
    const ctx = fakeContext();
    drawScene(ctx, { drawing: sceneDrawing(), viewport, showGrid: false, selection: ['e1'], hoverId: 'e2' });
    const strokes = ctx.calls.filter(call => call.name === 'stroke');
    const selected = strokes.find(call => call.strokeStyle === CAD_THEME.selection);
    expect(selected.lineWidth).toBe(2.4);
    const hovered = strokes.find(call => call.strokeStyle === CAD_THEME.hover);
    expect(hovered.lineWidth).toBe(2.2);
    expect(selected.globalAlpha).toBe(1);
  });

  test('draws arcs counter-clockwise on screen and circles with the scaled radius', () => {
    const viewport = createViewport({ width: 800, height: 600, scale: 10, center: [0, 0] });
    const ctx = fakeContext();
    drawEntity(ctx, viewport, {
      type: 'arc', layer: '0', center: [0, 0], radius: 2, startAngle: 0, endAngle: 90
    }, { color: '#ffffff' });
    const arcCall = ctx.calls.find(call => call.name === 'arc');
    expect(arcCall.args[0]).toBeCloseTo(400, 9);
    expect(arcCall.args[1]).toBeCloseTo(300, 9);
    expect(arcCall.args[2]).toBeCloseTo(20, 9);
    expect(arcCall.args[3]).toBeCloseTo(0, 9);
    expect(arcCall.args[4]).toBeCloseTo(-Math.PI / 2, 9);
    expect(arcCall.args[5]).toBe(true);

    const circleCtx = fakeContext();
    drawEntity(circleCtx, viewport, { type: 'circle', layer: '0', center: [1, 1], radius: 3 }, { color: '#00ffff' });
    const circleCall = circleCtx.calls.find(call => call.name === 'arc');
    expect(circleCall.args[2]).toBeCloseTo(30, 9);
    expect(circleCall.args[4]).toBeCloseTo(Math.PI * 2, 9);
  });

  test('draws lines, polylines, points and text', () => {
    const viewport = createViewport({ width: 800, height: 600, scale: 10, center: [0, 0] });
    const ctx = fakeContext();
    drawEntity(ctx, viewport, { type: 'line', layer: '0', start: [0, 0], end: [10, 0] }, { color: '#ffffff' });
    const moves = ctx.calls.filter(call => call.name === 'moveTo' || call.name === 'lineTo');
    expect(moves.map(call => call.args)).toEqual([[400, 300], [500, 300]]);

    const polyCtx = fakeContext();
    drawEntity(polyCtx, viewport, {
      type: 'polyline', layer: '0', closed: true, vertices: [[0, 0], [1, 0], [1, 1]]
    }, { color: '#ffffff' });
    expect(polyCtx.calls.some(call => call.name === 'closePath')).toBe(true);

    const pointCtx = fakeContext();
    drawEntity(pointCtx, viewport, { type: 'point', layer: '0', position: [1, 2] }, { color: '#ffffff' });
    expect(pointCtx.calls.some(call => call.name === 'arc')).toBe(true);

    const textCtx = fakeContext();
    drawEntity(textCtx, viewport, {
      type: 'text', layer: '0', position: [1, 2], text: 'Gate', height: 2.5
    }, { color: '#abcdef' });
    const textCall = textCtx.calls.find(call => call.name === 'fillText');
    expect(textCall.args[0]).toBe('Gate');
    expect(textCall.args[1]).toBeCloseTo(410, 9);
    expect(textCall.args[2]).toBeCloseTo(280, 9);
    expect(textCall.font).toBe('25px "Noto Sans", sans-serif');
    expect(textCall.fillStyle).toBe('#abcdef');
  });

  test('draws the grid, preview, selection rectangle and snap marker', () => {
    const viewport = createViewport({ width: 800, height: 600, scale: 10, center: [0, 0] });
    const gridCtx = fakeContext();
    drawGrid(gridCtx, viewport);
    expect(gridCtx.calls.some(call => call.strokeStyle === CAD_THEME.grid)).toBe(true);
    expect(gridCtx.calls.some(call => call.strokeStyle === CAD_THEME.gridMajor)).toBe(true);
    expect(gridCtx.calls.some(call => call.strokeStyle === CAD_THEME.axisX)).toBe(true);
    expect(gridCtx.calls.some(call => call.strokeStyle === CAD_THEME.axisY)).toBe(true);

    const rectCtx = fakeContext();
    drawSelectionRect(rectCtx, viewport, { minX: -1, minY: -1, maxX: 1, maxY: 1 }, 'crossing');
    const fill = rectCtx.calls.find(call => call.name === 'fillRect');
    expect(fill.fillStyle).toBe(CAD_THEME.rectCrossing);
    expect(fill.args).toEqual([390, 290, 20, 20]);

    const sceneCtx = fakeContext();
    drawScene(sceneCtx, {
      drawing: createDrawing({ name: 'Empty' }),
      viewport,
      showGrid: false,
      preview: [{ type: 'line', layer: '0', start: [0, 0], end: [5, 5] }],
      snap: { type: 'endpoint', point: [0, 0] },
      selectionRect: { rect: { minX: 0, minY: 0, maxX: 5, maxY: 5 }, mode: 'window' }
    });
    const previewStroke = sceneCtx.calls.find(call => call.name === 'stroke' && call.strokeStyle === CAD_THEME.preview);
    expect(previewStroke.dash).toEqual([6, 4]);
    expect(sceneCtx.calls.some(call => call.strokeStyle === CAD_THEME.snap && call.name === 'rect')).toBe(true);
    expect(sceneCtx.calls.some(call => call.name === 'strokeRect')).toBe(true);
  });

  test('drawSnapMarker ignores an empty snap and draws each type', () => {
    const viewport = createViewport({ width: 800, height: 600, scale: 10, center: [0, 0] });
    const emptyCtx = fakeContext();
    drawSnapMarker(emptyCtx, viewport, null);
    expect(emptyCtx.calls).toHaveLength(0);

    ['endpoint', 'midpoint', 'center', 'intersection', 'nearest', 'grid'].forEach(type => {
      const ctx = fakeContext();
      drawSnapMarker(ctx, viewport, { type, point: [1, 1] });
      expect(ctx.calls.some(call => call.name === 'stroke' && call.strokeStyle === CAD_THEME.snap)).toBe(true);
    });
  });
});
