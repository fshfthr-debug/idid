// 2D viewport transform: world (x right, y up) to screen (x right, y down).
// The viewport is a plain object, so every function is pure and easy to test.
//   { width, height, center: [worldX, worldY], scale: pixels per world unit }

export const MIN_SCALE = 1e-6;
export const MAX_SCALE = 1e6;

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

export function createViewport(options = {}) {
  const width = Number.isFinite(options.width) ? options.width : 800;
  const height = Number.isFinite(options.height) ? options.height : 600;
  const scale = Number.isFinite(options.scale) && options.scale > 0 ? options.scale : 1;
  const center = Array.isArray(options.center) && options.center.length === 2
    ? [options.center[0], options.center[1]]
    : [0, 0];
  return { width, height, center, scale, minScale: MIN_SCALE, maxScale: MAX_SCALE };
}

export function worldToScreen(viewport, point) {
  return [
    (point[0] - viewport.center[0]) * viewport.scale + viewport.width / 2,
    viewport.height / 2 - (point[1] - viewport.center[1]) * viewport.scale
  ];
}

export function screenToWorld(viewport, point) {
  return [
    viewport.center[0] + (point[0] - viewport.width / 2) / viewport.scale,
    viewport.center[1] - (point[1] - viewport.height / 2) / viewport.scale
  ];
}

/** Move the view by a screen-space drag in pixels (content follows the pointer). */
export function panByPixels(viewport, dx, dy) {
  return {
    ...viewport,
    center: [
      viewport.center[0] - dx / viewport.scale,
      viewport.center[1] + dy / viewport.scale
    ]
  };
}

/** Zoom by a factor while keeping the world point under the screen point fixed. */
export function zoomAt(viewport, screenPoint, factor) {
  if (!Number.isFinite(factor) || factor <= 0) return viewport;
  const minScale = viewport.minScale || MIN_SCALE;
  const maxScale = viewport.maxScale || MAX_SCALE;
  const nextScale = clamp(viewport.scale * factor, minScale, maxScale);
  if (nextScale === viewport.scale) return viewport;
  const anchor = screenToWorld(viewport, screenPoint);
  return {
    ...viewport,
    scale: nextScale,
    center: [
      anchor[0] - (screenPoint[0] - viewport.width / 2) / nextScale,
      anchor[1] + (screenPoint[1] - viewport.height / 2) / nextScale
    ]
  };
}

/** Fit world bounds into the view with a padding in pixels. */
export function fitBounds(viewport, bounds, padding = 40) {
  if (!bounds) return viewport;
  if (![bounds.minX, bounds.minY, bounds.maxX, bounds.maxY].every(Number.isFinite)) return viewport;
  const minScale = viewport.minScale || MIN_SCALE;
  const maxScale = viewport.maxScale || MAX_SCALE;
  const usableWidth = Math.max(1, viewport.width - padding * 2);
  const usableHeight = Math.max(1, viewport.height - padding * 2);
  const boundsWidth = bounds.maxX - bounds.minX;
  const boundsHeight = bounds.maxY - bounds.minY;
  let scale = viewport.scale;
  if (boundsWidth > 0 || boundsHeight > 0) {
    const scaleX = boundsWidth > 0 ? usableWidth / boundsWidth : Infinity;
    const scaleY = boundsHeight > 0 ? usableHeight / boundsHeight : Infinity;
    scale = clamp(Math.min(scaleX, scaleY), minScale, maxScale);
  }
  return {
    ...viewport,
    scale,
    center: [(bounds.minX + bounds.maxX) / 2, (bounds.minY + bounds.maxY) / 2]
  };
}

export function visibleWorldBounds(viewport) {
  const topLeft = screenToWorld(viewport, [0, 0]);
  const bottomRight = screenToWorld(viewport, [viewport.width, viewport.height]);
  return {
    minX: Math.min(topLeft[0], bottomRight[0]),
    minY: Math.min(topLeft[1], bottomRight[1]),
    maxX: Math.max(topLeft[0], bottomRight[0]),
    maxY: Math.max(topLeft[1], bottomRight[1])
  };
}

export function pixelsToWorld(viewport, pixels) {
  return pixels / viewport.scale;
}

export function worldToPixels(viewport, worldDistance) {
  return worldDistance * viewport.scale;
}

/** Pick a 1-2-5 grid step so grid lines are about targetPixels apart on screen. */
export function gridStepForScale(scale, targetPixels = 40) {
  if (!Number.isFinite(scale) || scale <= 0) return 1;
  const raw = targetPixels / scale;
  const power = 10 ** Math.floor(Math.log10(raw));
  const fraction = raw / power;
  let nice = 10;
  if (fraction <= 1) nice = 1;
  else if (fraction <= 2) nice = 2;
  else if (fraction <= 5) nice = 5;
  return nice * power;
}
