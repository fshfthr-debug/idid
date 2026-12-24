import {
  buildScene3D,
  entityOutline3D,
  entityPoint3D,
  extrudeClosedPolygon,
  fitView3D,
  isClosedPolygon,
  pointsToSegments,
  polygonArea2D,
  sceneBounds3D,
  toPoint3D,
  triangulatePolygon
} from './geometry3d';
import { addEntities, addLayer, createDrawing } from './model';

const close = (actual, expected, digits = 6) => expect(actual).toBeCloseTo(expected, digits);

function sampleDrawing() {
  let drawing = createDrawing({ name: '3D sample', units: 'm' });
  drawing = addLayer(drawing, { name: 'Hidden', visible: false });
  drawing = addEntities(drawing, [
    { type: 'line', layer: '0', start: [0, 0], end: [10, 0] }, // e1
    { type: 'polyline', layer: '0', closed: true, vertices: [[0, 0], [4, 0], [4, 3], [0, 3]] }, // e2
    { type: 'circle', layer: '0', center: [10, 10], radius: 2 }, // e3
    { type: 'arc', layer: '0', center: [20, 0], radius: 5, startAngle: 0, endAngle: 90 }, // e4
    { type: 'point', layer: '0', position: [5, 5] }, // e5
    { type: 'text', layer: '0', position: [6, 6], text: 'Gate', height: 1 }, // e6
    { type: 'line', layer: 'Hidden', start: [100, 100], end: [110, 100] } // e7
  ]).drawing;
  return drawing;
}

