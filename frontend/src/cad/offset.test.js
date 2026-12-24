import { offsetEntity, offsetSideSign } from './offset';

const closePoint = (point, expected) => {
  expect(point[0]).toBeCloseTo(expected[0], 6);
  expect(point[1]).toBeCloseTo(expected[1], 6);
};

describe('CAD offset math', () => {
  test('offsets a line to the side of the side point', () => {
    const line = { id: 'e1', type: 'line', layer: '0', start: [0, 0], end: [10, 0] };
    const up = offsetEntity(line, 2, [5, 5]);
    closePoint(up.start, [0, 2]);
    closePoint(up.end, [10, 2]);
    const down = offsetEntity(line, 2, [5, -5]);
    closePoint(down.start, [0, -2]);
    closePoint(down.end, [10, -2]);
    expect(offsetSideSign(line, [5, 5])).toBe(1);
    expect(offsetSideSign(line, [5, -5])).toBe(-1);
    // No side point: left of the line direction.
    closePoint(offsetEntity(line, 2).start, [0, 2]);
    expect(offsetEntity({ ...line, start: [0, 0], end: [0, 0] }, 1)).toBeNull();
    expect(offsetEntity(line, 0, [0, 1])).toBeNull();
  });

  test('offsets circles and arcs and refuses a non-positive radius', () => {
    const circle = { id: 'e1', type: 'circle', layer: '0', center: [4, 4], radius: 3 };
    expect(offsetEntity(circle, 1, [10, 4]).radius).toBe(4);
    expect(offsetEntity(circle, 1, [4, 4]).radius).toBe(2);
    expect(offsetEntity(circle, 3, [4, 4])).toBeNull();

    const arc = { id: 'e2', type: 'arc', layer: '0', center: [0, 0], radius: 5, startAngle: 10, endAngle: 100 };
    const bigger = offsetEntity(arc, 2, [10, 1]);
    expect(bigger).toMatchObject({ type: 'arc', radius: 7, startAngle: 10, endAngle: 100, center: [0, 0] });
    expect(offsetEntity(arc, 6, [0, 0])).toBeNull();
  });

  test('offsets a closed square inward and outward', () => {
    const square = {
      id: 'e1',
      type: 'polyline',
      layer: '0',
      closed: true,
      vertices: [[0, 0], [10, 0], [10, 10], [0, 10]]
    };
    const inward = offsetEntity(square, 2, [5, 5]);
    expect(inward.closed).toBe(true);
    expect(inward.vertices).toHaveLength(4);
    closePoint(inward.vertices[0], [2, 2]);
    closePoint(inward.vertices[1], [8, 2]);
    closePoint(inward.vertices[2], [8, 8]);
    closePoint(inward.vertices[3], [2, 8]);

    const outward = offsetEntity(square, 2, [-1, 5]);
    closePoint(outward.vertices[0], [-2, -2]);
    closePoint(outward.vertices[1], [12, -2]);
    closePoint(outward.vertices[2], [12, 12]);
    closePoint(outward.vertices[3], [-2, 12]);
  });

  test('offsets an open polyline with a miter join', () => {
    const shape = {
      id: 'e1',
      type: 'polyline',
      layer: '0',
      closed: false,
      vertices: [[0, 0], [10, 0], [10, 10]]
    };
    const result = offsetEntity(shape, 2, [5, 5]);
    expect(result.closed).toBe(false);
    expect(result.vertices).toHaveLength(3);
    closePoint(result.vertices[0], [0, 2]);
    closePoint(result.vertices[1], [8, 2]);
    closePoint(result.vertices[2], [8, 10]);
  });

  test('rejects unsupported entities', () => {
    expect(offsetEntity({ type: 'point', layer: '0', position: [0, 0] }, 1, [0, 0])).toBeNull();
    expect(offsetEntity({ type: 'text', layer: '0', position: [0, 0], text: 'A', height: 1 }, 1, [0, 0])).toBeNull();
  });
});
