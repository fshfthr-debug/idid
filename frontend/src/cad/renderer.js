// 2D canvas renderer for CAD drawings.
//
// drawScene(ctx, state) draws grid, entities, selection, preview and snap marker.
// The context is a normal 2D canvas context in CSS pixels; the canvas component sets
// the device-pixel-ratio transform before calling. World units are converted with
// the viewport (y up on screen: x right, y down).

import { entityBounds, boundsOverlap } from './geometry';
import { gridStepForScale, visibleWorldBounds, worldToScreen } from './viewport';

export const CAD_THEME = {
  background: '#06141a',
  grid: 'rgba(64, 160, 170, 0.12)',
  gridMajor: 'rgba(64, 160, 170, 0.26)',
  axisX: 'rgba(255, 124, 124, 0.5)',
  axisY: 'rgba(124, 230, 170, 0.5)',
  selection: '#ffd166',
  hover: '#7ff5e3',
  preview: '#7ff5e3',
  snap: '#ffd166',
  rectWindow: 'rgba(0, 212, 184, 0.16)',
  rectCrossing: 'rgba(77, 163, 255, 0.16)',
  rectStroke: '#00d4b8'
};

export const DEFAULT_ENTITY_STYLE = {
  color: '#e2e8f0',
  lineWidth: 1.2,
  alpha: 1,
  dash: null
};

export function dashForLineType(lineType) {
  switch (lineType) {
    case 'dashed':
      return [8, 5];
    case 'dotted':
      return [1.5, 4];
    default:
      return null;
  }
}

function layerStyle(layer) {
  return {
    color: layer && layer.color ? layer.color : DEFAULT_ENTITY_STYLE.color,
    lineType: layer && layer.lineType ? layer.lineType : 'continuous',
    locked: Boolean(layer && layer.locked)
  };
}

/** Draw the grid and the world axes for the visible area. */
export function drawGrid(ctx, viewport, theme = CAD_THEME) {
  const bounds = visibleWorldBounds(viewport);
  const step = gridStepForScale(viewport.scale, 40);
  const firstX = Math.floor(bounds.minX / step);
  const lastX = Math.ceil(bounds.maxX / step);
  const firstY = Math.floor(bounds.minY / step);
  const lastY = Math.ceil(bounds.maxY / step);

  ctx.save();
  ctx.lineWidth = 1;
  ctx.setLineDash([]);

  // Minor lines first, then major lines (every 5 steps), so major lines stay visible.
  [false, true].forEach(major => {
    ctx.strokeStyle = major ? theme.gridMajor : theme.grid;
    ctx.beginPath();
    for (let i = firstX; i <= lastX; i += 1) {
      if ((i % 5 === 0) !== major) continue;
      const screenX = (i * step - viewport.center[0]) * viewport.scale + viewport.width / 2;
      ctx.moveTo(screenX, 0);
      ctx.lineTo(screenX, viewport.height);
    }
    for (let j = firstY; j <= lastY; j += 1) {
      if ((j % 5 === 0) !== major) continue;
      const screenY = viewport.height / 2 - (j * step - viewport.center[1]) * viewport.scale;
      ctx.moveTo(0, screenY);
      ctx.lineTo(viewport.width, screenY);
    }
    ctx.stroke();
  });

  if (bounds.minX <= 0 && bounds.maxX >= 0) {
    const x = worldToScreen(viewport, [0, 0])[0];
    ctx.strokeStyle = theme.axisY;
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, viewport.height);
    ctx.stroke();
  }
  if (bounds.minY <= 0 && bounds.maxY >= 0) {
    const y = worldToScreen(viewport, [0, 0])[1];
    ctx.strokeStyle = theme.axisX;
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(viewport.width, y);
    ctx.stroke();
  }
  ctx.restore();
}

