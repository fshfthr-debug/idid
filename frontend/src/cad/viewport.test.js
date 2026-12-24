import {
  createViewport,
  fitBounds,
  gridStepForScale,
  panByPixels,
  pixelsToWorld,
  screenToWorld,
  visibleWorldBounds,
  worldToPixels,
  worldToScreen,
  zoomAt
} from './viewport';

describe('CAD viewport transform', () => {
  test('converts between world and screen coordinates with y pointing up', () => {
    const viewport = createViewport({ width: 800, height: 600, scale: 2, center: [10, 5] });
    expect(worldToScreen(viewport, [10, 5])).toEqual([400, 300]);
    expect(worldToScreen(viewport, [11, 6])).toEqual([402, 298]);
    const back = screenToWorld(viewport, [402, 298]);
    expect(back[0]).toBeCloseTo(11, 9);
    expect(back[1]).toBeCloseTo(6, 9);
    expect(pixelsToWorld(viewport, 10)).toBe(5);
    expect(worldToPixels(viewport, 5)).toBe(10);
  });

  test('pans in screen pixels', () => {
    const viewport = createViewport({ width: 800, height: 600, scale: 2, center: [0, 0] });
    const panned = panByPixels(viewport, 20, 10);
    expect(panned.center[0]).toBeCloseTo(-10, 9);
    expect(panned.center[1]).toBeCloseTo(5, 9);
    // The world point under the original centre moves with the drag.
    const screen = worldToScreen(panned, [0, 0]);
    expect(screen[0]).toBeCloseTo(420, 9);
    expect(screen[1]).toBeCloseTo(310, 9);
  });

  test('zooms around the pointer so the world point under it stays fixed', () => {
    const viewport = createViewport({ width: 800, height: 600, scale: 1, center: [0, 0] });
    const pointer = [600, 200];
    const before = screenToWorld(viewport, pointer);
    const zoomed = zoomAt(viewport, pointer, 2);
    expect(zoomed.scale).toBe(2);
    const after = screenToWorld(zoomed, pointer);
    expect(after[0]).toBeCloseTo(before[0], 9);
    expect(after[1]).toBeCloseTo(before[1], 9);

    const limited = zoomAt(zoomed, pointer, 1e12);
    expect(limited.scale).toBe(zoomed.maxScale);
    expect(zoomAt(viewport, pointer, 0)).toBe(viewport);
  });

  test('fits bounds with padding', () => {
    const viewport = createViewport({ width: 800, height: 600 });
    const bounds = { minX: 0, minY: 0, maxX: 100, maxY: 50 };
    const fitted = fitBounds(viewport, bounds, 40);
    expect(fitted.center).toEqual([50, 25]);
    expect(fitted.scale).toBeCloseTo(720 / 100, 9);
    const centreScreen = worldToScreen(fitted, [50, 25]);
    expect(centreScreen[0]).toBeCloseTo(400, 9);
    expect(centreScreen[1]).toBeCloseTo(300, 9);

    const single = fitBounds(viewport, { minX: 5, minY: 5, maxX: 5, maxY: 5 }, 40);
    expect(single.center).toEqual([5, 5]);
    expect(single.scale).toBe(1);
    expect(fitBounds(viewport, null)).toBe(viewport);
  });

  test('computes visible bounds and a readable grid step', () => {
    const viewport = createViewport({ width: 800, height: 600, scale: 2, center: [0, 0] });
    const visible = visibleWorldBounds(viewport);
    expect(visible).toEqual({ minX: -200, minY: -150, maxX: 200, maxY: 150 });
    expect(gridStepForScale(1, 40)).toBe(50);
    expect(gridStepForScale(0.1, 40)).toBe(500);
    expect(gridStepForScale(10, 40)).toBe(5);
    expect(gridStepForScale(0, 40)).toBe(1);
  });
});
