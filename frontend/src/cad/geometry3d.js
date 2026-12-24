// Pure 3D scene geometry for CAD drawings.
//
// The 3D viewport reads the same drawing document as the 2D canvas. This module
// converts the CAD entities into plain 3D coordinates and triangle data. It has no
// Three.js dependency, so the geometry can be reused by future engines and tested
// without a browser.
//
// Axes: CAD x -> 3D X, CAD elevation -> 3D Y (up), CAD y -> 3D Z with a minus sign.
// CAD +y (plan up / north) maps to -Z, so a camera on the +Z side looks toward north.
// Coordinates and drawing units are not changed, scaled or shifted.

import { arcPointAt, normalizeDegrees } from './geometry';

export const DEFAULT_CIRCLE_SEGMENTS = 64;
export const DEFAULT_WALL_HEIGHT = 3;
export const EXTRUSION_MODES = ['off', 'walls', 'solid'];
export const LAYER_MODES = ['visible', 'all', 'active'];

const GEOMETRY_EPSILON = 1e-12;
const POINT_EPSILON = 1e-9;

/** Map a CAD [x, y] point to 3D [x, elevation, -y]. Units stay the same. */
export function toPoint3D(point, elevation = 0) {
  const z = -point[1];
  return [point[0], elevation, z === 0 ? 0 : z];
}

/** Flat segment list [x1,y1,z1,x2,y2,z2, ...] for THREE.LineSegments. */
export function pointsToSegments(points, closed = false) {
  const flat = [];
  if (!Array.isArray(points) || points.length < 2) return flat;
  for (let i = 0; i < points.length - 1; i += 1) {
    const a = points[i];
    const b = points[i + 1];
    flat.push(a[0], a[1], a[2], b[0], b[1], b[2]);
  }
  if (closed && points.length > 2) {
    const first = points[0];
    const last = points[points.length - 1];
    flat.push(last[0], last[1], last[2], first[0], first[1], first[2]);
  }
  return flat;
}

function sampleCircle(center, radius, segments) {
  const count = Number.isInteger(segments) && segments >= 8 ? Math.min(segments, 256) : DEFAULT_CIRCLE_SEGMENTS;
  const points = [];
  for (let i = 0; i < count; i += 1) {
    const angle = (i * 360) / count;
    points.push(arcPointAt({ center, radius }, angle));
  }
  return points;
}

function sampleArc(entity, maxStepDegrees) {
  const sweep = entity.endAngle - entity.startAngle;
  if (!(sweep > 0)) return [];
  const step = Number.isFinite(maxStepDegrees) && maxStepDegrees > 0 ? maxStepDegrees : 6;
  const segments = Math.max(1, Math.ceil(sweep / step));
  const points = [];
  for (let i = 0; i <= segments; i += 1) {
    const angle = entity.startAngle + (sweep * i) / segments;
    points.push(arcPointAt(entity, angle));
  }
  return points;
}

/**
 * Outline of a line, polyline, circle or arc as a 3D polyline.
 * Returns null for point and text (they are markers, see entityPoint3D).
 */
export function entityOutline3D(entity, options = {}) {
  if (!entity) return null;
  const layer = entity.layer;
  const base = { entityId: entity.id, layer, type: entity.type };

  switch (entity.type) {
    case 'line':
      return {
        ...base,
        closed: false,
        points: [toPoint3D(entity.start), toPoint3D(entity.end)]
      };

    case 'polyline': {
      const vertices = entity.vertices || [];
      if (vertices.length < 2) return null;
      return {
        ...base,
        closed: Boolean(entity.closed) && vertices.length > 2,
        points: vertices.map(vertex => toPoint3D(vertex))
      };
    }

    case 'circle':
      return {
        ...base,
        closed: true,
        points: sampleCircle(entity.center, entity.radius, options.circleSegments).map(point => toPoint3D(point))
      };

    case 'arc': {
      const sampled = sampleArc(entity, options.maxArcStepDegrees);
      if (sampled.length < 2) return null;
      return { ...base, closed: false, points: sampled.map(point => toPoint3D(point)) };
    }

    default:
      return null;
  }
}