/** Draw one entity with the given screen style. */
export function drawEntity(ctx, viewport, entity, style = {}) {
  const color = style.color || DEFAULT_ENTITY_STYLE.color;
  const lineWidth = style.lineWidth === undefined ? DEFAULT_ENTITY_STYLE.lineWidth : style.lineWidth;
  const alpha = style.alpha === undefined ? DEFAULT_ENTITY_STYLE.alpha : style.alpha;
  const dash = style.dash || null;

  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = lineWidth;
  ctx.setLineDash(dash || []);

  switch (entity.type) {
    case 'line': {
      const start = worldToScreen(viewport, entity.start);
      const end = worldToScreen(viewport, entity.end);
      ctx.beginPath();
      ctx.moveTo(start[0], start[1]);
      ctx.lineTo(end[0], end[1]);
      ctx.stroke();
      break;
    }

    case 'polyline': {
      const vertices = entity.vertices || [];
      if (!vertices.length) break;
      ctx.beginPath();
      const first = worldToScreen(viewport, vertices[0]);
      ctx.moveTo(first[0], first[1]);
      for (let i = 1; i < vertices.length; i += 1) {
        const point = worldToScreen(viewport, vertices[i]);
        ctx.lineTo(point[0], point[1]);
      }
      if (entity.closed) ctx.closePath();
      ctx.stroke();
      break;
    }

    case 'circle': {
      const center = worldToScreen(viewport, entity.center);
      const radius = entity.radius * viewport.scale;
      if (!(radius > 0)) break;
      ctx.beginPath();
      ctx.arc(center[0], center[1], radius, 0, Math.PI * 2);
      ctx.stroke();
      break;
    }

    case 'arc': {
      const center = worldToScreen(viewport, entity.center);
      const radius = entity.radius * viewport.scale;
      if (!(radius > 0)) break;
      const start = -entity.startAngle * Math.PI / 180;
      const end = -entity.endAngle * Math.PI / 180;
      ctx.beginPath();
      // World angles grow counter-clockwise; screen y points down, so the arc goes
      // anticlockwise on screen from -startAngle to -endAngle.
      ctx.arc(center[0], center[1], radius, start, end, true);
      ctx.stroke();
      break;
    }

    case 'point': {
      const point = worldToScreen(viewport, entity.position);
      const size = 4;
      ctx.beginPath();
      ctx.moveTo(point[0] - size, point[1]);
      ctx.lineTo(point[0] + size, point[1]);
      ctx.moveTo(point[0], point[1] - size);
      ctx.lineTo(point[0], point[1] + size);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(point[0], point[1], 2.5, 0, Math.PI * 2);
      ctx.stroke();
      break;
    }

    case 'text': {
      const point = worldToScreen(viewport, entity.position);
      const fontPixels = entity.height * viewport.scale;
      if (!(fontPixels >= 1)) break;
      ctx.font = `${fontPixels}px "Noto Sans", sans-serif`;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'alphabetic';
      ctx.fillText(entity.text, point[0], point[1]);
      break;
    }

    default:
      break;
  }
  ctx.restore();
}

/** Drag rectangle for selection. Left-to-right drag is a window, right-to-left crossing. */
export function drawSelectionRect(ctx, viewport, rect, mode = 'window', theme = CAD_THEME) {
  const topLeft = worldToScreen(viewport, [rect.minX, rect.maxY]);
  const bottomRight = worldToScreen(viewport, [rect.maxX, rect.minY]);
  const x = Math.min(topLeft[0], bottomRight[0]);
  const y = Math.min(topLeft[1], bottomRight[1]);
  const width = Math.abs(bottomRight[0] - topLeft[0]);
  const height = Math.abs(bottomRight[1] - topLeft[1]);
  ctx.save();
  ctx.fillStyle = mode === 'crossing' ? theme.rectCrossing : theme.rectWindow;
  ctx.fillRect(x, y, width, height);
  ctx.strokeStyle = theme.rectStroke;
  ctx.lineWidth = 1;
  ctx.setLineDash(mode === 'crossing' ? [6, 4] : [4, 3]);
  ctx.strokeRect(x, y, width, height);
  ctx.restore();
}

