import {
  angleFromCenter,
  angleOnArc,
  arcPointAt,
  closestPointOnEntity,
  distance,
  drawingBounds,
  entityBounds,
  entityPrimitives,
  intersectEntities,
  intersectSegmentArc,
  normalizeArcAngles,
  rotateEntity,
  translateEntity
} from './geometry';
import { createDrawing, addEntities } from './model';

const close = (actual, expected, digits = 6) => {
  expect(actual).toBeCloseTo(expected, digits);
};

const closePoint = (point, expected, digits = 6) => {
  expect(point[0]).toBeCloseTo(expected[0], digits);
  expect(point[1]).toBeCloseTo(expected[1], digits);
};

describe('CAD geometry', () => {
  test('normalises arc angles with a CCW sweep that may pass 360', () => {
    expect(normalizeArcAngles(350, 10)).toEqual({ startAngle: 350, endAngle: 370, sweep: 20 });
    expect(normalizeArcAngles(-90, 0)).toEqual({ startAngle: 270, endAngle: 360, sweep: 90 });
    expect(normalizeArcAngles(0, 0).sweep).toBe(0);
    expect(angleOnArc(5, 350, 370)).toBe(true);
    expect(angleOnArc(90, 350, 370)).toBe(false);
    expect(angleOnArc(359.99999999, 0, 90)).toBe(true);
    expect(angleFromCenter([1, 1], [1, 5])).toBe(90);
  });

  test('finds intersections of lines, circles, arcs and polylines', () => {
    const horizontal = { id: 'a', type: 'line', layer: '0', start: [-5, 0], end: [5, 0] };
    const vertical = { id: 'b', type: 'line', layer: '0', start: [0, -5], end: [0, 5] };
    const verticalAtTwo = { id: 'c', type: 'line', layer: '0', start: [2, -5], end: [2, 5] };
    const parallel = { id: 'd', type: 'line', layer: '0', start: [-5, 1], end: [5, 1] };

    expect(intersectEntities(horizontal, vertical)).toEqual([[0, 0]]);
    expect(intersectEntities(horizontal, parallel)).toEqual([]);
    expect(intersectEntities(horizontal, verticalAtTwo)).toEqual([[2, 0]]);

    const circle = { id: 'e', type: 'circle', layer: '0', center: [0, 0], radius: 2 };
    const circleHits = intersectEntities(horizontal, circle);
    expect(circleHits).toHaveLength(2);
    expect(circleHits.map(point => point[0]).sort((a, b) => a - b)[0]).toBeCloseTo(-2, 6);
    expect(circleHits.map(point => point[0]).sort((a, b) => a - b)[1]).toBeCloseTo(2, 6);

    const tangent = { type: 'line', layer: '0', start: [-5, 2], end: [5, 2] };
    expect(intersectEntities(tangent, circle)).toEqual([[0, 2]]);

    const arc = { id: 'f', type: 'arc', layer: '0', center: [0, 0], radius: 2, startAngle: 0, endAngle: 90 };
    const arcHits = intersectEntities(vertical, arc);
    expect(arcHits).toHaveLength(1);
    closePoint(arcHits[0], [0, 2]);
    expect(intersectSegmentArc([0, -5], [0, 5], arc)).toHaveLength(1); // lower point is outside the sweep

    const secondCircle = { id: 'g', type: 'circle', layer: '0', center: [2, 0], radius: 2 };
    const circleHits2 = intersectEntities(circle, secondCircle);
    expect(circleHits2).toHaveLength(2);
    circleHits2.forEach(point => {
      close(point[0], 1);
      close(Math.abs(point[1]), Math.sqrt(3));
    });

    const square = {
      id: 'h',
      type: 'polyline',
      layer: '0',
      closed: true,
      vertices: [[0, 0], [4, 0], [4, 4], [0, 4]]
    };
    const diagonal = { id: 'i', type: 'line', layer: '0', start: [-1, 2], end: [6, 2] };
    const squareHits = intersectEntities(square, diagonal);
    expect(squareHits).toHaveLength(2);
    expect(squareHits.map(point => point[0]).sort((a, b) => a - b)).toEqual([0, 4]);

    const pointEntity = { id: 'j', type: 'point', layer: '0', position: [0, 0] };
    expect(intersectEntities(horizontal, pointEntity)).toEqual([]);
  });

  test('finds the closest point on entities', () => {
    const line = { type: 'line', layer: '0', start: [0, 0], end: [10, 0] };
    const onLine = closestPointOnEntity(line, [4, 3]);
    closePoint(onLine.point, [4, 0]);
    close(onLine.distance, 3);

    const arc = { type: 'arc', layer: '0', center: [0, 0], radius: 5, startAngle: 0, endAngle: 90 };
    const onArc = closestPointOnEntity(arc, [3, 4]);
    closePoint(onArc.point, [3, 4]);
    close(onArc.distance, 0, 9);
    const outsideArc = closestPointOnEntity(arc, [0, -5]);
    closePoint(outsideArc.point, [5, 0]);
    close(outsideArc.distance, Math.sqrt(50));

    const circle = { type: 'circle', layer: '0', center: [0, 0], radius: 5 };
    const onCircle = closestPointOnEntity(circle, [10, 0]);
    closePoint(onCircle.point, [5, 0]);
    close(onCircle.distance, 5);

    const point = { type: 'point', layer: '0', position: [2, 3] };
    close(closestPointOnEntity(point, [2, 5]).distance, 2);
  });

  test('computes tight bounds, including arc quadrants', () => {
    const arc = { type: 'arc', layer: '0', center: [0, 0], radius: 10, startAngle: 350, endAngle: 370 };
    const bounds = entityBounds(arc);
    close(bounds.maxX, 10);
    close(bounds.minX, 10 * Math.cos(10 * Math.PI / 180));
    close(bounds.maxY, 10 * Math.sin(10 * Math.PI / 180));
    close(bounds.minY, -10 * Math.sin(10 * Math.PI / 180));

    const half = entityBounds({ type: 'arc', layer: '0', center: [0, 0], radius: 10, startAngle: 0, endAngle: 270 });
    close(half.maxX, 10);
    close(half.minX, -10);
    close(half.maxY, 10);
    close(half.minY, -10);

    const circle = entityBounds({ type: 'circle', layer: '0', center: [5, -2], radius: 3 });
    expect(circle).toEqual({ minX: 2, minY: -5, maxX: 8, maxY: 1 });

    const text = entityBounds({ type: 'text', layer: '0', position: [1, 2], text: 'AB', height: 2 });
    expect(text).toEqual({ minX: 1, minY: 2, maxX: 1 + 2 * 0.6 * 2, maxY: 4 });

    const arcPoint = arcPointAt({ center: [1, 1], radius: 2 }, 90);
    closePoint(arcPoint, [1, 3]);
  });

  test('drawing bounds skip hidden layers and return null when empty', () => {
    let drawing = createDrawing({ name: 'Bounds' });
    expect(drawingBounds(drawing)).toBeNull();
    const added = addEntities(drawing, [
      { type: 'line', layer: '0', start: [0, 0], end: [10, 5] },
      { type: 'circle', layer: 'Hidden', center: [100, 100], radius: 5 }
    ]);
    drawing = added.drawing;
    drawing = { ...drawing, layers: drawing.layers.map(layer => (layer.name === 'Hidden' ? { ...layer, visible: false } : layer)) };
    expect(drawingBounds(drawing)).toEqual({ minX: 0, minY: 0, maxX: 10, maxY: 5 });
    expect(drawingBounds(drawing, { visibleOnly: false })).toEqual({ minX: 0, minY: 0, maxX: 105, maxY: 105 });
  });

  test('translates and rotates entities with correct arc angles', () => {
    const line = { id: 'e1', type: 'line', layer: '0', start: [0, 0], end: [10, 0] };
    expect(translateEntity(line, 2, 3)).toMatchObject({ start: [2, 3], end: [12, 3] });
    const rotated = rotateEntity(line, [0, 0], 90);
    closePoint(rotated.start, [0, 0]);
    closePoint(rotated.end, [0, 10]);
    expect(rotateEntity(line, [0, 0], 90)).not.toBe(line);

    const arc = { id: 'e2', type: 'arc', layer: '0', center: [5, 0], radius: 2, startAngle: 0, endAngle: 90 };
    const turned = rotateEntity(arc, [0, 0], 180);
    closePoint(turned.center, [-5, 0]);
    expect(turned.startAngle).toBeCloseTo(180, 6);
    expect(turned.endAngle).toBeCloseTo(270, 6);

    const wrapped = rotateEntity({ ...arc, startAngle: 300, endAngle: 360 }, [0, 0], 90);
    expect(wrapped.startAngle).toBe(30);
    expect(wrapped.endAngle).toBe(90);
  });

  test('polyline primitives include the closing segment', () => {
    const square = { type: 'polyline', layer: '0', closed: true, vertices: [[0, 0], [1, 0], [1, 1], [0, 1]] };
    expect(entityPrimitives(square)).toHaveLength(4);
    expect(entityPrimitives({ ...square, closed: false })).toHaveLength(3);
    expect(distance([0, 0], [3, 4])).toBe(5);
  });
});
