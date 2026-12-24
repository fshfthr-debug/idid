// 2D CAD canvas view. It owns the pointer and wheel interaction for one drawing:
//   - left click: run the active tool at the snapped point
//   - left drag with the Select tool: window (left to right) or crossing selection
//   - middle drag or Space + drag: pan
//   - wheel: zoom around the pointer
//   - double click: finish a polyline or a text label
//   - right click: cancel the pending tool step
// All editing goes through the pure model in ./tools.js and ./model.js via callbacks.

import React, { useEffect, useRef, useState } from 'react';
import { drawScene } from './renderer';
import {
  fitBounds,
  gridStepForScale,
  panByPixels,
  pixelsToWorld,
  screenToWorld,
  zoomAt
} from './viewport';
import { findSnap } from './snap';
import { pickEntity, rectFromPoints, selectByDrag } from './selection';
import { toolPreview } from './tools';
import { drawingBounds } from './geometry';

const SNAP_PIXELS = 10;
const DRAG_PIXELS = 4;

const formatCoord = (value) => {
  if (!Number.isFinite(value)) return '—';
  const rounded = Number(value.toFixed(3));
  return Object.is(rounded, -0) ? '0' : String(rounded);
};

export default function CadCanvas({
  drawing,
  viewport,
  onViewportChange,
  session,
  selection,
  disabled = false,
  snapModes,
  gridSnap,
  fitRequest,
  onCanvasClick,
  onBoxSelect,
  onFinish,
  onCancel
}) {
  const wrapperRef = useRef(null);
  const canvasRef = useRef(null);
  const viewportRef = useRef(viewport);
  viewportRef.current = viewport;

  const [size, setSize] = useState({ width: 0, height: 0 });
  const [cursor, setCursor] = useState(null);
  const [hoverId, setHoverId] = useState(null);
  const [drag, setDrag] = useState(null);
  const [panning, setPanning] = useState(false);
  const [spacePan, setSpacePan] = useState(false);

  const pressRef = useRef(null);
  const panRef = useRef(null);
  const pendingFitRef = useRef(true);
  const lastFitRef = useRef(fitRequest);

  if (lastFitRef.current !== fitRequest) {
    lastFitRef.current = fitRequest;
    pendingFitRef.current = true;
  }

  // Measure the stage and keep the canvas the same size as its container.
  useEffect(() => {
    const element = wrapperRef.current;
    if (!element) return undefined;
    const applySize = () => {
      const rect = element.getBoundingClientRect();
      const width = Math.max(1, Math.round(rect.width));
      const height = Math.max(1, Math.round(rect.height));
      setSize(previous => (previous.width === width && previous.height === height ? previous : { width, height }));
    };
    applySize();
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', applySize);
      return () => window.removeEventListener('resize', applySize);
    }
    const observer = new ResizeObserver(applySize);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  // Keep the viewport in step with the canvas size, and fit once when asked.
  useEffect(() => {
    if (size.width < 1 || size.height < 1) return;
    const current = viewportRef.current;
    const sized = { ...current, width: size.width, height: size.height };
    if (pendingFitRef.current) {
      pendingFitRef.current = false;
      onViewportChange(fitBounds(sized, drawingBounds(drawing), 48));
    } else if (current.width !== size.width || current.height !== size.height) {
      onViewportChange(sized);
    }
  }, [size, fitRequest, drawing, onViewportChange]);

  // Space held down switches the left button into a pan drag.
  useEffect(() => {
    const isTyping = target => {
      const tag = String(target?.tagName || '').toLowerCase();
      return tag === 'input' || tag === 'textarea' || tag === 'select' || target?.isContentEditable;
    };
    const onDown = event => {
      if (event.code === 'Space' && !isTyping(event.target)) {
        event.preventDefault();
        setSpacePan(true);
      }
    };
    const onUp = event => {
      if (event.code === 'Space') setSpacePan(false);
    };
    const onBlur = () => setSpacePan(false);
    window.addEventListener('keydown', onDown);
    window.addEventListener('keyup', onUp);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onDown);
      window.removeEventListener('keyup', onUp);
      window.removeEventListener('blur', onBlur);
    };
  }, []);

  // Wheel zoom needs a non-passive listener so the page does not scroll.
  useEffect(() => {
    const element = wrapperRef.current;
    if (!element) return undefined;
    const onWheel = event => {
      event.preventDefault();
      const rect = element.getBoundingClientRect();
      const point = [event.clientX - rect.left, event.clientY - rect.top];
      const factor = event.deltaY < 0 ? 1.12 : 1 / 1.12;
      onViewportChange(current => zoomAt(current, point, factor));
    };
    element.addEventListener('wheel', onWheel, { passive: false });
    return () => element.removeEventListener('wheel', onWheel);
  }, [onViewportChange]);

  // Draw the scene after every change.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || size.width < 1 || size.height < 1) return;
    const ratio = window.devicePixelRatio || 1;
    const pixelWidth = Math.round(size.width * ratio);
    const pixelHeight = Math.round(size.height * ratio);
    if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
      canvas.width = pixelWidth;
      canvas.height = pixelHeight;
    }
    const context = canvas.getContext('2d');
    if (!context) return;
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    const preview = toolPreview(session, drawing, cursor ? cursor.point : null);
    drawScene(context, {
      drawing,
      viewport,
      selection,
      hoverId,
      preview,
      snap: cursor ? cursor.snap : null,
      selectionRect: drag ? { rect: drag.rect, mode: drag.mode } : null
    });
  }, [drawing, viewport, selection, session, cursor, drag, hoverId, size]);

  const excludedForSnap = () => {
    if (session.tool === 'move' || session.tool === 'copy' || session.tool === 'rotate') return session.selection;
    if (session.tool === 'offset' && session.stage === 'side' && session.entityId) return [session.entityId];
    return [];
  };

  const pointerInfo = event => {
    const canvas = canvasRef.current;
    const rect = canvas.getBoundingClientRect();
    const screen = [event.clientX - rect.left, event.clientY - rect.top];
    const raw = screenToWorld(viewport, screen);
    const tolerance = pixelsToWorld(viewport, SNAP_PIXELS);
    const gridSize = gridStepForScale(viewport.scale, 40);
    const snap = findSnap(drawing, raw, {
      tolerance,
      gridSize: gridSnap ? gridSize : null,
      modes: snapModes,
      excludeIds: excludedForSnap()
    });
    return {
      screen,
      raw,
      tolerance,
      point: snap ? snap.point : raw,
      snap
    };
  };

  const startPan = event => {
    panRef.current = { pointerId: event.pointerId, clientX: event.clientX, clientY: event.clientY };
    try { event.currentTarget.setPointerCapture(event.pointerId); } catch (error) { /* not fatal */ }
    setPanning(true);
  };

  const handlePointerDown = event => {
    if (disabled) return;
    if (event.button === 1 || (event.button === 0 && spacePan)) {
      event.preventDefault();
      startPan(event);
      return;
    }
    if (event.button !== 0) return;
    const info = pointerInfo(event);
    const picked = pickEntity(drawing, info.raw, info.tolerance);
    pressRef.current = {
      pointerId: event.pointerId,
      clientX: event.clientX,
      clientY: event.clientY,
      raw: info.raw,
      startWorld: info.raw,
      point: info.point,
      entityId: picked ? picked.id : null,
      shiftKey: event.shiftKey,
      dragging: false
    };
    try { event.currentTarget.setPointerCapture(event.pointerId); } catch (error) { /* not fatal */ }
    setCursor({ raw: info.raw, point: info.point, snap: info.snap });
  };

  const handlePointerMove = event => {
    if (panRef.current) {
      const dx = event.clientX - panRef.current.clientX;
      const dy = event.clientY - panRef.current.clientY;
      panRef.current.clientX = event.clientX;
      panRef.current.clientY = event.clientY;
      onViewportChange(current => panByPixels(current, dx, dy));
      return;
    }
    const info = pointerInfo(event);
    setCursor({ raw: info.raw, point: info.point, snap: info.snap });

    if (session.tool === 'select') {
      const press = pressRef.current;
      if (press && press.pointerId === event.pointerId) {
        const moved = Math.hypot(event.clientX - press.clientX, event.clientY - press.clientY);
        if (press.dragging || moved > DRAG_PIXELS) {
          press.dragging = true;
          const rect = rectFromPoints(press.startWorld || press.raw, info.raw);
          setDrag({ rect, mode: info.raw[0] >= (press.startWorld || press.raw)[0] ? 'window' : 'crossing' });
          setHoverId(null);
        }
      } else {
        const picked = pickEntity(drawing, info.raw, info.tolerance);
        const nextHover = picked ? picked.id : null;
        setHoverId(previous => (previous === nextHover ? previous : nextHover));
      }
    } else if (hoverId !== null) {
      setHoverId(null);
    }
  };

  const handlePointerUp = event => {
    if (disabled) {
      pressRef.current = null;
      return;
    }
    if (panRef.current) {
      panRef.current = null;
      setPanning(false);
      return;
    }
    if (event.button !== 0) return;
    const press = pressRef.current;
    pressRef.current = null;
    if (!press) return;
    try { event.currentTarget.releasePointerCapture(press.pointerId); } catch (error) { /* not fatal */ }

    if (session.tool === 'select') {
      if (press.dragging) {
        const info = pointerInfo(event);
        const ids = selectByDrag(drawing, press.startWorld || press.raw, info.raw);
        onBoxSelect({ ids, additive: press.shiftKey });
        setDrag(null);
      } else {
        onCanvasClick({ point: press.raw, entityId: press.entityId, shiftKey: press.shiftKey });
      }
      return;
    }

    const info = pointerInfo(event);
    const usesRawPoint = session.tool === 'trim' || session.tool === 'erase';
    const picked = pickEntity(drawing, info.raw, info.tolerance);
    onCanvasClick({
      point: usesRawPoint ? info.raw : info.point,
      entityId: picked ? picked.id : null,
      shiftKey: event.shiftKey
    });
  };

  const handlePointerLeave = () => {
    if (pressRef.current || panRef.current) return;
    setCursor(null);
    setHoverId(null);
  };

  const cursorStyle = panning ? 'grabbing' : (spacePan ? 'grab' : (session.tool === 'select' ? 'default' : 'crosshair'));

  return (
    <div
      ref={wrapperRef}
      className="cad-canvas-wrap"
      data-tool={session.tool}
      style={{ cursor: cursorStyle }}
    >
      <canvas
        ref={canvasRef}
        className="cad-canvas"
        aria-label={`CAD drawing canvas: ${drawing.name}`}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerLeave={handlePointerLeave}
        onDoubleClick={() => {
          if (!disabled && (session.tool === 'polyline' || session.tool === 'text')) onFinish();
        }}
        onContextMenu={event => {
          event.preventDefault();
          if (!disabled) onCancel();
        }}
      />
      <div className="cad-hud" role="status" aria-live="off">
        {cursor ? (
          <>
            <span>X {formatCoord(cursor.point[0])}</span>
            <span>Y {formatCoord(cursor.point[1])}</span>
            {cursor.snap && <span className="cad-hud-snap">{cursor.snap.label}</span>}
          </>
        ) : (
          <span className="cad-hud-idle">Wheel: zoom · Middle-drag or Space-drag: pan</span>
        )}
      </div>
    </div>
  );
}