/** Marker position for point and text entities. Text stays a marker in 3D. */
export function entityPoint3D(entity) {
  if (!entity) return null;
  if (entity.type !== 'point' && entity.type !== 'text') return null;
  return {
    entityId: entity.id,
    layer: entity.layer,
    type: entity.type,
    position: toPoint3D(entity.position)
  };
}

export function isClosedPolygon(entity) {
  return Boolean(entity)
    && entity.type === 'polyline'
    && entity.closed === true
    && Array.isArray(entity.vertices)
    && entity.vertices.length >= 3;
}

/** Signed area of a 2D polygon (positive when counter-clockwise). */
export function polygonArea2D(vertices) {
  if (!Array.isArray(vertices) || vertices.length < 3) return 0;
  let sum = 0;
  for (let i = 0; i < vertices.length; i += 1) {
    const a = vertices[i];
    const b = vertices[(i + 1) % vertices.length];
    sum += a[0] * b[1] - b[0] * a[1];
  }
  return sum / 2;
}

const same2D = (a, b) => Math.abs(a[0] - b[0]) <= POINT_EPSILON && Math.abs(a[1] - b[1]) <= POINT_EPSILON;
const cross2 = (a, b) => a[0] * b[1] - a[1] * b[0];
const sub2 = (a, b) => [a[0] - b[0], a[1] - b[1]];

function cleanPolygon(vertices) {
  const points = [];
  (vertices || []).forEach(vertex => {
    if (!Array.isArray(vertex) || vertex.length < 2) return;
    if (!Number.isFinite(vertex[0]) || !Number.isFinite(vertex[1])) return;
    const point = [vertex[0], vertex[1]];
    if (!points.length || !same2D(points[points.length - 1], point)) points.push(point);
  });
  if (points.length > 1 && same2D(points[0], points[points.length - 1])) points.pop();
  return points;
}

function pointInTriangle(point, a, b, c) {
  const c1 = cross2(sub2(b, a), sub2(point, a));
  const c2 = cross2(sub2(c, b), sub2(point, b));
  const c3 = cross2(sub2(a, c), sub2(point, c));
  return c1 > GEOMETRY_EPSILON && c2 > GEOMETRY_EPSILON && c3 > GEOMETRY_EPSILON;
}

/**
 * Ear clipping for a simple polygon. Returns { vertices, triangles } with the
 * vertices in counter-clockwise order, or null when the polygon is degenerate or
 * cannot be triangulated (for example a self-intersecting outline).
 */
export function triangulatePolygon(vertices) {
  const points = cleanPolygon(vertices);
  if (points.length < 3) return null;
  const area = polygonArea2D(points);
  if (Math.abs(area) < GEOMETRY_EPSILON) return null;
  const ordered = area < 0 ? points.slice().reverse() : points;
  const indices = ordered.map((_, index) => index);
  const triangles = [];
  let guard = 0;
  const maxGuard = ordered.length * ordered.length * 2;

  while (indices.length > 3 && guard < maxGuard) {
    guard += 1;
    let clipped = false;
    for (let i = 0; i < indices.length; i += 1) {
      const ia = indices[(i - 1 + indices.length) % indices.length];
      const ib = indices[i];
      const ic = indices[(i + 1) % indices.length];
      const a = ordered[ia];
      const b = ordered[ib];
      const c = ordered[ic];
      if (cross2(sub2(b, a), sub2(c, b)) <= GEOMETRY_EPSILON) continue; // reflex or collinear
      let blocked = false;
      for (let j = 0; j < indices.length; j += 1) {
        const index = indices[j];
        if (index === ia || index === ib || index === ic) continue;
        if (pointInTriangle(ordered[index], a, b, c)) {
          blocked = true;
          break;
        }
      }
      if (blocked) continue;
      triangles.push([ia, ib, ic]);
      indices.splice(i, 1);
      clipped = true;
      break;
    }
    if (!clipped) break;
  }

  if (indices.length === 3) {
    const [ia, ib, ic] = indices;
    if (cross2(sub2(ordered[ib], ordered[ia]), sub2(ordered[ic], ordered[ib])) > GEOMETRY_EPSILON) {
      triangles.push([ia, ib, ic]);
    }
  }
  if (triangles.length !== ordered.length - 2) return null;
  return { vertices: ordered, triangles };
}