/** Marker for the active snap point. Each snap type has its own shape. */
export function drawSnapMarker(ctx, viewport, snap, theme = CAD_THEME) {
  if (!snap || !snap.point) return;
  const point = worldToScreen(viewport, snap.point);
  const x = point[0];
  const y = point[1];
  ctx.save();
  ctx.strokeStyle = theme.snap;
  ctx.lineWidth = 1.5;
  ctx.setLineDash([]);
  ctx.beginPath();
  switch (snap.type) {
    case 'endpoint':
      ctx.rect(x - 5, y - 5, 10, 10);
      break;
    case 'midpoint':
      ctx.moveTo(x, y - 6);
      ctx.lineTo(x + 6, y + 5);
      ctx.lineTo(x - 6, y + 5);
      ctx.closePath();
      break;
    case 'center':
      ctx.arc(x, y, 5, 0, Math.PI * 2);
      break;
    case 'intersection':
      ctx.moveTo(x - 5, y - 5);
      ctx.lineTo(x + 5, y + 5);
      ctx.moveTo(x + 5, y - 5);
      ctx.lineTo(x - 5, y + 5);
      break;
    case 'nearest':
      ctx.moveTo(x, y - 6);
      ctx.lineTo(x + 6, y);
      ctx.lineTo(x, y + 6);
      ctx.lineTo(x - 6, y);
      ctx.closePath();
      break;
    case 'grid':
    default:
      ctx.moveTo(x - 3, y);
      ctx.lineTo(x + 3, y);
      ctx.moveTo(x, y - 3);
      ctx.lineTo(x, y + 3);
      break;
  }
  ctx.stroke();
  ctx.restore();
}

/**
 * Draw a full frame.
 * state: {
 *   drawing, viewport, theme?, showGrid?,
 *   selection?: array of entity ids, hoverId?: string,
 *   preview?: array of preview entities, snap?: snap result,
 *   selectionRect?: { rect, mode }
 * }
 */
export function drawScene(ctx, state) {
  const {
    drawing,
    viewport,
    theme = CAD_THEME,
    showGrid = true,
    selection = [],
    hoverId = null,
    preview = [],
    snap = null,
    selectionRect = null
  } = state;

  const layers = new Map();
  (drawing.layers || []).forEach(layer => layers.set(String(layer.name).toLowerCase(), layer));
  const selected = new Set(selection);

  ctx.save();
  ctx.fillStyle = theme.background;
  ctx.fillRect(0, 0, viewport.width, viewport.height);

  if (showGrid) drawGrid(ctx, viewport, theme);

  const view = visibleWorldBounds(viewport);
  const margin = 24 / viewport.scale;
  const viewBox = {
    minX: view.minX - margin,
    minY: view.minY - margin,
    maxX: view.maxX + margin,
    maxY: view.maxY + margin
  };

  (drawing.entities || []).forEach(entity => {
    const layer = layers.get(String(entity.layer).toLowerCase());
    if (layer && layer.visible === false) return;
    const bounds = entityBounds(entity);
    if (bounds && !boundsOverlap(bounds, viewBox)) return;

    const style = layerStyle(layer);
    const isSelected = selected.has(entity.id);
    const isHover = hoverId === entity.id;
    let color = style.color;
    let lineWidth = 1.2;
    let alpha = style.locked ? 0.55 : 1;
    let dash = dashForLineType(style.lineType);

    if (isHover) {
      color = theme.hover;
      lineWidth = 2.2;
      alpha = 1;
    }
    if (isSelected) {
      color = theme.selection;
      lineWidth = 2.4;
      alpha = 1;
    }
    drawEntity(ctx, viewport, entity, { color, lineWidth, alpha, dash });
  });

  (preview || []).forEach(entity => {
    drawEntity(ctx, viewport, entity, {
      color: theme.preview,
      lineWidth: 1.5,
      alpha: 0.95,
      dash: [6, 4]
    });
  });

  if (selectionRect) {
    const { rect, mode } = selectionRect;
    if (rect) drawSelectionRect(ctx, viewport, rect, mode, theme);
  }

  if (snap) drawSnapMarker(ctx, viewport, snap, theme);

  ctx.restore();
}
