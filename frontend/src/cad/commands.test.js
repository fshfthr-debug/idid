import {
  CadEditError,
  copyEntities,
  eraseEntities,
  moveEntities,
  offsetEntityCommand,
  rotateEntities,
  trimEntityCommand
} from './commands';
import { addEntities, addLayer, createDrawing, getEntity } from './model';

function setup() {
  let drawing = createDrawing({ name: 'Commands' });
  drawing = addLayer(drawing, { name: 'Locked', locked: true });
  drawing = addLayer(drawing, { name: 'Hidden', visible: false });
  const added = addEntities(drawing, [
    { type: 'line', layer: '0', start: [0, 0], end: [10, 0] }, // e1
    { type: 'line', layer: 'Locked', start: [0, 10], end: [10, 10] }, // e2
    { type: 'line', layer: 'Hidden', start: [0, 20], end: [10, 20] }, // e3
    { type: 'circle', layer: '0', center: [20, 20], radius: 5 }, // e4
    { type: 'arc', layer: '0', center: [10, 0], radius: 2, startAngle: 0, endAngle: 90 } // e5
  ]);
  return added.drawing;
}

describe('CAD editing commands', () => {
  test('MOVE translates selected entities and rejects locked, hidden or missing ones', () => {
    const drawing = setup();
    const result = moveEntities(drawing, ['e1'], [5, 3]);
    expect(result.label).toBe('MOVE');
    expect(result.selection).toEqual(['e1']);
    expect(getEntity(result.drawing, 'e1')).toMatchObject({ start: [5, 3], end: [15, 3] });
    expect(getEntity(drawing, 'e1')).toMatchObject({ start: [0, 0], end: [10, 0] }); // input unchanged
    expect(result.drawing.entities).toHaveLength(5);

    expect(() => moveEntities(drawing, ['e2'], [1, 0])).toThrow(/locked/);
    expect(() => moveEntities(drawing, ['e3'], [1, 0])).toThrow(/hidden/);
    expect(() => moveEntities(drawing, [], [1, 0])).toThrow(/Select at least one/);
    expect(() => moveEntities(drawing, ['missing'], [1, 0])).toThrow(/not found/);
    expect(() => moveEntities(drawing, ['e1'], [NaN, 0])).toThrow(/not a valid point/);
    expect(() => moveEntities(drawing, ['e1'], [1, -2])).not.toThrow();
  });

  test('COPY adds shifted copies with new ids', () => {
    const drawing = setup();
    const result = copyEntities(drawing, ['e1'], [0, 5], 2);
    expect(result.label).toBe('COPY');
    expect(result.selection).toEqual(['e6', 'e7']);
    expect(result.createdIds).toEqual(['e6', 'e7']);
    expect(result.drawing.entities).toHaveLength(7);
    expect(getEntity(result.drawing, 'e6')).toMatchObject({ start: [0, 5], end: [10, 5] });
    expect(getEntity(result.drawing, 'e7')).toMatchObject({ start: [0, 10], end: [10, 10] });
    expect(getEntity(result.drawing, 'e1')).toMatchObject({ start: [0, 0], end: [10, 0] });
    expect(() => copyEntities(drawing, ['e1'], [0, 5], 0)).toThrow(CadEditError);
    expect(() => copyEntities(drawing, ['e2'], [0, 5], 1)).toThrow(/locked/);
  });

  test('ROTATE turns lines and arcs around a base point', () => {
    const drawing = setup();
    const result = rotateEntities(drawing, ['e1', 'e5'], [0, 0], 90);
    expect(result.label).toBe('ROTATE');
    expect(result.selection).toEqual(['e1', 'e5']);
    expect(getEntity(result.drawing, 'e1').start[0]).toBeCloseTo(0, 9);
    expect(getEntity(result.drawing, 'e1').start[1]).toBeCloseTo(0, 9);
    expect(getEntity(result.drawing, 'e1').end[0]).toBeCloseTo(0, 9);
    expect(getEntity(result.drawing, 'e1').end[1]).toBeCloseTo(10, 9);
    const arc = getEntity(result.drawing, 'e5');
    expect(arc.center[0]).toBeCloseTo(0, 9);
    expect(arc.center[1]).toBeCloseTo(10, 9);
    expect(arc.startAngle).toBeCloseTo(90, 9);
    expect(arc.endAngle).toBeCloseTo(180, 9);
    expect(() => rotateEntities(drawing, ['e1'], [0, 0], NaN)).toThrow(/degrees/);
    expect(() => rotateEntities(drawing, ['e2'], [0, 0], 45)).toThrow(/locked/);
  });

  test('OFFSET adds a parallel entity and validates its input', () => {
    const drawing = setup();
    const result = offsetEntityCommand(drawing, 'e1', 2, [5, 5]);
    expect(result.label).toBe('OFFSET');
    expect(result.selection).toEqual(['e6']);
    expect(getEntity(result.drawing, 'e6')).toMatchObject({ type: 'line', start: [0, 2], end: [10, 2] });
    expect(result.drawing.entities).toHaveLength(6);
    expect(getEntity(result.drawing, 'e1')).toMatchObject({ start: [0, 0], end: [10, 0] });

    expect(() => offsetEntityCommand(drawing, 'e1', 0, [5, 5])).toThrow(/greater than 0/);
    expect(() => offsetEntityCommand(drawing, 'e1', 2, null)).toThrow(/side of the offset/);
    expect(() => offsetEntityCommand(drawing, 'e4', 10, [20, 20])).toThrow(/cannot be offset/);
    expect(() => offsetEntityCommand(drawing, 'e2', 1, [0, 15])).toThrow(/locked/);
    expect(() => offsetEntityCommand(drawing, 'missing', 1, [0, 0])).toThrow(/not found/);
  });

  test('TRIM removes the picked part and replaces the entity with the remainder', () => {
    const drawing = addEntities(setup(), [
      { type: 'line', layer: '0', start: [5, -5], end: [5, 5] } // e6 cutting edge
    ]).drawing;
    const result = trimEntityCommand(drawing, 'e1', ['e6'], [8, 0]);
    expect(result.label).toBe('TRIM');
    expect(result.createdIds).toHaveLength(1);
    expect(result.selection).toEqual(result.createdIds);
    expect(getEntity(result.drawing, 'e1')).toBeNull();
    const piece = getEntity(result.drawing, result.createdIds[0]);
    expect(piece.start).toEqual([0, 0]);
    expect(piece.end[0]).toBeCloseTo(5, 9);
    expect(piece.end[1]).toBeCloseTo(0, 9);
    expect(getEntity(result.drawing, 'e6')).not.toBeNull();
    expect(getEntity(drawing, 'e1')).not.toBeNull(); // input unchanged

    expect(() => trimEntityCommand(drawing, 'e1', ['e4'], [8, 0])).toThrow(/crosses another entity/);
    expect(() => trimEntityCommand(drawing, 'e2', ['e6'], [8, 10])).toThrow(/locked/);
    expect(() => trimEntityCommand(drawing, 'e1', ['e6'], null)).toThrow(/not a valid point/);
  });

  test('ERASE deletes selected entities and respects layer locks', () => {
    const drawing = setup();
    const result = eraseEntities(drawing, ['e1', 'e4']);
    expect(result.label).toBe('ERASE');
    expect(result.selection).toEqual([]);
    expect(result.drawing.entities.map(entity => entity.id)).toEqual(['e2', 'e3', 'e5']);
    expect(() => eraseEntities(drawing, ['e2'])).toThrow(/locked/);
    expect(() => eraseEntities(drawing, ['e3'])).toThrow(/hidden/);
    expect(() => eraseEntities(drawing, [])).toThrow(/Select at least one/);
  });
});
