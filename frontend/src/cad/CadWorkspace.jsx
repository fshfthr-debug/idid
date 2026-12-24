// CAD workspace (Phase 3): full-screen 2D CAD stage for one project.
//
// The workspace connects the pure CAD model (model, geometry, tools, history) to the
// backend drawing API (/api/cad/drawings). It holds one open drawing, the undo/redo
// history, the selection, the active layer and the active tool. Every edit is a pure
// model change committed to the history; Save sends the native document to the server.

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import axios from 'axios';
import Icon from '../ui/Icon';
import CadCanvas from './CadCanvas';
import Cad3DView from './Cad3DView';
import CadToolRail from './CadToolRail';
import CadLayersPanel from './CadLayersPanel';
import CadPropertiesPanel from './CadPropertiesPanel';
import CadDrawingsPanel from './CadDrawingsPanel';
import {
  DRAWING_UNITS,
  UNIT_LABELS,
  addLayer,
  createDrawing,
  deleteLayer,
  getEntity,
  isEntityEditable,
  isLayerVisible,
  layerByName,
  normalizeDrawing,
  normalizeLayerName,
  updateDrawingInfo,
  updateEntity,
  updateLayer
} from './model';
import {
  canRedo,
  canUndo,
  commit,
  createHistory,
  redo,
  redoLabel,
  resetHistory,
  undo,
  undoLabel
} from './history';
import {
  TOOL_DEFINITIONS,
  applyToolResult,
  createToolSession,
  setToolDistance,
  setToolLayer,
  setToolSelection,
  toolBackspace,
  toolCancel,
  toolClick,
  toolFinish,
  toolPrompt,
  toolText
} from './tools';
import { createViewport } from './viewport';
import './cad.css';

const API_URL = process.env.REACT_APP_API_URL || '';

const TOOL_BY_COMMAND = {
  LINE: 'line',
  PLINE: 'polyline',
  POLYLINE: 'polyline',
  RECTANGLE: 'rectangle',
  RECT: 'rectangle',
  CIRCLE: 'circle',
  ARC: 'arc',
  POINT: 'point',
  TEXT: 'text',
  SELECT: 'select',
  MOVE: 'move',
  COPY: 'copy',
  ROTATE: 'rotate',
  OFFSET: 'offset',
  TRIM: 'trim',
  ERASE: 'erase',
  DELETE: 'erase'
};

const HELP_TEXT = 'Commands: LINE, POLYLINE, RECTANGLE, CIRCLE, ARC, POINT, TEXT, SELECT, MOVE, COPY, ROTATE, OFFSET <distance>, TRIM, ERASE, UNDO, REDO, SAVE, FIT, GRID, SNAP.';

function errorText(error, fallback) {
  return error?.response?.data?.error || error?.message || fallback;
}

function parseDistance(value) {
  const number = Number(String(value === undefined || value === null ? '' : value).trim());
  return Number.isFinite(number) && number > 0 ? number : null;
}

function toolLabel(toolId) {
  const found = TOOL_DEFINITIONS.find(entry => entry.id === toolId);
  return found ? found.label : toolId;
}

function saveBlob(filename, blob) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function documentFromResponse(data) {
  return normalizeDrawing({
    name: data.name,
    units: data.units,
    crs: data.crs,
    layers: data.layers,
    entities: data.entities
  });
}