function faceNormal(a, b, c) {
  const ux = b[0] - a[0];
  const uy = b[1] - a[1];
  const uz = b[2] - a[2];
  const vx = c[0] - a[0];
  const vy = c[1] - a[1];
  const vz = c[2] - a[2];
  const nx = uy * vz - uz * vy;
  const ny = uz * vx - ux * vz;
  const nz = ux * vy - uy * vx;
  const length = Math.hypot(nx, ny, nz);
  if (!(length > 0)) return [0, 1, 0];
  return [nx / length, ny / length, nz / length];
}

/**
 * Extrude a closed 2D polygon (CAD coordinates) upward from elevation 0.
 * mode 'walls' builds the vertical side faces only. mode 'solid' adds bottom and
 * top caps (ear clipping) when the polygon is simple. height is in drawing units.
 * Returns { positions, normals, triangles, capped, outline } or null.
 */
export function extrudeClosedPolygon(vertices, options = {}) {
  const mode = options.mode === 'solid' ? 'solid' : (options.mode === 'walls' ? 'walls' : null);
  if (!mode) return null;
  const height = options.height === undefined ? DEFAULT_WALL_HEIGHT : Number(options.height);
  if (!Number.isFinite(height) || height <= 0) return null;

  const points = cleanPolygon(vertices);
  if (points.length < 3) return null;
  const area = polygonArea2D(points);
  if (Math.abs(area) < GEOMETRY_EPSILON) return null;
  const ordered = area < 0 ? points.slice().reverse() : points;

  const positions = [];
  const normals = [];
  let triangles = 0;
  const pushTriangle = (a, b, c) => {
    const normal = faceNormal(a, b, c);
    [a, b, c].forEach(point => {
      positions.push(point[0], point[1], point[2]);
      normals.push(normal[0], normal[1], normal[2]);
    });
    triangles += 1;
  };

  for (let i = 0; i < ordered.length; i += 1) {
    const j = (i + 1) % ordered.length;
    const baseA = toPoint3D(ordered[i], 0);
    const baseB = toPoint3D(ordered[j], 0);
    const topA = toPoint3D(ordered[i], height);
    const topB = toPoint3D(ordered[j], height);
    pushTriangle(baseA, baseB, topB);
    pushTriangle(baseA, topB, topA);
  }

  let capped = false;
  if (mode === 'solid') {
    const triangulation = triangulatePolygon(ordered);
    if (triangulation) {
      triangulation.triangles.forEach(([ia, ib, ic]) => {
        const a = triangulation.vertices[ia];
        const b = triangulation.vertices[ib];
        const c = triangulation.vertices[ic];
        pushTriangle(toPoint3D(a, height), toPoint3D(b, height), toPoint3D(c, height));
        pushTriangle(toPoint3D(a, 0), toPoint3D(c, 0), toPoint3D(b, 0));
      });
      capped = true;
    }
  }

  return {
    positions,
    normals,
    triangles,
    capped,
    outline: ordered.map(point => toPoint3D(point, height))
  };
}

function layerIncluded(drawing, layerName, layerMode, activeLayer) {
  const key = String(layerName || '').toLowerCase();
  if (layerMode === 'all') return true;
  if (layerMode === 'active') return key === String(activeLayer || '0').toLowerCase();
  const layer = (drawing.layers || []).find(entry => entry.name.toLowerCase() === key);
  return !layer || layer.visible !== false;
}

/**
 * Build the 3D scene description from a CAD drawing.
 * options: { layerMode: 'visible'|'all'|'active', activeLayer, extrusionMode: 'off'|'walls'|'solid',
 *            wallHeight, circleSegments, maxArcStepDegrees }
 */