describe('CAD 3D geometry', () => {
  test('maps CAD x/y to 3D x/-z without changing units', () => {
    expect(toPoint3D([2, 3])).toEqual([2, 0, -3]);
    expect(toPoint3D([2, 3], 5)).toEqual([2, 5, -3]);
    expect(pointsToSegments([[0, 0, 0], [1, 0, 0], [1, 1, 0]], false))
      .toEqual([0, 0, 0, 1, 0, 0, 1, 0, 0, 1, 1, 0]);
    expect(pointsToSegments([[0, 0, 0], [1, 0, 0], [1, 1, 0]], true))
      .toEqual([0, 0, 0, 1, 0, 0, 1, 0, 0, 1, 1, 0, 1, 1, 0, 0, 0, 0]);
  });

  test('turns lines, polylines, circles and arcs into 3D outlines', () => {
    const line = entityOutline3D({ id: 'a', type: 'line', layer: '0', start: [0, 0], end: [5, 2] });
    expect(line).toMatchObject({ entityId: 'a', closed: false });
    expect(line.points).toEqual([[0, 0, 0], [5, 0, -2]]);

    const square = entityOutline3D({ id: 'b', type: 'polyline', layer: '0', closed: true, vertices: [[0, 0], [1, 0], [1, 1]] });
    expect(square.closed).toBe(true);
    expect(square.points).toHaveLength(3);

    const circle = entityOutline3D({ id: 'c', type: 'circle', layer: '0', center: [1, 2], radius: 3 }, { circleSegments: 16 });
    expect(circle.closed).toBe(true);
    expect(circle.points).toHaveLength(16);
    circle.points.forEach(point => {
      close(Math.hypot(point[0] - 1, point[2] + 2), 3);
      expect(point[1]).toBe(0);
    });

    const arc = entityOutline3D({ id: 'd', type: 'arc', layer: '0', center: [0, 0], radius: 5, startAngle: 0, endAngle: 90 });
    expect(arc.closed).toBe(false);
    expect(arc.points[0][0]).toBeCloseTo(5, 9);
    expect(arc.points[arc.points.length - 1][2]).toBeCloseTo(-5, 9);
    const sweepCount = arc.points.length;
    expect(sweepCount).toBeGreaterThan(2);
    expect(entityOutline3D({ id: 'p', type: 'point', layer: '0', position: [0, 0] })).toBeNull();
    expect(entityPoint3D({ id: 'p', type: 'point', layer: '0', position: [1, 2] }))
      .toEqual({ entityId: 'p', layer: '0', type: 'point', position: [1, 0, -2] });
    expect(entityPoint3D({ id: 't', type: 'text', layer: '0', position: [1, 2], text: 'A', height: 1 }).type).toBe('text');
  });

  test('triangulates convex and concave polygons with ear clipping', () => {
    const square = [[0, 0], [4, 0], [4, 4], [0, 4]];
    const result = triangulatePolygon(square);
    expect(result.triangles).toHaveLength(2);
    expect(polygonArea2D(square)).toBe(16);

    // Counter-clockwise input is normalised to positive area.
    const clockwise = square.slice().reverse();
    expect(polygonArea2D(clockwise)).toBe(-16);
    const ordered = triangulatePolygon(clockwise);
    expect(polygonArea2D(ordered.vertices)).toBeGreaterThan(0);

    const lShape = [[0, 0], [4, 0], [4, 1], [1, 1], [1, 4], [0, 4]];
    const concave = triangulatePolygon(lShape);
    expect(concave.triangles).toHaveLength(4); // n - 2 triangles
    const areaSum = concave.triangles.reduce((sum, [ia, ib, ic]) => {
      const a = concave.vertices[ia];
      const b = concave.vertices[ib];
      const c = concave.vertices[ic];
      return sum + Math.abs(polygonArea2D([a, b, c]));
    }, 0);
    expect(areaSum).toBeCloseTo(7, 9); // 4x4 minus 3x3

    expect(triangulatePolygon([[0, 0], [1, 1]])).toBeNull();
    expect(triangulatePolygon([[0, 0], [1, 1], [2, 2]])).toBeNull(); // collinear
  });

  test('extrudes a closed polygon into walls and into a solid with caps', () => {
    const square = { id: 's', type: 'polyline', layer: '0', closed: true, vertices: [[0, 0], [4, 0], [4, 3], [0, 3]] };
    expect(isClosedPolygon(square)).toBe(true);
    expect(isClosedPolygon({ ...square, closed: false })).toBe(false);
    expect(isClosedPolygon({ ...square, vertices: [[0, 0], [1, 0]] })).toBe(false);

    const walls = extrudeClosedPolygon(square.vertices, { height: 2, mode: 'walls' });
    expect(walls.triangles).toBe(8); // 4 edges x 2 triangles
    expect(walls.positions).toHaveLength(8 * 9);
    expect(walls.normals).toHaveLength(8 * 9);
    expect(walls.capped).toBe(false);
    let maxY = 0;
    for (let i = 1; i < walls.positions.length; i += 3) maxY = Math.max(maxY, walls.positions[i]);
    close(maxY, 2);
    walls.normals.forEach(value => expect(Number.isFinite(value)).toBe(true));

    const solid = extrudeClosedPolygon(square.vertices, { height: 2, mode: 'solid' });
    expect(solid.triangles).toBe(12); // 8 wall + 2 per cap
    expect(solid.capped).toBe(true);
    expect(solid.positions).toHaveLength(12 * 9);
    expect(solid.outline).toHaveLength(4);
    solid.outline.forEach(point => close(point[1], 2));

    // The outline closes the loop: first and last points of the CAD square map to 3D.
    expect(solid.outline[0]).toEqual([0, 2, 0]);
    expect(solid.outline[1]).toEqual([4, 2, 0]);
    expect(solid.outline[2]).toEqual([4, 2, -3]);

    expect(extrudeClosedPolygon(square.vertices, { height: 0, mode: 'solid' })).toBeNull();
    expect(extrudeClosedPolygon(square.vertices, { height: 2, mode: 'off' })).toBeNull();
    expect(extrudeClosedPolygon([[0, 0], [1, 0]], { height: 2, mode: 'walls' })).toBeNull();
  });

  test('respects layer visibility modes and extrusion options', () => {
    const drawing = sampleDrawing();

    const visible = buildScene3D(drawing);
    expect(visible.visibleEntityIds).toEqual(['e1', 'e2', 'e3', 'e4', 'e5', 'e6']);
    expect(visible.lines.map(line => line.entityId)).toEqual(['e1', 'e2', 'e3', 'e4']);
    expect(visible.points.map(point => point.entityId)).toEqual(['e5', 'e6']);
    expect(visible.extrusions).toHaveLength(0);
    expect(visible.stats).toMatchObject({ entities: 6, lines: 4, points: 2, extrusions: 0, triangles: 0 });

    const all = buildScene3D(drawing, { layerMode: 'all' });
    expect(all.visibleEntityIds).toContain('e7');
    expect(all.stats.entities).toBe(7);

    const activeOnly = buildScene3D(drawing, { layerMode: 'active', activeLayer: 'Hidden' });
    expect(activeOnly.visibleEntityIds).toEqual(['e7']);

    const solid = buildScene3D(drawing, { extrusionMode: 'solid', wallHeight: 3.5 });
    expect(solid.extrusions).toHaveLength(1);
    expect(solid.extrusions[0]).toMatchObject({ entityId: 'e2', layer: '0', capped: true, triangles: 12 });
    expect(solid.stats.triangles).toBe(12);

    const walls = buildScene3D(drawing, { extrusionMode: 'walls', wallHeight: 2 });
    expect(walls.extrusions[0]).toMatchObject({ capped: false, triangles: 8 });

    // Without a positive height nothing is extruded.
    const noHeight = buildScene3D(drawing, { extrusionMode: 'solid', wallHeight: 0 });
    expect(noHeight.extrusions).toHaveLength(0);

    // Hidden entities are never extruded in the visible layer mode.
    const hiddenOnly = buildScene3D(drawing, { layerMode: 'active', activeLayer: 'Hidden', extrusionMode: 'walls', wallHeight: 2 });
    expect(hiddenOnly.extrusions).toHaveLength(0);
  });

  test('computes 3D scene bounds and fit views for both camera types', () => {
    const drawing = sampleDrawing();
    const scene = buildScene3D(drawing);
    const bounds = sceneBounds3D(scene);
    expect(bounds.min[0]).toBeCloseTo(0, 9);
    expect(bounds.max[0]).toBeGreaterThanOrEqual(25); // arc reaches x = 25
    expect(bounds.max[2]).toBeLessThanOrEqual(0); // CAD +y maps to -Z
    expect(bounds.center).toHaveLength(3);
    expect(bounds.radius).toBeGreaterThan(0);

    const perspective = fitView3D(bounds, { cameraType: 'perspective', aspect: 4 / 3, fovDegrees: 50 });
    expect(perspective.target).toEqual(bounds.center);
    expect(perspective.position[1]).toBeGreaterThan(bounds.center[1]);
    close(Math.hypot(
      perspective.position[0] - bounds.center[0],
      perspective.position[1] - bounds.center[1],
      perspective.position[2] - bounds.center[2]
    ), perspective.distance);

    const orthographic = fitView3D(bounds, { cameraType: 'orthographic', aspect: 2 });
    expect(orthographic.halfWidth).toBeCloseTo(orthographic.halfHeight * 2, 9);
    expect(orthographic.halfHeight).toBeGreaterThan(0);
    expect(fitView3D(null)).toBeNull();

    const empty = buildScene3D(createDrawing({ name: 'Empty' }));
    expect(sceneBounds3D(empty)).toBeNull();
  });
});
