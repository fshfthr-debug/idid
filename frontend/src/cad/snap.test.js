import { SNAP_MODES, entitySnapPoints, findSnap } from './snap';
import { addEntities, addLayer, createDrawing } from './model';

function snapDrawing() {
  const drawing = createDrawing({ name: 'Snap' });
  const withLayer = addLayer(drawing, { name: 'Hidden', visible: false });
  return addEntities(withLayer, [
    { type: 'line', layer: '0', start: [0, 0], end: [10, 0] }, // e1
    { type: 'line', layer: '0', start: [5, -5], end: [5, 5] }, // e2
    { type: 'line', layer: '0', start: [0, 10], end: [10, 10] }, // e3
    { type: 'circle', layer: '0', center: [20, 0], radius: 5 }, // e4
    { type: 'line', layer: 'Hidden', start: [0, 30], end: [10, 30] }, // e5
    { type: 'arc', layer: '0', center: [40, 0], radius: 5, startAngle: 0, endAngle: 90 } // e6
  ]).drawing;
}

describe('CAD snap math', () => {
  test('lists snap points for each entity type', () => {
    const linePoints = entitySnapPoints({ type: 'line', start: [0, 0], end: [10, 0] });
    expect(linePoints).toEqual([
      { type: 'endpoint', point: [0, 0] },
      { type: 'endpoint', point: [10, 0] },
      { type: 'midpoint', point: [5, 0] }
    ]);
    const arcPoints = entitySnapPoints({ type: 'arc', center: [0, 0], radius: 5, startAngle: 0, endAngle: 90 });
    expect(arcPoints.map(entry => entry.type)).toEqual(['endpoint', 'endpoint', 'midpoint', 'center']);
    expect(arcPoints[0].point[0]).toBeCloseTo(5, 9);
    expect(arcPoints[2].point[0]).toBeCloseTo(5 * Math.cos(Math.PI / 4), 9);
    const square = entitySnapPoints({ type: 'polyline', closed: true, vertices: [[0, 0], [4, 0], [4, 4], [0, 4]] });
    expect(square.filter(entry => entry.type === 'endpoint')).toHaveLength(4);
    expect(square.filter(entry => entry.type === 'midpoint')).toHaveLength(4);
  });

  test('snaps to endpoints, midpoints, centres and intersections by priority', () => {
    const drawing = snapDrawing();
    const endpoint = findSnap(drawing, [0.1, 0.2], { tolerance: 1 });
    expect(endpoint).toMatchObject({ type: 'endpoint', point: [0, 0], entityId: 'e1', label: 'Endpoint' });

    const midpoint = findSnap(drawing, [5.1, 10.2], { tolerance: 1 });
    expect(midpoint).toMatchObject({ type: 'midpoint', point: [5, 10], entityId: 'e3' });

    const center = findSnap(drawing, [20.2, 0.1], { tolerance: 1 });
    expect(center).toMatchObject({ type: 'center', point: [20, 0], entityId: 'e4' });

    const intersection = findSnap(drawing, [5.1, 0.2], { tolerance: 1 });
    expect(intersection).toMatchObject({ type: 'intersection', point: [5, 0] });
    expect(intersection.distance).toBeLessThan(0.3);

    const arcCenter = findSnap(drawing, [40.1, 0.1], { tolerance: 1 });
    expect(arcCenter).toMatchObject({ type: 'center', point: [40, 0], entityId: 'e6' });
  });

  test('snaps to the nearest point on a line', () => {
    const drawing = snapDrawing();
    const nearest = findSnap(drawing, [3, 0.4], { tolerance: 1 });
    expect(nearest).toMatchObject({ type: 'nearest', entityId: 'e1' });
    expect(nearest.point[0]).toBeCloseTo(3, 9);
    expect(nearest.point[1]).toBeCloseTo(0, 9);
  });

  test('grid snap rounds to the grid and has the lowest priority', () => {
    const drawing = snapDrawing();
    const gridOnly = findSnap(drawing, [1.26, -0.74], {
      tolerance: 0,
      gridSize: 0.5,
      modes: { endpoint: false, intersection: false, midpoint: false, center: false, nearest: false, grid: true }
    });
    expect(gridOnly).toMatchObject({ type: 'grid', point: [1.5, -0.5] });

    const objectWins = findSnap(drawing, [0.1, 0.1], { tolerance: 0.5, gridSize: 0.1 });
    expect(objectWins.type).toBe('endpoint');

    const gridFallback = findSnap(drawing, [2.13, 0.22], { tolerance: 0.05, gridSize: 0.5 });
    expect(gridFallback).toMatchObject({ type: 'grid', point: [2, 0] });

    const gridOff = findSnap(drawing, [2, 0.2], { tolerance: 0.05, modes: { grid: false } });
    expect(gridOff).toBeNull();
  });

  test('respects hidden layers, modes and excluded entities', () => {
    const drawing = snapDrawing();
    const noModes = { endpoint: false, intersection: false, midpoint: false, center: false, nearest: false, grid: false };
    expect(findSnap(drawing, [0.1, 30.1], { tolerance: 1, modes: noModes })).toBeNull(); // hidden layer
    const excluded = findSnap(drawing, [5.1, 0.2], { tolerance: 1, excludeIds: ['e1'], modes: { ...SNAP_MODES, grid: false } });
    expect(excluded).toMatchObject({ type: 'midpoint', point: [5, 0], entityId: 'e2' });
    expect(findSnap(drawing, [0.1, 0.1], { tolerance: 1, modes: { endpoint: false, intersection: false, midpoint: false, center: false, nearest: false, grid: false } })).toBeNull();
    expect(findSnap(drawing, [100, 100], { tolerance: 1, gridSize: null })).toBeNull();
  });
});
