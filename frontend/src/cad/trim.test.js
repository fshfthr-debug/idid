import { trimEntityGeometry } from './trim';

const line = (id, start, end) => ({ id, type: 'line', layer: '0', start, end });

describe('CAD trim math', () => {
  test('trims a line between its intersections with two cutting lines', () => {
    const target = line('t', [0, 0], [10, 0]);
    const first = line('c1', [3, -5], [3, 5]);
    const second = line('c2', [7, -5], [7, 5]);

    const right = trimEntityGeometry(target, [first], [8, 0]);
    expect(right).toHaveLength(1);
    expect(right[0].start).toEqual([0, 0]);
    expect(right[0].end[0]).toBeCloseTo(3, 9);
    expect(right[0].id).toBeUndefined();

    const left = trimEntityGeometry(target, [first], [1, 0]);
    expect(left).toHaveLength(1);
    expect(left[0].start[0]).toBeCloseTo(3, 9);
    expect(left[0].end).toEqual([10, 0]);

    const middle = trimEntityGeometry(target, [first, second], [5, 0]);
    expect(middle).toHaveLength(2);
    expect(middle[0].end[0]).toBeCloseTo(3, 9);
    expect(middle[1].start[0]).toBeCloseTo(7, 9);

    expect(trimEntityGeometry(target, [], [5, 0])).toBeNull();
    expect(trimEntityGeometry(target, [first, second], [3, 0])).toBeNull(); // picking on a cut is ambiguous
    expect(trimEntityGeometry(target, [first], [10, 0])).toBeNull();
  });

  test('trims a circle into an arc', () => {
    const circle = { id: 'c', type: 'circle', layer: '0', center: [0, 0], radius: 5 };
    const diameter = line('cut', [-10, 0], [10, 0]);

    const upperRemoved = trimEntityGeometry(circle, [diameter], [0, 4]);
    expect(upperRemoved).toHaveLength(1);
    expect(upperRemoved[0]).toMatchObject({ type: 'arc', center: [0, 0], radius: 5 });
    expect(upperRemoved[0].startAngle).toBeCloseTo(180, 6);
    expect(upperRemoved[0].endAngle).toBeCloseTo(360, 6);

    const lowerRemoved = trimEntityGeometry(circle, [diameter], [0, -4]);
    expect(lowerRemoved).toHaveLength(1);
    expect(lowerRemoved[0].startAngle).toBeCloseTo(0, 6);
    expect(lowerRemoved[0].endAngle).toBeCloseTo(180, 6);

    expect(trimEntityGeometry(circle, [line('miss', [10, 0], [20, 0])], [0, 5])).toBeNull();
  });

  test('trims an arc and keeps the sweep within the original arc', () => {
    const arc = { id: 'a', type: 'arc', layer: '0', center: [0, 0], radius: 5, startAngle: 0, endAngle: 180 };
    const vertical = line('cut', [0, -10], [0, 10]);

    const rightRemoved = trimEntityGeometry(arc, [vertical], [4, 3]);
    expect(rightRemoved).toHaveLength(1);
    expect(rightRemoved[0].startAngle).toBeCloseTo(90, 6);
    expect(rightRemoved[0].endAngle).toBeCloseTo(180, 6);

    const leftRemoved = trimEntityGeometry(arc, [vertical], [-4, 3]);
    expect(leftRemoved).toHaveLength(1);
    expect(leftRemoved[0].startAngle).toBeCloseTo(0, 6);
    expect(leftRemoved[0].endAngle).toBeCloseTo(90, 6);

    // A cutting edge that only touches the arc at its endpoints does not trim it.
    expect(trimEntityGeometry(arc, [line('x', [-10, 0], [10, 0])], [4, 3])).toBeNull();
  });

  test('trims an open polyline into one or two polylines', () => {
    const shape = {
      id: 'p',
      type: 'polyline',
      layer: '0',
      closed: false,
      vertices: [[0, 0], [10, 0], [10, 10]]
    };
    const oneCut = trimEntityGeometry(shape, [line('c', [5, -5], [5, 5])], [8, 0]);
    expect(oneCut).toHaveLength(1);
    expect(oneCut[0].closed).toBe(false);
    expect(oneCut[0].vertices).toEqual([[0, 0], [5, 0]]);

    const twoCuts = trimEntityGeometry(
      shape,
      [line('c1', [5, -5], [5, 5]), line('c2', [5, 5], [15, 5])],
      [10, 2]
    );
    expect(twoCuts).toHaveLength(2);
    expect(twoCuts[0].vertices).toEqual([[0, 0], [5, 0]]);
    expect(twoCuts[1].vertices[0][0]).toBeCloseTo(10, 6);
    expect(twoCuts[1].vertices[0][1]).toBeCloseTo(5, 6);
    expect(twoCuts[1].vertices[1]).toEqual([10, 10]);
  });

  test('trims a closed polyline into an open polyline', () => {
    const square = {
      id: 's',
      type: 'polyline',
      layer: '0',
      closed: true,
      vertices: [[0, 0], [10, 0], [10, 10], [0, 10]]
    };
    const cutter = line('c', [5, -5], [5, 15]);
    const result = trimEntityGeometry(square, [cutter], [8, 0]);
    expect(result).toHaveLength(1);
    expect(result[0].closed).toBe(false);
    const vertices = result[0].vertices;
    expect(vertices).toHaveLength(4);
    expect(vertices[0][0]).toBeCloseTo(5, 6);
    expect(vertices[0][1]).toBeCloseTo(10, 6);
    expect(vertices[1]).toEqual([0, 10]);
    expect(vertices[2]).toEqual([0, 0]);
    expect(vertices[3][0]).toBeCloseTo(5, 6);
    expect(vertices[3][1]).toBeCloseTo(0, 6);
  });

  test('does not trim points or text', () => {
    expect(trimEntityGeometry({ type: 'point', layer: '0', position: [0, 0] }, [], [0, 0])).toBeNull();
    expect(trimEntityGeometry({ type: 'text', layer: '0', position: [0, 0], text: 'A', height: 1 }, [], [0, 0])).toBeNull();
  });
});
