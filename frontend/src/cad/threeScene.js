// Three.js adapter for the CAD 3D scene.
//
// buildCadObject3D() turns a CAD drawing into one reusable THREE.Group:
//   - one merged LineSegments per layer (lines, polylines, circles, arcs, polygon outlines)
//   - one merged Points per layer (point and text insertion markers)
//   - one merged Mesh per layer for extruded closed polygons (walls or solid)
// Geometry is stored relative to the scene origin (the drawing centre on the ground) and
// the group position carries the origin, so large survey coordinates keep their values
// and stay precise.
//
// The group keeps the source entity id for every segment, triangle and point, which
// gives selection picking and highlighting without a second geometry model.

import * as THREE from 'three';
import { buildScene3D, pointsToSegments, sceneBounds3D } from './geometry3d';

export const HIGHLIGHT_COLOR = 0xffd166;
export const HIGHLIGHT_HOVER_COLOR = 0x7ff5e3;
const FALLBACK_LAYER_COLOR = '#e2e8f0';

function layerColour(drawing, layerName) {
  const key = String(layerName || '').toLowerCase();
  const layer = (drawing.layers || []).find(entry => entry.name.toLowerCase() === key);
  const color = layer && /^#[0-9a-f]{6}$/i.test(layer.color) ? layer.color : FALLBACK_LAYER_COLOR;
  return new THREE.Color(color);
}

/** Dispose all geometries and materials under an Object3D. Safe to call twice. */
export function disposeObject3D(root) {
  if (!root) return;
  root.traverse(child => {
    if (child.geometry && typeof child.geometry.dispose === 'function') child.geometry.dispose();
    if (child.material) {
      const materials = Array.isArray(child.material) ? child.material : [child.material];
      materials.forEach(material => {
        if (material && typeof material.dispose === 'function') material.dispose();
      });
    }
  });
}

function buildOrigin(sceneData) {
  const bounds = sceneBounds3D(sceneData);
  if (!bounds) return [0, 0, 0];
  return [bounds.center[0], 0, bounds.center[2]];
}

function localPositions(values, origin) {
  const result = new Array(values.length);
  for (let i = 0; i < values.length; i += 3) {
    result[i] = values[i] - origin[0];
    result[i + 1] = values[i + 1] - origin[1];
    result[i + 2] = values[i + 2] - origin[2];
  }
  return result;
}

/**
 * Build the Three.js object tree for one drawing.
 * options are the buildScene3D options: layerMode, activeLayer, extrusionMode, wallHeight,
 * circleSegments.
 * Returns { root, sceneData, bounds, origin, dispose }.
 */
export function buildCadObject3D(drawing, options = {}) {
  const sceneData = buildScene3D(drawing, options);
  const origin = buildOrigin(sceneData);
  const root = new THREE.Group();
  root.name = 'cad-drawing';

  const lineBuckets = new Map();
  const solidBuckets = new Map();
  const pointBuckets = new Map();
  const ensureBucket = (map, layerName, factory) => {
    const key = String(layerName || '0');
    if (!map.has(key)) map.set(key, factory());
    return map.get(key);
  };

  sceneData.lines.forEach(line => {
    const bucket = ensureBucket(lineBuckets, line.layer, () => ({ segmentPositions: [], owners: [] }));
    const segments = pointsToSegments(line.points, line.closed);
    bucket.segmentPositions.push(...localPositions(segments, origin));
    const segmentCount = segments.length / 6;
    for (let i = 0; i < segmentCount; i += 1) bucket.owners.push(line.entityId);
  });

  // Vertical extrusion edges at the top of each wall read better than walls alone.
  sceneData.extrusions.forEach(extrusion => {
    const bucket = ensureBucket(lineBuckets, extrusion.layer, () => ({ segmentPositions: [], owners: [] }));
    const segments = pointsToSegments(extrusion.outline, true);
    bucket.segmentPositions.push(...localPositions(segments, origin));
    const segmentCount = segments.length / 6;
    for (let i = 0; i < segmentCount; i += 1) bucket.owners.push(extrusion.entityId);
  });

  sceneData.extrusions.forEach(extrusion => {
    const bucket = ensureBucket(solidBuckets, extrusion.layer, () => ({ positions: [], normals: [], owners: [] }));
    bucket.positions.push(...localPositions(extrusion.positions, origin));
    bucket.normals.push(...extrusion.normals);
    for (let i = 0; i < extrusion.triangles; i += 1) bucket.owners.push(extrusion.entityId);
  });

  sceneData.points.forEach(entry => {
    const bucket = ensureBucket(pointBuckets, entry.layer, () => ({ positions: [], owners: [] }));
    bucket.positions.push(
      entry.position[0] - origin[0],
      entry.position[1] - origin[1],
      entry.position[2] - origin[2]
    );
    bucket.owners.push(entry.entityId);
  });

  const layerNames = new Set([
    ...lineBuckets.keys(),
    ...solidBuckets.keys(),
    ...pointBuckets.keys()
  ]);
  const pickables = [];
  const layerGroups = [];

  layerNames.forEach(layerName => {
    const layerGroup = new THREE.Group();
    layerGroup.name = `layer:${layerName}`;
    const color = layerColour(drawing, layerName);

    const lineBucket = lineBuckets.get(layerName);
    if (lineBucket && lineBucket.segmentPositions.length) {
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.Float32BufferAttribute(lineBucket.segmentPositions, 3));
      const material = new THREE.LineBasicMaterial({ color, toneMapped: false });
      const lines = new THREE.LineSegments(geometry, material);
      lines.name = `lines:${layerName}`;
      lines.userData.segmentOwners = lineBucket.owners;
      lines.userData.layer = layerName;
      layerGroup.add(lines);
      pickables.push(lines);
    }

    const solidBucket = solidBuckets.get(layerName);
    if (solidBucket && solidBucket.positions.length) {
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.Float32BufferAttribute(solidBucket.positions, 3));
      geometry.setAttribute('normal', new THREE.Float32BufferAttribute(solidBucket.normals, 3));
      const material = new THREE.MeshStandardMaterial({
        color,
        roughness: 0.82,
        metalness: 0.05,
        side: THREE.DoubleSide,
        transparent: false
      });
      const mesh = new THREE.Mesh(geometry, material);
      mesh.name = `solids:${layerName}`;
      mesh.userData.triangleOwners = solidBucket.owners;
      mesh.userData.layer = layerName;
      layerGroup.add(mesh);
      pickables.push(mesh);
    }

    const pointBucket = pointBuckets.get(layerName);
    if (pointBucket && pointBucket.positions.length) {
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.Float32BufferAttribute(pointBucket.positions, 3));
      const material = new THREE.PointsMaterial({
        color,
        size: 5,
        sizeAttenuation: false,
        toneMapped: false
      });
      const points = new THREE.Points(geometry, material);
      points.name = `points:${layerName}`;
      points.userData.pointOwners = pointBucket.owners;
      points.userData.layer = layerName;
      layerGroup.add(points);
    }

    root.add(layerGroup);
    layerGroups.push(layerGroup);
  });

  root.position.set(origin[0], origin[1], origin[2]);
  root.userData = {
    sceneData,
    origin,
    pickables,
    layerGroups: layerGroups.map(group => group.name)
  };
  root.updateMatrixWorld(true);

  return {
    root,
    sceneData,
    bounds: sceneBounds3D(sceneData),
    origin,
    dispose: () => disposeObject3D(root)
  };
}