export function buildScene3D(drawing, options = {}) {
  const layerMode = LAYER_MODES.includes(options.layerMode) ? options.layerMode : 'visible';
  const extrusionMode = EXTRUSION_MODES.includes(options.extrusionMode) ? options.extrusionMode : 'off';
  const wallHeight = Number.isFinite(options.wallHeight) && options.wallHeight > 0 ? options.wallHeight : 0;
  const circleSegments = Number.isInteger(options.circleSegments) ? options.circleSegments : DEFAULT_CIRCLE_SEGMENTS;
  const activeLayer = options.activeLayer || '0';

  const lines = [];
  const points = [];
  const extrusions = [];
  const visibleEntityIds = [];

  ((drawing && drawing.entities) || []).forEach(entity => {
    if (!layerIncluded(drawing, entity.layer, layerMode, activeLayer)) return;
    visibleEntityIds.push(entity.id);

    const marker = entityPoint3D(entity);
    if (marker) {
      points.push(marker);
      return;
    }

    const outline = entityOutline3D(entity, { circleSegments, maxArcStepDegrees: options.maxArcStepDegrees });
    if (!outline) return;
    lines.push(outline);

    if (extrusionMode !== 'off' && wallHeight > 0 && isClosedPolygon(entity)) {
      const extrusion = extrudeClosedPolygon(entity.vertices, {
        height: wallHeight,
        mode: extrusionMode === 'solid' ? 'solid' : 'walls'
      });
      if (extrusion) {
        extrusions.push({ entityId: entity.id, layer: entity.layer, ...extrusion });
      }
    }
  });

  return {
    lines,
    points,
    extrusions,
    visibleEntityIds,
    stats: {
      entities: visibleEntityIds.length,
      lines: lines.length,
      points: points.length,
      extrusions: extrusions.length,
      triangles: extrusions.reduce((sum, entry) => sum + entry.triangles, 0)
    },
    options: { layerMode, extrusionMode, wallHeight, circleSegments }
  };
}

/** World-space axis-aligned bounds of a 3D scene, or null when it is empty. */
export function sceneBounds3D(scene) {
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  const include = (x, y, z) => {
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return;
    minX = Math.min(minX, x); maxX = Math.max(maxX, x);
    minY = Math.min(minY, y); maxY = Math.max(maxY, y);
    minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z);
  };
  if (!scene) return null;
  scene.lines.forEach(line => line.points.forEach(point => include(point[0], point[1], point[2])));
  scene.points.forEach(entry => include(entry.position[0], entry.position[1], entry.position[2]));
  scene.extrusions.forEach(extrusion => {
    for (let i = 0; i + 2 < extrusion.positions.length; i += 3) {
      include(extrusion.positions[i], extrusion.positions[i + 1], extrusion.positions[i + 2]);
    }
  });
  if (!Number.isFinite(minX)) return null;
  const center = [(minX + maxX) / 2, (minY + maxY) / 2, (minZ + maxZ) / 2];
  const size = [maxX - minX, maxY - minY, maxZ - minZ];
  const radius = 0.5 * Math.hypot(size[0], size[1], size[2]);
  return {
    min: [minX, minY, minZ],
    max: [maxX, maxY, maxZ],
    center,
    size,
    radius: Math.max(radius, 1e-6)
  };
}

/** Camera placement that fits 3D bounds into the view. Pure numbers for tests. */
export function fitView3D(bounds, options = {}) {
  if (!bounds) return null;
  const aspect = Number.isFinite(options.aspect) && options.aspect > 0 ? options.aspect : 1;
  const fovDegrees = Number.isFinite(options.fovDegrees) && options.fovDegrees > 0 ? options.fovDegrees : 50;
  const radius = Math.max(bounds.radius, 1e-6);
  const direction = [1, 0.8, 1];
  const directionLength = Math.hypot(direction[0], direction[1], direction[2]);
  const unit = direction.map(value => value / directionLength);
  const target = [...bounds.center];
  const positionAt = distance => [
    target[0] + unit[0] * distance,
    target[1] + unit[1] * distance,
    target[2] + unit[2] * distance
  ];

  if (options.cameraType === 'orthographic') {
    const halfHeight = radius * 1.25;
    const distance = radius * 4;
    return {
      target,
      position: positionAt(distance),
      distance,
      halfHeight,
      halfWidth: halfHeight * aspect
    };
  }

  const verticalFov = (fovDegrees * Math.PI) / 180;
  const horizontalFov = 2 * Math.atan(Math.tan(verticalFov / 2) * aspect);
  const limitingFov = Math.min(verticalFov, horizontalFov);
  const distance = (radius / Math.sin(limitingFov / 2)) * 1.1;
  return {
    target,
    position: positionAt(distance),
    distance,
    fov: fovDegrees
  };
}

// Exported for callers that normalize arc angles when building future geometry.
export { normalizeDegrees };
