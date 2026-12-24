import {
  entityCrossesRect,
  entityInWindow,
  hitTestEntity,
  pickEntity,
  rectFromPoints,
  selectAll,
  selectByDrag,
  selectCrossing,
  selectWindow
} from './selection';
import { addEntities, addLayer, createDrawing, updateLayer } from './model';

function sampleDrawing() {
  let drawing = createDrawing({ name: 'Selection' });
  drawing = addLayer(drawing, { name: 'Locked', locked: true });
  drawing = addLayer(drawing, { name: 'Hidden', visible: false });
  const added = addEntities(drawing, [
    { type: 'line', layer: '0', start: [0, 0], end: [10, 0] }, // e1
    { type: 'circle', layer: '0', center: [5, 0], radius: 1 }, // e2
    { type: 'arc', layer: '0', center: [20, 0], radius: 5, startAngle: 0, endAngle: 90 }, // e3
    { type: 'text', layer: '0', position: [30, 0], text: 'Gate', height: 2 }, // e4
    { type: 'line', layer: 'Locked', start: [-10, -10], end: [10, -10] }, // e5
    { type: 'point', layer: 'Hidden', position: [50, 50] } // e6
  ]);
  return added.drawing;
}

describe('CAD selection and hit testing', () => {
  test('hit tests lines, circles, arcs, text and points with a tolerance', () => {
    const line = { type: 'line', layer: '0', start: [0, 0], end: [10, 0] };
    expect(hitTestEntity(line, [5, 0.4], 0.5)).toBe(true);
    expect(hitTestEntity(line, [5, 0.6], 0.5)).toBe(false);
    expect(hitTestEntity(line, [11, 0], 0.5)).toBe(false);

    const circle = { type: 'circle', layer: '0', center: [0, 0], radius: 5 };
    expect(hitTestEntity(circle, [5, 0.3], 0.5)).toBe(true);
    expect(hitTestEntity(circle, [0, 0], 0.5)).toBe(false);

    const arc = { type: 'arc', layer: '0', center: [0, 0], radius: 5, startAngle: 0, endAngle: 90 };
    expect(hitTestEntity(arc, [3.5, 3.5], 0.2)).toBe(true);
    expect(hitTestEntity(arc, [3.5, -3.5], 0.2)).toBe(false);
    expect(hitTestEntity(arc, [5.1, 0], 0.2)).toBe(true);
    expect(hitTestEntity(arc, [0.1, 5], 0.2)).toBe(true); // endpoint of the arc
    expect(hitTestEntity(arc, [0, -5], 0.2)).toBe(false);

    const text = { type: 'text', layer: '0', position: [0, 0], text: 'Gate', height: 2 };
    expect(hitTestEntity(text, [1, 1], 0)).toBe(true);
    expect(hitTestEntity(text, [10, 1], 0)).toBe(false);

    const point = { type: 'point', layer: '0', position: [3, 3] };
    expect(hitTestEntity(point, [3.2, 3.2], 0.5)).toBe(true);
  });

  test('picks the topmost visible entity and skips hidden layers', () => {
    const drawing = sampleDrawing();
    const top = pickEntity(drawing, [5, 1], 0.2);
    expect(top.id).toBe('e2'); // circle is drawn after the line
    expect(pickEntity(drawing, [2, 0], 0.2).id).toBe('e1');
    expect(pickEntity(drawing, [50, 50], 0.2)).toBeNull(); // hidden point is skipped
    expect(pickEntity(drawing, [0.05, 0], 0.2).id).toBe('e1');
    expect(pickEntity(drawing, [-5, -10], 0.2).id).toBe('e5'); // locked layers can be picked
    expect(pickEntity(drawing, [-5, -10], 0.2, { includeLocked: false })).toBeNull();
    expect(pickEntity(drawing, [40, 40], 0.5)).toBeNull();
  });

  test('window selection needs the whole entity, crossing selection accepts intersections', () => {
    const drawing = sampleDrawing();
    const rect = { minX: 4, minY: -2, maxX: 6, maxY: 2 };
    expect(selectWindow(drawing, rect)).toEqual(['e2']);
    expect(selectCrossing(drawing, rect).sort()).toEqual(['e1', 'e2']);
    expect(entityInWindow(drawing.entities[1], rect)).toBe(true);
    expect(entityCrossesRect(drawing.entities[0], rect)).toBe(true);
  });

  test('a large circle around a small rectangle does not cross-select', () => {
    const drawing = addEntities(createDrawing({ name: 'Circle' }), [
      { type: 'circle', layer: '0', center: [0, 0], radius: 20 }
    ]).drawing;
    const rect = rectFromPoints([-2, -2], [2, 2]);
    expect(selectCrossing(drawing, rect)).toEqual([]);
    expect(selectWindow(drawing, rect)).toEqual([]);
    const bigger = rectFromPoints([-25, -25], [25, 25]);
    expect(selectWindow(drawing, bigger)).toEqual(['e1']);
  });

  test('drag direction chooses window (left to right) or crossing (right to left)', () => {
    const drawing = sampleDrawing();
    expect(selectByDrag(drawing, [4, -2], [6, 2])).toEqual(['e2']);
    expect(selectByDrag(drawing, [6, -2], [4, 2]).sort()).toEqual(['e1', 'e2']);
  });

  test('select all skips hidden layers', () => {
    const drawing = sampleDrawing();
    const all = selectAll(drawing);
    expect(all).toEqual(['e1', 'e2', 'e3', 'e4', 'e5']);
    expect(selectAll({ ...drawing, layers: updateLayer(drawing, 'Locked', { visible: false }).layers })).toEqual(['e1', 'e2', 'e3', 'e4']);
  });
});
