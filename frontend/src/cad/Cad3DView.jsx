// CAD 3D viewport (Phase 4).
//
// Shows the same CAD drawing document as the 2D canvas with Three.js. The viewport
// creates one WebGL renderer and two cameras (perspective and orthographic), builds the
// scene through threeScene.js and disposes every GPU resource when it unmounts or when
// the drawing changes. It supports orbit, pan, zoom, fit, click selection, highlight,
// wireframe/solid display and layer visibility modes.

import React, { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import Icon from '../ui/Icon';
import { fitView3D } from './geometry3d';
import { buildCadObject3D, buildHighlightObject, disposeObject3D, pickCadObject3D } from './threeScene';

const PERSPECTIVE_FOV = 50;
const BACKGROUND = '#06141a';

function parseHeight(value) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : 0;
}

export default function Cad3DView({
  drawing,
  selection,
  activeLayer = '0',
  options,
  onOptionsChange,
  onSelect,
  fitRequest = 0
}) {
  const containerRef = useRef(null);
  const engineRef = useRef(null);
  const optionsRef = useRef(options);
  const selectionRef = useRef(selection);
  const onSelectRef = useRef(onSelect);
  optionsRef.current = options;
  selectionRef.current = selection;
  onSelectRef.current = onSelect;

  const [webglError, setWebglError] = useState('');
  const [stats, setStats] = useState(null);

  // ------------------------------------------------------------------ Three.js engine
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return undefined;

    let renderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true });
    } catch (error) {
      setWebglError('WebGL is not available in this browser. The 3D view cannot start. Use the 2D view or enable hardware acceleration.');
      return undefined;
    }
    const dom = renderer.domElement;
    dom.className = 'cad3d-canvas';
    dom.setAttribute('aria-label', '3D drawing viewport');
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.setClearColor(new THREE.Color(BACKGROUND), 1);
    container.appendChild(dom);

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(BACKGROUND);

    const perspective = new THREE.PerspectiveCamera(PERSPECTIVE_FOV, 1, 0.01, 1000);
    perspective.position.set(10, 8, 10);
    const orthographic = new THREE.OrthographicCamera(-10, 10, 10, -10, 0.01, 1000);
    orthographic.position.set(10, 8, 10);

    const ambient = new THREE.AmbientLight(0xffffff, 0.62);
    const hemisphere = new THREE.HemisphereLight(0xe1fbf5, 0x0a1e25, 0.55);
    const sun = new THREE.DirectionalLight(0xffffff, 1.05);
    sun.position.set(0.8, 1.6, 1);
    const fill = new THREE.DirectionalLight(0x8ff0bd, 0.35);
    fill.position.set(-1, 0.6, -0.8);
    scene.add(ambient, hemisphere, sun, fill);

    const engine = {
      renderer,
      scene,
      cameras: { perspective, orthographic },
      camera: perspective,
      cameraType: 'perspective',
      controls: null,
      root: null,
      rootOrigin: [0, 0, 0],
      sceneData: null,
      bounds: null,
      highlight: null,
      grid: null,
      size: { width: 1, height: 1 },
      orthoHalfHeight: 10,
      pickTolerance: 0,
      pendingFit: true,
      dirty: true,
      disposed: false
    };
    engineRef.current = engine;

    engine.updateProjection = () => {
      const aspect = engine.size.width / Math.max(1, engine.size.height);
      if (engine.cameraType === 'orthographic') {
        const camera = engine.cameras.orthographic;
        const halfHeight = Math.max(engine.orthoHalfHeight, 1e-6);
        camera.left = -halfHeight * aspect;
        camera.right = halfHeight * aspect;
        camera.top = halfHeight;
        camera.bottom = -halfHeight;
        camera.updateProjectionMatrix();
      } else {
        const camera = engine.cameras.perspective;
        camera.aspect = aspect;
        camera.updateProjectionMatrix();
      }
    };

    engine.applyNearFar = (distance, radius) => {
      const safeRadius = Math.max(radius || 1, 1e-6);
      const near = Math.max(safeRadius / 1000, 0.0001);
      const far = safeRadius * 1000 + Math.max(distance || 0, safeRadius);
      const camera = engine.camera;
      camera.near = near;
      camera.far = far;
      camera.updateProjectionMatrix();
    };

    engine.setGrid = bounds => {
      if (engine.grid) {
        scene.remove(engine.grid);
        engine.grid.geometry.dispose();
        engine.grid.material.dispose();
        engine.grid = null;
      }
      if (!bounds) return;
      const size = Math.max(bounds.size[0], bounds.size[2], 1) * 1.6;
      const grid = new THREE.GridHelper(size, 10, 0x2f6c78, 0x163a44);
      grid.position.set(bounds.center[0], 0, bounds.center[2]);
      grid.material.transparent = true;
      grid.material.opacity = 0.45;
      grid.material.depthWrite = false;
      grid.name = 'cad-grid';
      scene.add(grid);
      engine.grid = grid;
    };

    engine.refreshHighlight = () => {
      if (engine.highlight) {
        if (engine.highlight.object.parent) engine.highlight.object.parent.remove(engine.highlight.object);
        engine.highlight.dispose();
        engine.highlight = null;
      }
      if (!engine.root || !engine.sceneData) return;
      const built = buildHighlightObject(engine.sceneData, selectionRef.current, engine.rootOrigin);
      if (built) {
        engine.root.add(built.object);
        engine.highlight = built;
      }
    };

    engine.fit = () => {
      if (!engine.bounds) return;
      const { width, height } = engine.size;
      if (width < 2 || height < 2) {
        engine.pendingFit = true;
        return;
      }
      const view = fitView3D(engine.bounds, {
        cameraType: engine.cameraType,
        aspect: width / height,
        fovDegrees: PERSPECTIVE_FOV
      });
      if (!view) return;
      const camera = engine.camera;
      camera.position.set(view.position[0], view.position[1], view.position[2]);
      if (engine.cameraType === 'orthographic') engine.orthoHalfHeight = view.halfHeight;
      if (engine.controls) {
        engine.controls.target.set(view.target[0], view.target[1], view.target[2]);
        engine.controls.update();
      }
      engine.updateProjection();
      engine.applyNearFar(view.distance, engine.bounds.radius);
      engine.pickTolerance = Math.max(engine.bounds.radius * 0.015, 1e-6);
      engine.pendingFit = false;
      engine.dirty = true;
    };
    engine.fitRef = engine.fit;

    engine.setCameraType = type => {
      const nextType = type === 'orthographic' ? 'orthographic' : 'perspective';
      if (engine.cameraType === nextType && engine.controls) return;
      const oldTarget = engine.controls ? engine.controls.target.clone() : new THREE.Vector3();
      const oldPosition = engine.camera.position.clone();
      engine.cameraType = nextType;
      engine.camera = engine.cameras[nextType];

      if (engine.controls) {
        engine.controls.dispose();
        engine.controls = null;
      }
      if (nextType === 'orthographic') {
        const distance = oldPosition.distanceTo(oldTarget);
        engine.orthoHalfHeight = Math.max(
          distance * Math.tan(((PERSPECTIVE_FOV * Math.PI) / 180) / 2),
          1e-4
        );
      }

      const camera = engine.camera;
      camera.position.copy(oldPosition);
      const controls = new OrbitControls(camera, dom);
      controls.enableDamping = true;
      controls.dampingFactor = 0.08;
      controls.screenSpacePanning = true;
      controls.maxPolarAngle = Math.PI * 0.495;
      controls.minZoom = 0.05;
      controls.maxZoom = 500;
      if (engine.bounds) {
        controls.minDistance = engine.bounds.radius * 0.02;
        controls.maxDistance = engine.bounds.radius * 200;
      }
      controls.target.copy(oldTarget);
      controls.update();
      engine.controls = controls;
      engine.updateProjection();
      if (engine.bounds) {
        engine.applyNearFar(camera.position.distanceTo(oldTarget), engine.bounds.radius);
      }
      engine.dirty = true;
    };

    // --- resize
    const resize = () => {
      const width = Math.max(1, Math.floor(container.clientWidth));
      const height = Math.max(1, Math.floor(container.clientHeight));
      engine.size = { width, height };
      renderer.setSize(width, height, false);
      engine.updateProjection();
      if (engine.pendingFit && engine.bounds) engine.fit();
      engine.dirty = true;
    };
    const observer = new ResizeObserver(resize);
    observer.observe(container);
    resize();

    // --- click selection (a click is a short press that does not move; drags orbit)
    let press = null;
    const onPointerDown = event => {
      if (event.button !== 0) return;
      const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
      press = { x: event.clientX, y: event.clientY, time: now };
    };
    const onPointerUp = event => {
      if (!press || event.button !== 0) {
        press = null;
        return;
      }
      const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
      const moved = Math.hypot(event.clientX - press.x, event.clientY - press.y);
      const quick = now - press.time < 500;
      press = null;
      if (moved > 4 || !quick) return;
      const rect = dom.getBoundingClientRect();
      if (rect.width < 1 || rect.height < 1) return;
      const ndc = new THREE.Vector2(
        ((event.clientX - rect.left) / rect.width) * 2 - 1,
        -((event.clientY - rect.top) / rect.height) * 2 + 1
      );
      const raycaster = new THREE.Raycaster();
      raycaster.setFromCamera(ndc, engine.camera);
      const hit = pickCadObject3D(engine.root, raycaster, engine.pickTolerance);
      engine.dirty = true;
      if (onSelectRef.current) {
        onSelectRef.current({ entityId: hit ? hit.entityId : null, additive: Boolean(event.shiftKey) });
      }
    };
    const onPointerCancel = () => { press = null; };
    dom.addEventListener('pointerdown', onPointerDown);
    dom.addEventListener('pointerup', onPointerUp);
    dom.addEventListener('pointercancel', onPointerCancel);
    dom.addEventListener('contextmenu', event => event.preventDefault());

    // --- render loop: only draw when the camera or the scene changed
    const tick = () => {
      if (engine.disposed) return;
      const moved = engine.controls ? engine.controls.update() : false;
      if (moved || engine.dirty) {
        renderer.render(scene, engine.camera);
        engine.dirty = false;
      }
    };
    renderer.setAnimationLoop(tick);

    return () => {
      engine.disposed = true;
      renderer.setAnimationLoop(null);
      observer.disconnect();
      dom.removeEventListener('pointerdown', onPointerDown);
      dom.removeEventListener('pointerup', onPointerUp);
      dom.removeEventListener('pointercancel', onPointerCancel);
      if (engine.controls) {
        engine.controls.dispose();
        engine.controls = null;
      }
      if (engine.highlight) {
        engine.highlight.dispose();
        engine.highlight = null;
      }
      if (engine.root) {
        scene.remove(engine.root);
        disposeObject3D(engine.root);
        engine.root = null;
      }
      if (engine.grid) {
        scene.remove(engine.grid);
        engine.grid.geometry.dispose();
        engine.grid.material.dispose();
        engine.grid = null;
      }
      renderer.dispose();
      if (typeof renderer.forceContextLoss === 'function') renderer.forceContextLoss();
      if (dom.parentNode === container) container.removeChild(dom);
      engineRef.current = null;
    };
  }, []);

  // ------------------------------------------------------------------ camera type
  useEffect(() => {
    const engine = engineRef.current;
    if (engine) engine.setCameraType(options.cameraType);
  }, [options.cameraType]);

  // ------------------------------------------------------------------ drawing / display options
  useEffect(() => {
    const engine = engineRef.current;
    if (!engine) return;
    if (engine.root) {
      engine.scene.remove(engine.root);
      disposeObject3D(engine.root);
      engine.root = null;
      engine.sceneData = null;
      engine.highlight = null;
    }
    const settings = optionsRef.current || {};
    const extrusionMode = settings.displayMode === 'wireframe' ? 'off' : settings.extrusionMode;
    const built = buildCadObject3D(drawing, {
      layerMode: settings.layerMode,
      activeLayer,
      extrusionMode,
      wallHeight: parseHeight(settings.wallHeight),
      circleSegments: 64
    });
    engine.root = built.root;
    engine.sceneData = built.sceneData;
    engine.rootOrigin = built.origin;
    engine.bounds = built.bounds;
    engine.scene.add(built.root);
    engine.setGrid(built.bounds);
    engine.pickTolerance = built.bounds ? Math.max(built.bounds.radius * 0.015, 1e-6) : 0;
    if (engine.controls && built.bounds) {
      engine.controls.minDistance = built.bounds.radius * 0.02;
      engine.controls.maxDistance = built.bounds.radius * 200;
    }
    engine.refreshHighlight();
    const target = engine.controls ? engine.controls.target : new THREE.Vector3();
    engine.applyNearFar(engine.camera.position.distanceTo(target), built.bounds ? built.bounds.radius : 10);
    engine.dirty = true;
    setStats(built.sceneData.stats);
  }, [drawing, activeLayer, options.displayMode, options.extrusionMode, options.layerMode, options.wallHeight]);

  // ------------------------------------------------------------------ selection highlight
  useEffect(() => {
    const engine = engineRef.current;
    if (!engine) return;
    engine.refreshHighlight();
    engine.dirty = true;
  }, [selection]);

  // ------------------------------------------------------------------ fit requests
  useEffect(() => {
    const engine = engineRef.current;
    if (engine) engine.fit();
  }, [fitRequest]);

  // ------------------------------------------------------------------ actions
  const patchOptions = patch => {
    if (onOptionsChange) onOptionsChange(patch);
  };

  const handleFit = () => {
    const engine = engineRef.current;
    if (engine && engine.fitRef) engine.fitRef();
  };

  const cameraType = options.cameraType;
  const wireframe = options.displayMode === 'wireframe';
  const extrusionDisabled = wireframe || options.extrusionMode === 'off';

  return (
    <div className="cad-canvas-wrap cad3d-wrap" ref={containerRef}>
      {webglError && (
        <div className="cad3d-error" role="alert">
          <Icon name="alert" size={18} />
          <p>{webglError}</p>
        </div>
      )}

      <div className="cad3d-toolbar" role="toolbar" aria-label="3D view controls">
        <div className="cad3d-group" role="group" aria-label="Camera type">
          <button
            type="button"
            className={`cad-mode-btn${cameraType === 'perspective' ? ' is-active' : ''}`}
            aria-pressed={cameraType === 'perspective'}
            onClick={() => patchOptions({ cameraType: 'perspective' })}
            title="Perspective camera"
          >
            Perspective
          </button>
          <button
            type="button"
            className={`cad-mode-btn${cameraType === 'orthographic' ? ' is-active' : ''}`}
            aria-pressed={cameraType === 'orthographic'}
            onClick={() => patchOptions({ cameraType: 'orthographic' })}
            title="Orthographic camera"
          >
            Orthographic
          </button>
        </div>

        <div className="cad3d-group" role="group" aria-label="Display mode">
          <button
            type="button"
            className={`cad-mode-btn${!wireframe ? ' is-active' : ''}`}
            aria-pressed={!wireframe}
            onClick={() => patchOptions({ displayMode: 'solid' })}
            title="Show faces of extruded polygons"
          >
            Solid
          </button>
          <button
            type="button"
            className={`cad-mode-btn${wireframe ? ' is-active' : ''}`}
            aria-pressed={wireframe}
            onClick={() => patchOptions({ displayMode: 'wireframe' })}
            title="Show outlines only"
          >
            Wireframe
          </button>
        </div>

        <label className="cad3d-field">
          <span>Layers</span>
          <select
            value={options.layerMode}
            onChange={event => patchOptions({ layerMode: event.target.value })}
            aria-label="3D layer visibility mode"
          >
            <option value="visible">Visible layers</option>
            <option value="all">All layers</option>
            <option value="active">Active layer only</option>
          </select>
        </label>

        <label className="cad3d-field">
          <span>Extrude</span>
          <select
            value={options.extrusionMode}
            onChange={event => patchOptions({ extrusionMode: event.target.value })}
            disabled={wireframe}
            aria-label="Extrusion mode for closed polylines"
            title={wireframe ? 'Switch to Solid to extrude' : 'Extrude closed polylines into walls or solids'}
          >
            <option value="off">Off</option>
            <option value="walls">Walls</option>
            <option value="solid">Solid</option>
          </select>
        </label>

        <label className="cad3d-field">
          <span>Height</span>
          <input
            type="number"
            min="0"
            step="any"
            inputMode="decimal"
            value={options.wallHeight}
            onChange={event => patchOptions({ wallHeight: event.target.value })}
            disabled={extrusionDisabled}
            aria-label="Extrusion height in drawing units"
            title="Extrusion height in drawing units"
          />
        </label>

        <button type="button" className="cad-mode-btn cad3d-fit" onClick={handleFit} title="Fit the 3D view to the drawing">
          <Icon name="maximize" size={11} /> Fit
        </button>
      </div>

      <div className="cad3d-hint" aria-hidden="true">
        Left-drag: orbit · Right-drag: pan · Wheel: zoom · Click: select · Shift-click: add or remove
      </div>

      {stats && (
        <div className="cad-hud cad3d-hud">
          <span>{stats.entities} visible entities</span>
          <span>{stats.triangles} triangles</span>
          {selection && selection.length > 0 && <span className="cad-hud-snap">{selection.length} selected</span>}
        </div>
      )}
    </div>
  );
}