/**
 * Build a highlight overlay for the selected (or hovered) entity ids.
 * Returns { object, dispose } or null when nothing visible is selected.
 * The overlay shares the CAD root origin, so add it as a child of the CAD root.
 */
export function buildHighlightObject(sceneData, selectedIds, origin = [0, 0, 0], color = HIGHLIGHT_COLOR) {
  if (!sceneData || !selectedIds || !selectedIds.length) return null;
  const wanted = new Set(selectedIds);
  const positions = [];
  const owners = [];

  sceneData.lines.forEach(line => {
    if (!wanted.has(line.entityId)) return;
    const segments = pointsToSegments(line.points, line.closed);
    positions.push(...localPositions(segments, origin));
    const segmentCount = segments.length / 6;
    for (let i = 0; i < segmentCount; i += 1) owners.push(line.entityId);
  });
  sceneData.extrusions.forEach(extrusion => {
    if (!wanted.has(extrusion.entityId)) return;
    const segments = pointsToSegments(extrusion.outline, true);
    positions.push(...localPositions(segments, origin));
    const segmentCount = segments.length / 6;
    for (let i = 0; i < segmentCount; i += 1) owners.push(extrusion.entityId);
  });
  sceneData.points.forEach(point => {
    if (!wanted.has(point.entityId)) return;
    // A tiny cross marks a selected point or text marker.
    const [x, y, z] = point.position;
    const size = 0.25;
    const cross = [
      [x - size, y, z, x + size, y, z],
      [x, y - size, z, x, y + size, z],
      [x, y, z - size, x, y, z + size]
    ];
    cross.forEach(segment => {
      positions.push(...localPositions(segment, origin));
      for (let i = 0; i < 3; i += 1) owners.push(point.entityId);
    });
  });

  if (!positions.length) return null;
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  const material = new THREE.LineBasicMaterial({
    color,
    depthTest: false,
    transparent: true,
    opacity: 1,
    toneMapped: false
  });
  const object = new THREE.LineSegments(geometry, material);
  object.name = 'cad-selection';
  object.renderOrder = 10;
  object.userData.segmentOwners = owners;
  object.frustumCulled = false;
  return { object, dispose: () => disposeObject3D(object) };
}

/**
 * Pick the nearest entity under a THREE.Raycaster.
 * Returns { entityId, distance, point } or null.
 */
export function pickCadObject3D(root, raycaster, tolerance = 0) {
  if (!root || !root.userData || !raycaster) return null;
  const pickables = root.userData.pickables || [];
  if (!pickables.length) return null;
  if (tolerance > 0 && raycaster.params && raycaster.params.Line) {
    raycaster.params.Line.threshold = tolerance;
  }
  root.updateMatrixWorld(true);
  const hits = raycaster.intersectObjects(pickables, false);
  for (let i = 0; i < hits.length; i += 1) {
    const hit = hits[i];
    const object = hit.object;
    if (object.isLineSegments && Array.isArray(object.userData.segmentOwners)) {
      const ownerIndex = Math.floor((Number.isFinite(hit.index) ? hit.index : 0) / 2);
      const entityId = object.userData.segmentOwners[ownerIndex];
      if (entityId) return { entityId, distance: hit.distance, point: hit.point };
    } else if (object.isMesh && Array.isArray(object.userData.triangleOwners) && Number.isFinite(hit.faceIndex)) {
      const entityId = object.userData.triangleOwners[hit.faceIndex];
      if (entityId) return { entityId, distance: hit.distance, point: hit.point };
    }
  }
  return null;
}