export default function CadWorkspace({ token, activeProject }) {
  const projectId = activeProject?.id ? String(activeProject.id) : '';
  const authHeaders = useMemo(() => ({ Authorization: `Bearer ${token}` }), [token]);

  const [drawings, setDrawings] = useState([]);
  const [history, setHistory] = useState(() => createHistory(null));
  const [drawingId, setDrawingId] = useState(null);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [selection, setSelection] = useState([]);
  const [activeLayer, setActiveLayer] = useState('0');
  const [session, setSession] = useState(() => createToolSession('select'));
  const [offsetDistance, setOffsetDistance] = useState('');
  const [viewport, setViewport] = useState(() => createViewport({ width: 800, height: 600 }));
  const [fitRequest, setFitRequest] = useState(0);
  const [objectSnap, setObjectSnap] = useState(true);
  const [gridSnap, setGridSnap] = useState(false);
  const [notice, setNotice] = useState(null);
  const [nameDraft, setNameDraft] = useState('');
  const [crsDraft, setCrsDraft] = useState('');
  const [commandText, setCommandText] = useState('');
  const [viewMode, setViewMode] = useState('2d');
  const [view3d, setView3d] = useState({
    cameraType: 'perspective',
    displayMode: 'solid',
    layerMode: 'visible',
    extrusionMode: 'off',
    wallHeight: '3'
  });

  const fileInputRef = useRef(null);
  const commandInputRef = useRef(null);

  const historyRef = useRef(history);
  const sessionRef = useRef(session);
  historyRef.current = history;
  sessionRef.current = session;

  const busyRef = useRef(false);
  const savedPresentRef = useRef(null);

  const stateRef = useRef({});
  stateRef.current = {
    history, session, selection, activeLayer, offsetDistance, dirty, drawingId, projectId, busy,
    objectSnap, gridSnap
  };
  const authHeadersRef = useRef(authHeaders);
  authHeadersRef.current = authHeaders;

  const drawing = history.present;
  const textStage = session.tool === 'text' && session.stage === 'text';

  const notify = useCallback((text, kind = 'info') => {
    setNotice({ text, kind });
  }, []);

  const snapModes = useMemo(() => ({
    endpoint: objectSnap,
    intersection: objectSnap,
    midpoint: objectSnap,
    center: objectSnap,
    nearest: objectSnap,
    grid: gridSnap
  }), [objectSnap, gridSnap]);

  const handleView3dChange = useCallback((patch) => {
    setView3d(previous => ({ ...previous, ...patch }));
  }, []);

  // Click selection in the 3D view uses the same selection state as the 2D canvas.
  const handle3DSelect = useCallback(({ entityId = null, additive = false } = {}) => {
    if (!entityId) {
      if (!additive) setSelection([]);
      return;
    }
    setSelection(previous => {
      if (!additive) return [entityId];
      return previous.includes(entityId)
        ? previous.filter(id => id !== entityId)
        : [...previous, entityId];
    });
  }, []);

  // ------------------------------------------------------------------ drawing list

  const refreshDrawings = useCallback(async () => {
    if (!projectId) {
      setDrawings([]);
      return;
    }
    try {
      const response = await axios.get(`${API_URL}/api/cad/drawings/${projectId}`, { headers: authHeaders });
      if (stateRef.current.projectId !== projectId) return; // project changed while loading
      setDrawings(Array.isArray(response.data?.drawings) ? response.data.drawings : []);
    } catch (error) {
      if (stateRef.current.projectId !== projectId) return;
      setDrawings([]);
      notify(errorText(error, 'Could not load the drawings for this project.'), 'error');
    }
  }, [projectId, authHeaders, notify]);

  const refreshDrawingsRef = useRef(refreshDrawings);
  refreshDrawingsRef.current = refreshDrawings;

  // Reset the open drawing when the project changes (the project comes from the top bar).
  useEffect(() => {
    savedPresentRef.current = null;
    setHistory(previous => resetHistory(previous, null));
    setDrawingId(null);
    setDirty(false);
    setSelection([]);
    setActiveLayer('0');
    setOffsetDistance('');
    setSession(createToolSession('select'));
    setNotice(null);
    setCommandText('');
    setViewMode('2d');
  }, [projectId]);

  // Ask the browser to confirm before a reload or tab close loses unsaved edits.
  useEffect(() => {
    if (!dirty) return undefined;
    const onBeforeUnload = event => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [dirty]);

  useEffect(() => {
    refreshDrawings();
  }, [refreshDrawings]);

  // Keep the name and CRS inputs in step with the open drawing.
  useEffect(() => {
    setNameDraft(drawing ? drawing.name : '');
    setCrsDraft(drawing && drawing.crs ? drawing.crs : '');
  }, [drawing, drawingId]);

  // Drop selected entities that were deleted or hidden.
  useEffect(() => {
    if (!drawing) {
      if (selection.length) setSelection([]);
      return;
    }
    const valid = selection.filter(id => {
      const entity = getEntity(drawing, id);
      return entity && isLayerVisible(drawing, entity.layer);
    });
    if (valid.length !== selection.length) setSelection(valid);
  }, [drawing, selection]);

  // Fall back to layer 0 when the active layer was renamed or deleted.
  useEffect(() => {
    if (drawing && !layerByName(drawing, activeLayer)) setActiveLayer('0');
  }, [drawing, activeLayer]);

  // Keep the tool session in step with the active layer, selection and offset distance.
  useEffect(() => {
    const distance = parseDistance(offsetDistance);
    setSession(previous => {
      let next = previous;
      if (next.layer !== activeLayer) next = setToolLayer(next, activeLayer);
      const sameSelection = next.selection.length === selection.length
        && next.selection.every((id, index) => id === selection[index]);
      if (!sameSelection) next = setToolSelection(next, selection);
      if (next.tool === 'offset' && next.distance !== distance) {
        next = distance ? setToolDistance(next, distance) : { ...next, distance: null };
      }
      return next;
    });
  }, [activeLayer, selection, offsetDistance]);

  // Put the cursor in the command line as soon as text placement starts.
  useEffect(() => {
    if (textStage && commandInputRef.current) commandInputRef.current.focus();
  }, [textStage]);

  // ------------------------------------------------------------------ history and edits

  const commitDoc = useCallback((next, label) => {
    const current = historyRef.current;
    if (!current.present || !next || next === current.present) return;
    setHistory(previous => (previous.present === current.present ? commit(previous, next, label) : previous));
    setDirty(true);
  }, []);

  const applyResult = useCallback((result) => {
    const current = historyRef.current;
    if (!current.present || !result) return;
    if (result.type === 'select') {
      setSelection(previous => (result.additive
        ? Array.from(new Set([...previous, ...result.ids]))
        : result.ids));
      return;
    }
    const applied = applyToolResult(current.present, result);
    if (applied.error) {
      notify(applied.error, 'error');
      return;
    }
    // A successful step clears an older error message so it cannot look like the new result.
    setNotice(previous => (previous && previous.kind === 'error' ? null : previous));
    if (applied.drawing !== current.present) {
      setHistory(previous => (previous.present === current.present ? commit(previous, applied.drawing, applied.label) : previous));
      setDirty(true);
    }
    if (applied.selection !== null && applied.selection !== undefined) setSelection(applied.selection);
  }, [notify]);

  const switchTool = useCallback((toolId) => {
    const current = stateRef.current;
    setSession(createToolSession(toolId, {
      layer: current.activeLayer,
      selection: current.selection,
      distance: parseDistance(current.offsetDistance) || undefined
    }));
  }, []);

  const handleCanvasClick = useCallback((payload) => {
    const step = toolClick(sessionRef.current, payload);
    setSession(step.session);
    if (step.result) applyResult(step.result);
  }, [applyResult]);

  const handleBoxSelect = useCallback(({ ids, additive }) => {
    setSelection(previous => (additive ? Array.from(new Set([...previous, ...ids])) : ids));
  }, []);

  const handleFinish = useCallback(() => {
    const current = stateRef.current;
    if (!current.history.present) return;
    const step = toolFinish(current.session);
    setSession(step.session);
    if (step.result) applyResult(step.result);
  }, [applyResult]);

  const handleCancel = useCallback(() => {
    const current = stateRef.current;
    if (!current.history.present) return;
    if (current.session.tool === 'text') {
      setSession(createToolSession('select', { layer: current.activeLayer, selection: current.selection }));
      setCommandText('');
      return;
    }
    const cancelled = toolCancel(current.session);
    if (cancelled.cancelled) {
      setSession(cancelled.session);
      return;
    }
    if (current.session.tool !== 'select') {
      setSession(createToolSession('select', { layer: current.activeLayer, selection: current.selection }));
    } else if (current.selection.length) {
      setSelection([]);
    }
  }, []);

  const deleteSelection = useCallback(() => {
    const current = stateRef.current;
    if (!current.history.present || !current.selection.length) return;
    applyResult({ type: 'command', command: 'ERASE', ids: current.selection });
  }, [applyResult]);

  const restoreHistoryState = useCallback((next, message) => {
    const current = stateRef.current;
    const nextSelection = current.selection.filter(id => getEntity(next.present, id));
    setHistory(next);
    setSelection(nextSelection);
    // A pending tool step would act on the old drawing: drop it and return to Select.
    setSession(createToolSession('select', { layer: current.activeLayer, selection: nextSelection }));
    setDirty(next.present !== savedPresentRef.current);
    notify(message, 'info');
  }, [notify]);

  const doUndo = useCallback(() => {
    const current = historyRef.current;
    if (!canUndo(current)) {
      notify('Nothing to undo.', 'info');
      return;
    }
    const label = undoLabel(current);
    restoreHistoryState(undo(current), `Undid ${label || 'last step'}.`);
  }, [notify, restoreHistoryState]);

  const doRedo = useCallback(() => {
    const current = historyRef.current;
    if (!canRedo(current)) {
      notify('Nothing to redo.', 'info');
      return;
    }
    const label = redoLabel(current);
    restoreHistoryState(redo(current), `Redid ${label || 'step'}.`);
  }, [notify, restoreHistoryState]);

  // ------------------------------------------------------------------ server operations

  const saveDrawing = useCallback(async () => {
    const current = historyRef.current;
    const pid = stateRef.current.projectId;
    if (!current.present || !pid || busyRef.current) return false;
    busyRef.current = true;
    setBusy(true);
    const source = current.present;
    try {
      const document = normalizeDrawing(source);
      const headers = authHeadersRef.current;
      const activeId = stateRef.current.drawingId;
      const response = activeId
        ? await axios.put(`${API_URL}/api/cad/drawings/${pid}/${activeId}`, document, { headers })
        : await axios.post(`${API_URL}/api/cad/drawings/${pid}`, document, { headers });
      const saved = documentFromResponse(response.data);
      setDrawingId(response.data.id);
      savedPresentRef.current = saved;
      // Only replace the open drawing when it did not change while the request was in flight.
      if (historyRef.current.present === source) {
        setHistory(previous => (previous.present === source ? { ...previous, present: saved } : previous));
        setDirty(false);
      } else {
        setDirty(true);
      }
      setNameDraft(saved.name);
      setCrsDraft(saved.crs || '');
      const suffix = saved.crs ? saved.crs : 'local coordinates';
      notify(`Saved "${saved.name}" (${saved.entities.length} entities, ${suffix}).`, 'success');
      refreshDrawingsRef.current();
      return true;
    } catch (error) {
      notify(errorText(error, 'Could not save the drawing.'), 'error');
      return false;
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }, [notify]);

  const openDrawing = useCallback(async (id) => {
    const current = stateRef.current;
    const pid = current.projectId;
    if (!pid || busyRef.current) return false;
    if (current.dirty && !window.confirm('This drawing has unsaved changes. Open another drawing and lose them?')) return false;
    busyRef.current = true;
    setBusy(true);
    try {
      const response = await axios.get(`${API_URL}/api/cad/drawings/${pid}/${id}`, { headers: authHeadersRef.current });
      const document = documentFromResponse(response.data);
      savedPresentRef.current = document;
      setHistory(previous => resetHistory(previous, document));
      setDrawingId(response.data.id);
      setDirty(false);
      setSelection([]);
      setActiveLayer('0');
      setSession(createToolSession('select', { layer: '0' }));
      setOffsetDistance('');
      setCommandText('');
      setFitRequest(value => value + 1);
      notify(`Opened "${document.name}" (${document.entities.length} entities).`, 'info');
      return true;
    } catch (error) {
      notify(errorText(error, 'Could not open the drawing.'), 'error');
      return false;
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }, [notify]);

  const newDrawing = useCallback(async (name, units) => {
    const current = stateRef.current;
    const pid = current.projectId;
    if (!pid || busyRef.current) return false;
    if (current.dirty && !window.confirm('This drawing has unsaved changes. Create a new drawing and lose them?')) return false;
    busyRef.current = true;
    setBusy(true);
    try {
      const document = createDrawing({ name, units });
      const response = await axios.post(`${API_URL}/api/cad/drawings/${pid}`, document, { headers: authHeadersRef.current });
      const saved = documentFromResponse(response.data);
      savedPresentRef.current = saved;
      setHistory(previous => resetHistory(previous, saved));
      setDrawingId(response.data.id);
      setDirty(false);
      setSelection([]);
      setActiveLayer('0');
      setSession(createToolSession('select', { layer: '0' }));
      setOffsetDistance('');
      setCommandText('');
      setFitRequest(value => value + 1);
      notify(`Created "${saved.name}".`, 'success');
      refreshDrawingsRef.current();
      return true;
    } catch (error) {
      notify(errorText(error, 'Could not create the drawing.'), 'error');
      return false;
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }, [notify]);

  const deleteDrawing = useCallback(async (summary) => {
    const current = stateRef.current;
    const pid = current.projectId;
    if (!pid || !summary || busyRef.current) return;
    if (!window.confirm(`Delete drawing "${summary.name}"? This cannot be undone.`)) return;
    busyRef.current = true;
    setBusy(true);
    try {
      await axios.delete(`${API_URL}/api/cad/drawings/${pid}/${summary.id}`, { headers: authHeadersRef.current });
      if (current.drawingId === summary.id) {
        savedPresentRef.current = null;
        setHistory(previous => resetHistory(previous, null));
        setDrawingId(null);
        setDirty(false);
        setSelection([]);
        setSession(createToolSession('select', { layer: '0' }));
        setCommandText('');
      }
      notify(`Deleted "${summary.name}".`, 'info');
      refreshDrawingsRef.current();
    } catch (error) {
      notify(errorText(error, 'Could not delete the drawing.'), 'error');
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }, [notify]);

  const importFile = useCallback(async (file) => {
    const current = stateRef.current;
    const pid = current.projectId;
    if (!pid || !file || busyRef.current) return;
    if (current.dirty && !window.confirm('This drawing has unsaved changes. Import another file and lose them?')) return;
    busyRef.current = true;
    setBusy(true);
    try {
      let content = await file.text();
      let fileName = file.name;
      if (file.name.toLowerCase().endsWith('.dwg')) {
        const form = new FormData();
        form.append('file', file);
        const converted = await axios.post(`${API_URL}/api/cad/convert`, form, {
          headers: authHeadersRef.current,
          responseType: 'text'
        });
        content = typeof converted.data === 'string' ? converted.data : String(converted.data);
        fileName = `${file.name.replace(/\.[^.]+$/, '')}.dxf`;
      }
      const response = await axios.post(
        `${API_URL}/api/cad/drawings/${pid}/import`,
        { fileName, content },
        { headers: authHeadersRef.current }
      );
      const document = documentFromResponse(response.data);
      savedPresentRef.current = document;
      setHistory(previous => resetHistory(previous, document));
      setDrawingId(response.data.id);
      setDirty(false);
      setSelection([]);
      setActiveLayer('0');
      setSession(createToolSession('select', { layer: '0' }));
      setOffsetDistance('');
      setCommandText('');
      setFitRequest(value => value + 1);
      notify(`Imported "${document.name}" (${document.entities.length} entities, ${document.layers.length} layers).`, 'success');
      refreshDrawingsRef.current();
    } catch (error) {
      notify(errorText(error, 'Could not import the file.'), 'error');
    } finally {
      busyRef.current = false;
      setBusy(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  }, [notify]);

  const exportFile = useCallback(async (format) => {
    const current = stateRef.current;
    const pid = current.projectId;
    const id = current.drawingId;
    if (!pid || !id) return;
    if (current.dirty) {
      notify('Save the drawing before you export it.', 'error');
      return;
    }
    try {
      const response = await axios.get(`${API_URL}/api/cad/drawings/${pid}/${id}/export/${format}`, {
        headers: authHeadersRef.current,
        responseType: 'blob'
      });
      const disposition = String(response.headers?.['content-disposition'] || '');
      const match = /filename="?([^";]+)"?/i.exec(disposition);
      const fallback = `${String(current.history.present?.name || 'drawing').replace(/[^a-z0-9._-]+/gi, '-').toLowerCase() || 'drawing'}.${format}`;
      saveBlob(match ? match[1] : fallback, response.data);
      notify(`Exported ${format.toUpperCase()} file.`, 'success');
    } catch (error) {
      notify(errorText(error, `Could not export the ${format.toUpperCase()} file.`), 'error');
    }
  }, [notify]);

  // ------------------------------------------------------------------ layers and drawing info

  const handleAddLayer = useCallback((name, color) => {
    const current = historyRef.current;
    if (!current.present) return false;
    try {
      const next = addLayer(current.present, { name, color });
      commitDoc(next, 'ADD LAYER');
      setActiveLayer(normalizeLayerName(name));
      return true;
    } catch (error) {
      notify(error.message, 'error');
      return false;
    }
  }, [commitDoc, notify]);

  const handleUpdateLayer = useCallback((name, changes) => {
    const current = historyRef.current;
    if (!current.present) return false;
    try {
      const next = updateLayer(current.present, name, changes);
      commitDoc(next, 'LAYER');
      if (changes.name !== undefined && stateRef.current.activeLayer.toLowerCase() === name.toLowerCase()) {
        setActiveLayer(normalizeLayerName(changes.name));
      }
      return true;
    } catch (error) {
      notify(error.message, 'error');
      return false;
    }
  }, [commitDoc, notify]);

  const handleDeleteLayer = useCallback((name) => {
    const current = historyRef.current;
    if (!current.present) return;
    try {
      const next = deleteLayer(current.present, name);
      commitDoc(next, 'DELETE LAYER');
    } catch (error) {
      notify(error.message, 'error');
    }
  }, [commitDoc, notify]);

  const handleMoveSelectionToLayer = useCallback((layerName) => {
    const current = historyRef.current;
    if (!current.present) return;
    const entities = stateRef.current.selection
      .map(id => getEntity(current.present, id))
      .filter(Boolean);
    if (!entities.length) return;
    if (!entities.every(entity => isEntityEditable(current.present, entity))) {
      notify('The selection is on a locked or hidden layer. Unlock it to edit.', 'error');
      return;
    }
    try {
      let next = current.present;
      entities.forEach(entity => { next = updateEntity(next, entity.id, { layer: layerName }); });
      commitDoc(next, 'CHANGE LAYER');
      notify(`Moved ${entities.length} ${entities.length === 1 ? 'entity' : 'entities'} to layer "${layerName}".`, 'info');
    } catch (error) {
      notify(error.message, 'error');
    }
  }, [commitDoc, notify]);

  const handleUnitsChange = useCallback((units) => {
    const current = historyRef.current;
    if (!current.present || current.present.units === units) return;
    const next = updateDrawingInfo(current.present, { units });
    commitDoc(next, 'UNITS');
  }, [commitDoc]);

  const commitName = () => {
    const current = historyRef.current;
    if (!current.present) return;
    const nextName = nameDraft.trim();
    if (!nextName) {
      notify('A drawing name is required.', 'error');
      setNameDraft(current.present.name);
      return;
    }
    if (nextName === current.present.name) return;
    try {
      const next = updateDrawingInfo(current.present, { name: nextName });
      commitDoc(next, 'RENAME');
      setNameDraft(next.name);
    } catch (error) {
      notify(error.message, 'error');
      setNameDraft(current.present.name);
    }
  };

  const commitCrs = () => {
    const current = historyRef.current;
    if (!current.present) return;
    const raw = crsDraft.trim();
    const target = raw || null;
    const existing = current.present.crs || null;
    if ((target ? target.toUpperCase() : null) === existing) {
      setCrsDraft(existing || '');
      return;
    }
    try {
      const next = updateDrawingInfo(current.present, { crs: target });
      commitDoc(next, 'CRS');
      setCrsDraft(next.crs || '');
      notify(next.crs ? `CRS set to ${next.crs}.` : 'CRS cleared. Coordinates are local.', 'info');
    } catch (error) {
      notify(error.message, 'error');
      setCrsDraft(existing || '');
    }
  };

  // ------------------------------------------------------------------ command line

  const runCommand = (text) => {
    const current = stateRef.current;
    if (!current.history.present) {
      notify('Open or create a drawing first.', 'error');
      return;
    }
    const parts = text.split(/\s+/);
    const head = parts[0].toUpperCase();
    const rest = text.slice(parts[0].length).trim();

    if (head === 'OFFSET' && rest) {
      const value = parseDistance(rest);
      if (!value) {
        notify('Offset distance must be a number greater than 0.', 'error');
        return;
      }
      setOffsetDistance(rest);
      switchTool('offset');
      notify(`Offset distance set to ${value}. Pick an entity, then the side.`, 'info');
      return;
    }

    const toolId = TOOL_BY_COMMAND[head];
    if (toolId) {
      switchTool(toolId);
      notify(`${toolLabel(toolId)} tool active.`, 'info');
      return;
    }

    switch (head) {
      case 'UNDO':
      case 'U':
        doUndo();
        return;
      case 'REDO':
        doRedo();
        return;
      case 'SAVE':
        saveDrawing();
        return;
      case 'FIT':
        setFitRequest(value => value + 1);
        notify('Zoomed to the drawing extents.', 'info');
        return;
      case 'GRID': {
        const next = !current.gridSnap;
        setGridSnap(next);
        notify(next ? 'Grid snap on.' : 'Grid snap off.', 'info');
        return;
      }
      case 'SNAP': {
        const next = !current.objectSnap;
        setObjectSnap(next);
        notify(next ? 'Object snap on.' : 'Object snap off.', 'info');
        return;
      }
      case 'HELP':
        notify(HELP_TEXT, 'info');
        return;
      default:
        notify(`Unknown command "${head}". Type HELP for the command list.`, 'error');
    }
  };

  const submitCommand = (value) => {
    const current = stateRef.current;
    if (current.session.tool === 'text' && current.session.stage === 'text') {
      const step = toolFinish(toolText(current.session, value));
      setSession(step.session);
      if (step.result) applyResult(step.result);
      return;
    }
    const text = String(value || '').trim();
    setCommandText('');
    if (!text) return;
    runCommand(text);
  };

  // ------------------------------------------------------------------ keyboard shortcuts

  const actionsRef = useRef({});
  actionsRef.current = { saveDrawing, doUndo, doRedo, handleCancel, handleFinish, deleteSelection };

  useEffect(() => {
    const onKeyDown = (event) => {
      const target = event.target;
      const tag = String(target?.tagName || '').toLowerCase();
      const typing = tag === 'input' || tag === 'textarea' || tag === 'select' || target?.isContentEditable;
      const key = event.key.toLowerCase();

      if ((event.ctrlKey || event.metaKey) && key === 's') {
        if (stateRef.current.projectId) {
          event.preventDefault();
          actionsRef.current.saveDrawing();
        }
        return;
      }
      if (typing || stateRef.current.busy) return;
      if ((event.ctrlKey || event.metaKey) && key === 'z') {
        event.preventDefault();
        if (event.shiftKey) actionsRef.current.doRedo();
        else actionsRef.current.doUndo();
        return;
      }
      if ((event.ctrlKey || event.metaKey) && key === 'y') {
        event.preventDefault();
        actionsRef.current.doRedo();
        return;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        actionsRef.current.handleCancel();
        return;
      }
      if (event.key === 'Enter') {
        event.preventDefault();
        actionsRef.current.handleFinish();
        return;
      }
      if (event.key === 'Backspace') {
        event.preventDefault();
        setSession(previous => toolBackspace(previous));
        return;
      }
      if (event.key === 'Delete') {
        event.preventDefault();
        actionsRef.current.deleteSelection();
        return;
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  // ------------------------------------------------------------------ render

  if (!projectId) {
    return (
      <div className="cad-workspace">
        <div className="cad-empty">
          <div className="cad-stage-empty-icon"><Icon name="pen" size={26} /></div>
          <h2>Choose a project for CAD drawings</h2>
          <p>Drawings belong to a project. Pick a project in the top bar, or create one first.</p>
        </div>
      </div>
    );
  }

  return (
    <div className="cad-workspace">
      <header className="cad-topbar">
        <div className="cad-topbar-title">
          <span className="cad-badge" aria-hidden="true"><Icon name="pen" size={15} /></span>
          <div className="cad-topbar-copy">
            <input
              className="cad-name-input"
              value={nameDraft}
              maxLength={160}
              onChange={event => setNameDraft(event.target.value)}
              onBlur={commitName}
              onKeyDown={event => {
                if (event.key === 'Enter') event.currentTarget.blur();
                if (event.key === 'Escape') {
                  setNameDraft(drawing ? drawing.name : '');
                  event.currentTarget.blur();
                }
              }}
              placeholder={drawing ? 'Drawing name' : 'No drawing open'}
              disabled={!drawing || busy}
              aria-label="Drawing name"
            />
            <div className="cad-meta-line">
              <span>{activeProject?.name || 'No project'}</span>
              {drawing && (
                <span className={`cad-save-state${dirty ? ' is-dirty' : ''}`}>
                  {dirty ? 'Unsaved changes' : 'Saved'}
                </span>
              )}
              {drawing && <span>{drawing.entities.length} entities</span>}
              {drawing && <span>{drawing.layers.length} layers</span>}
            </div>
          </div>
        </div>

        {drawing && (
          <div className="cad-topbar-fields">
            <label className="cad-field">
              <span>Units</span>
              <select
                value={drawing.units}
                onChange={event => handleUnitsChange(event.target.value)}
                disabled={busy}
                aria-label="Drawing units"
              >
                {DRAWING_UNITS.map(unit => (
                  <option key={unit} value={unit}>{UNIT_LABELS[unit]}</option>
                ))}
              </select>
            </label>
            <label className="cad-field">
              <span>CRS</span>
              <input
                value={crsDraft}
                onChange={event => setCrsDraft(event.target.value)}
                onBlur={commitCrs}
                onKeyDown={event => {
                  if (event.key === 'Enter') event.currentTarget.blur();
                  if (event.key === 'Escape') {
                    setCrsDraft(drawing && drawing.crs ? drawing.crs : '');
                    event.currentTarget.blur();
                  }
                }}
                placeholder="Local (not set)"
                disabled={busy}
                aria-label="Coordinate reference system (EPSG code, or empty for local coordinates)"
                spellCheck={false}
              />
            </label>
          </div>
        )}

        {drawing && (
          <div className="cad-mode-switch" role="group" aria-label="2D or 3D view">
            <button
              type="button"
              className={`cad-mode-btn${viewMode === '2d' ? ' is-active' : ''}`}
              aria-pressed={viewMode === '2d'}
              onClick={() => setViewMode('2d')}
              title="2D plan view (draw and edit here)"
            >
              2D
            </button>
            <button
              type="button"
              className={`cad-mode-btn${viewMode === '3d' ? ' is-active' : ''}`}
              aria-pressed={viewMode === '3d'}
              onClick={() => setViewMode('3d')}
              title="3D view of the same drawing"
            >
              3D
            </button>
          </div>
        )}

        <div className="cad-topbar-actions">
          <button
            type="button"
            className="cad-btn"
            onClick={doUndo}
            disabled={!drawing || !canUndo(history) || busy}
            title={undoLabel(history) ? `Undo ${undoLabel(history)} (Ctrl+Z)` : 'Undo (Ctrl+Z)'}
          >
            Undo
          </button>
          <button
            type="button"
            className="cad-btn"
            onClick={doRedo}
            disabled={!drawing || !canRedo(history) || busy}
            title={redoLabel(history) ? `Redo ${redoLabel(history)} (Ctrl+Shift+Z)` : 'Redo (Ctrl+Shift+Z)'}
          >
            Redo
          </button>
          <button
            type="button"
            className="cad-btn cad-btn--primary"
            onClick={saveDrawing}
            disabled={!drawing || busy || !dirty}
            title="Save the drawing (Ctrl+S)"
          >
            <Icon name="save" size={13} /> {busy ? 'Working…' : 'Save'}
          </button>
          <button
            type="button"
            className="cad-btn"
            onClick={() => fileInputRef.current?.click()}
            disabled={busy}
            title="Import a DXF, DWG or .stproj file"
          >
            <Icon name="upload" size={13} /> Import
          </button>
          <button
            type="button"
            className="cad-btn"
            onClick={() => exportFile('dxf')}
            disabled={!drawingId || dirty || busy}
            title={!drawingId || dirty ? 'Save the drawing before you export it' : 'Export the saved drawing as DXF'}
          >
            <Icon name="download" size={13} /> DXF
          </button>
          <button
            type="button"
            className="cad-btn"
            onClick={() => exportFile('stproj')}
            disabled={!drawingId || dirty || busy}
            title={!drawingId || dirty ? 'Save the drawing before you export it' : 'Export the saved drawing as a .stproj file'}
          >
            <Icon name="download" size={13} /> .stproj
          </button>
        </div>
      </header>

      {notice && (
        <div
          className={`cad-notice cad-notice--${notice.kind}`}
          role={notice.kind === 'error' ? 'alert' : 'status'}
        >
          <span>{notice.text}</span>
          <button
            type="button"
            className="cad-mini-btn"
            onClick={() => setNotice(null)}
            aria-label="Dismiss message"
          >
            <Icon name="x" size={11} />
          </button>
        </div>
      )}

      <div className="cad-body">
        <aside className="cad-side cad-side--left">
          <CadToolRail
            tool={session.tool}
            onToolChange={switchTool}
            offsetDistance={offsetDistance}
            onOffsetDistanceChange={setOffsetDistance}
            activeLayer={activeLayer}
            disabled={!drawing || busy || viewMode === '3d'}
            disabledReason={drawing && viewMode === '3d'
              ? 'Switch to 2D to draw or edit. In 3D you can select, change layers and run commands.'
              : ''}
          />
          <CadLayersPanel
            drawing={drawing}
            activeLayer={activeLayer}
            onActiveLayerChange={setActiveLayer}
            onAddLayer={handleAddLayer}
            onUpdateLayer={handleUpdateLayer}
            onDeleteLayer={handleDeleteLayer}
          />
        </aside>

        <section className="cad-stage" aria-label="Drawing stage">
          {drawing && viewMode === '3d' ? (
            <Cad3DView
              drawing={drawing}
              selection={selection}
              activeLayer={activeLayer}
              options={view3d}
              onOptionsChange={handleView3dChange}
              onSelect={handle3DSelect}
              fitRequest={fitRequest}
            />
          ) : drawing ? (
            <CadCanvas
              drawing={drawing}
              viewport={viewport}
              onViewportChange={setViewport}
              session={session}
              selection={selection}
              disabled={busy}
              snapModes={snapModes}
              gridSnap={gridSnap}
              fitRequest={fitRequest}
              onCanvasClick={handleCanvasClick}
              onBoxSelect={handleBoxSelect}
              onFinish={handleFinish}
              onCancel={handleCancel}
            />
          ) : (
            <div className="cad-stage-empty">
              <div className="cad-stage-empty-icon"><Icon name="pen" size={26} /></div>
              <h2>No drawing open</h2>
              <p>Open a drawing from the list, create a new drawing, or import a DXF, DWG or .stproj file.</p>
              <div className="cad-stage-empty-actions">
                <button
                  type="button"
                  className="cad-btn cad-btn--primary"
                  onClick={() => fileInputRef.current?.click()}
                  disabled={busy}
                >
                  <Icon name="upload" size={13} /> Import a drawing
                </button>
              </div>
              <p className="cad-helper">Drawings belong to the active project: {activeProject?.name || '—'}.</p>
            </div>
          )}

          <form
            className="cad-cmdline"
            onSubmit={event => {
              event.preventDefault();
              submitCommand(textStage ? session.text : commandText);
            }}
          >
            <span className="cad-cmdline-prompt" aria-hidden="true">&gt;</span>
            <input
              ref={commandInputRef}
              value={textStage ? session.text : commandText}
              onChange={event => {
                const value = event.target.value;
                if (textStage) setSession(previous => toolText(previous, value));
                else setCommandText(value);
              }}
              onKeyDown={event => {
                if (event.key === 'Escape') {
                  event.preventDefault();
                  event.currentTarget.blur();
                  if (textStage) handleCancel();
                  else setCommandText('');
                }
              }}
              disabled={!drawing || busy}
              placeholder={
                !drawing
                  ? 'Open or create a drawing first'
                  : textStage
                    ? 'Type the label and press Enter'
                    : 'Type a command (LINE, CIRCLE, MOVE, OFFSET 2, TRIM, ERASE, FIT, HELP)'
              }
              aria-label={textStage ? 'Text label' : 'CAD command line'}
              autoComplete="off"
              spellCheck={false}
            />
            <button type="submit" className="cad-btn cad-btn--small" disabled={!drawing || busy}>Run</button>
          </form>

          <div className="cad-status">
            <span className="cad-status-prompt">
              {!drawing
                ? 'No drawing open.'
                : viewMode === '3d'
                  ? `3D view: drag to orbit, right-drag to pan, wheel to zoom. Click an entity to select; Shift-click adds or removes.${selection.length ? ` ${selection.length} selected.` : ''}`
                  : toolPrompt(session, selection.length)}
            </span>
            <div className="cad-status-toggles">
              <button
                type="button"
                className={`cad-toggle${objectSnap ? ' is-on' : ''}`}
                aria-pressed={objectSnap}
                onClick={() => setObjectSnap(value => !value)}
                title="Snap to endpoints, midpoints, centres, intersections and nearest points"
              >
                Object snap
              </button>
              <button
                type="button"
                className={`cad-toggle${gridSnap ? ' is-on' : ''}`}
                aria-pressed={gridSnap}
                onClick={() => setGridSnap(value => !value)}
                title="Snap to the grid"
              >
                Grid snap
              </button>
              <button
                type="button"
                className="cad-toggle"
                onClick={() => setFitRequest(value => value + 1)}
                disabled={!drawing}
                title="Zoom to the drawing extents"
              >
                <Icon name="maximize" size={11} /> Fit
              </button>
            </div>
          </div>
        </section>

        <aside className="cad-side cad-side--right">
          <CadDrawingsPanel
            drawings={drawings}
            activeDrawingId={drawingId}
            busy={busy}
            dirty={dirty}
            onOpen={openDrawing}
            onNew={newDrawing}
            onDelete={deleteDrawing}
            onRefresh={refreshDrawings}
          />
          <CadPropertiesPanel
            drawing={drawing}
            selection={selection}
            onMoveSelectionToLayer={handleMoveSelectionToLayer}
          />
        </aside>
      </div>

      <input
        ref={fileInputRef}
        type="file"
        accept=".dxf,.dwg,.stproj,.json"
        className="cad-file-input"
        onChange={event => {
          const file = event.target.files && event.target.files[0];
          if (file) importFile(file);
        }}
        aria-label="Import a CAD drawing file"
        tabIndex={-1}
      />
    </div>
  );
}
