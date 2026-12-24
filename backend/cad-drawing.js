'use strict';
/**
 * CAD drawing document model.
 *
 * One drawing is a plain JSON document:
 *   { format, version, name, units, crs, layers, entities }
 *
 * Entities are CAD-native, so the editor and the DXF writer keep real circles, arcs and
 * polylines instead of only their sampled outlines:
 *   line      { id, type, layer, start: [x, y], end: [x, y] }
 *   polyline  { id, type, layer, vertices: [[x, y], ...], closed }
 *   circle    { id, type, layer, center: [x, y], radius }
 *   arc       { id, type, layer, center: [x, y], radius, startAngle, endAngle }  degrees, CCW
 *   point     { id, type, layer, position: [x, y] }
 *   text      { id, type, layer, position: [x, y], text, height }
 *
 * Geometry is stored in drawing units exactly as given. A CRS is kept only when the caller
 * names one: a DXF file does not carry a CRS, so an imported DXF has crs = null. Nothing here
 * guesses a zone, a unit or a datum.
 *
 * DXF import uses the existing parser (dxf.js). DXF export writes the entities and the layer
 * table (name, colour, visibility, line type) so a round trip keeps the drawing structure.
 */

const { parseDxf, dxfUnits, CIRCLE_SEGMENTS } = require('./dxf');

const DRAWING_FORMAT = 'sitetrackerpro.cad-drawing';
const DRAWING_VERSION = 1;
const MAX_NAME_LENGTH = 160;
const MAX_LAYER_NAME_LENGTH = 64;
const MAX_LAYERS = 200;
const MAX_ENTITIES = 20000;
const MAX_TEXT_LENGTH = 500;
const MAX_DOCUMENT_BYTES = 16 * 1024 * 1024;
const DEFAULT_TEXT_HEIGHT = 2.5;

// DXF $INSUNITS codes and the unit names stored on a drawing. Unknown codes stay unitless.
const UNITS_BY_INSUNITS = { 0: 'unitless', 1: 'in', 2: 'ft', 4: 'mm', 5: 'cm', 6: 'm' };
const INSUNITS_BY_UNIT = { unitless: 0, in: 1, ft: 2, mm: 4, cm: 5, m: 6 };
const LINE_TYPES = ['continuous', 'dashed', 'dotted'];
const ENTITY_TYPES = ['line', 'polyline', 'circle', 'arc', 'point', 'text'];

// Default colours for layers that arrive without one (DXF import). Layer 0 stays neutral.
const LAYER_COLORS = ['#00d4b8', '#4da3ff', '#ffb020', '#ff6b6b', '#a78bfa', '#34d399', '#f472b6', '#94a3b8'];
const DEFAULT_LAYER_COLOR = '#e2e8f0';

// Basic AutoCAD Colour Index values, used together with a true-colour (420) group.
const ACI_COLORS = [
  [1, 255, 0, 0], [2, 255, 255, 0], [3, 0, 255, 0], [4, 0, 255, 255],
  [5, 0, 0, 255], [6, 255, 0, 255], [7, 255, 255, 255], [8, 128, 128, 128], [9, 192, 192, 192]
];

class CadDrawingError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.name = 'CadDrawingError';
    this.status = status;
  }
}

function fail(message, status) {
  throw new CadDrawingError(message, status);
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function round(value, places) {
  const factor = 10 ** places;
  const result = Math.round(value * factor) / factor;
  return Object.is(result, -0) ? 0 : result;
}

function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

function cleanPoint(value, label) {
  if (!Array.isArray(value) || value.length !== 2 || !isFiniteNumber(value[0]) || !isFiniteNumber(value[1])) {
    fail(`${label} must be [x, y] with two finite numbers.`);
  }
  return [value[0], value[1]];
}

function cleanPositive(value, label) {
  if (!isFiniteNumber(value) || value <= 0) fail(`${label} must be a number greater than 0.`);
  return value;
}

function cleanAngle(value, label) {
  if (!isFiniteNumber(value)) fail(`${label} must be a finite number of degrees.`);
  return value;
}

function cleanName(value, fallbackName) {
  const name = String(value === undefined || value === null ? (fallbackName || '') : value).trim();
  if (!name) fail('A drawing name is required.');
  if (name.length > MAX_NAME_LENGTH) fail(`The drawing name can have at most ${MAX_NAME_LENGTH} characters.`);
  return name;
}

function cleanLayerName(value) {
  const name = String(value === undefined || value === null ? '' : value)
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return (name || '0').slice(0, MAX_LAYER_NAME_LENGTH);
}

function cleanColor(value, fallback) {
  const color = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return /^#[0-9a-f]{6}$/.test(color) ? color : fallback;
}

function cleanUnits(value, fallback = 'unitless') {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(INSUNITS_BY_UNIT, value)
    ? value
    : fallback;
}

// null means "local drawing coordinates". A named CRS is kept; nothing is inferred.
function cleanCrs(value) {
  if (value === undefined || value === null || value === '') return null;
  const crs = String(value).trim().toUpperCase();
  if (!/^EPSG:\d{4,6}$/.test(crs)) {
    fail('crs must be an EPSG code such as EPSG:32637, or null for local coordinates.');
  }
  return crs;
}

function defaultLayerColor(index) {
  if (index === 0) return DEFAULT_LAYER_COLOR;
  return LAYER_COLORS[(index - 1) % LAYER_COLORS.length];
}

/**
 * Build the layer list. Layer "0" always exists (as in AutoCAD). Every layer an entity uses is
 * added when it is missing. Names are unique without regard to case.
 */
function normalizeLayers(inputLayers, entityLayerNames) {
  if (inputLayers !== undefined && inputLayers !== null && !Array.isArray(inputLayers)) {
    fail('layers must be an array.');
  }
  const layers = [];
  const byKey = new Map();

  const add = (raw, label) => {
    if (raw !== undefined && raw !== null && !isPlainObject(raw)) fail(`${label} must be an object.`);
    const source = raw || {};
    const name = cleanLayerName(source.name);
    const key = name.toLowerCase();
    if (byKey.has(key)) return null;
    if (layers.length >= MAX_LAYERS) fail(`A drawing can hold at most ${MAX_LAYERS} layers.`);
    const lineType = typeof source.lineType === 'string' && LINE_TYPES.includes(source.lineType.trim().toLowerCase())
      ? source.lineType.trim().toLowerCase()
      : 'continuous';
    const layer = {
      name,
      color: cleanColor(source.color, defaultLayerColor(layers.length)),
      visible: source.visible === undefined ? true : Boolean(source.visible),
      locked: source.locked === undefined ? false : Boolean(source.locked),
      lineType
    };
    layers.push(layer);
    byKey.set(key, layer);
    return layer;
  };

  add({ name: '0' }, 'layer 0');
  (inputLayers || []).forEach((raw, index) => add(raw, `layers[${index}]`));
  (entityLayerNames || []).forEach(name => add({ name }, 'entity layer'));
  return { layers, byKey };
}

function normalizeEntities(input, layersByKey) {
  if (input === undefined || input === null) return [];
  if (!Array.isArray(input)) fail('entities must be an array.');
  if (input.length > MAX_ENTITIES) {
    fail(`A drawing can hold at most ${MAX_ENTITIES} entities.`, 413);
  }

  const seenIds = new Set();
  return input.map((raw, index) => {
    const label = `entities[${index}]`;
    if (!isPlainObject(raw)) fail(`${label} must be an object.`);
    const type = String(raw.type || '').trim().toLowerCase();
    if (!ENTITY_TYPES.includes(type)) fail(`${label}.type must be one of ${ENTITY_TYPES.join(', ')}.`);

    const layer = cleanLayerName(raw.layer);
    if (!layersByKey.has(layer.toLowerCase())) fail(`${label}.layer "${layer}" is not in the layer list.`);

    let id = raw.id === undefined || raw.id === null ? '' : String(raw.id).trim().slice(0, 64);
    if (!id) {
      let next = index + 1;
      while (seenIds.has(`e${next}`)) next += 1;
      id = `e${next}`;
    }
    if (seenIds.has(id)) fail(`${label}.id "${id}" is used more than once.`);
    seenIds.add(id);

    const base = { id, type, layer };
    switch (type) {
      case 'line':
        return { ...base, start: cleanPoint(raw.start, `${label}.start`), end: cleanPoint(raw.end, `${label}.end`) };

      case 'polyline': {
        if (!Array.isArray(raw.vertices) || raw.vertices.length < 2) {
          fail(`${label}.vertices must hold at least two points.`);
        }
        const vertices = raw.vertices.map((point, vertexIndex) => cleanPoint(point, `${label}.vertices[${vertexIndex}]`));
        return { ...base, vertices, closed: Boolean(raw.closed) };
      }

      case 'circle':
        return {
          ...base,
          center: cleanPoint(raw.center, `${label}.center`),
          radius: cleanPositive(raw.radius, `${label}.radius`)
        };

      case 'arc': {
        const startAngle = ((cleanAngle(raw.startAngle, `${label}.startAngle`) % 360) + 360) % 360;
        const endRaw = ((cleanAngle(raw.endAngle, `${label}.endAngle`) % 360) + 360) % 360;
        const sweep = ((endRaw - startAngle) % 360 + 360) % 360;
        if (sweep === 0) fail(`${label} must sweep more than 0 degrees.`);
        return {
          ...base,
          center: cleanPoint(raw.center, `${label}.center`),
          radius: cleanPositive(raw.radius, `${label}.radius`),
          startAngle,
          endAngle: startAngle + sweep
        };
      }

      case 'point':
        return { ...base, position: cleanPoint(raw.position, `${label}.position`) };

      case 'text': {
        const text = String(raw.text === undefined || raw.text === null ? '' : raw.text)
          .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ')
          .trim();
        if (!text) fail(`${label}.text is required.`);
        if (text.length > MAX_TEXT_LENGTH) fail(`${label}.text can have at most ${MAX_TEXT_LENGTH} characters.`);
        const height = raw.height === undefined || raw.height === null
          ? DEFAULT_TEXT_HEIGHT
          : cleanPositive(raw.height, `${label}.height`);
        return { ...base, position: cleanPoint(raw.position, `${label}.position`), text, height };
      }

      default:
        return fail(`${label}.type is not supported.`);
    }
  });
}

/** Validate and normalise a drawing document. Throws CadDrawingError (status 400/413) on bad data. */
function normalizeDrawing(input) {
  if (!isPlainObject(input)) fail('The drawing must be an object.');
  if (input.format !== undefined && input.format !== DRAWING_FORMAT) {
    fail('Unsupported drawing format.');
  }
  if (input.version !== undefined) {
    const version = Number(input.version);
    if (!Number.isFinite(version) || version < 1) fail('Unsupported drawing version.');
    if (version > DRAWING_VERSION) fail('This drawing needs a newer version of SiteTrackerPro.');
  }
  if (input.entities !== undefined && input.entities !== null && !Array.isArray(input.entities)) {
    fail('entities must be an array.');
  }

  const entityLayerNames = (input.entities || [])
    .map(entity => (isPlainObject(entity) && typeof entity.layer === 'string' ? cleanLayerName(entity.layer) : null))
    .filter(Boolean);
  // An entity on a layer that is not listed gets that layer added, so the layer list always
  // matches the entities. Explicit layers keep their order and style.
  const { layers, byKey } = normalizeLayers(input.layers, entityLayerNames);
  const entities = normalizeEntities(input.entities, byKey);

  const drawing = {
    format: DRAWING_FORMAT,
    version: DRAWING_VERSION,
    name: cleanName(input.name),
    units: cleanUnits(input.units),
    crs: cleanCrs(input.crs),
    layers,
    entities
  };

  if (Buffer.byteLength(JSON.stringify(drawing), 'utf8') > MAX_DOCUMENT_BYTES) {
    fail('The drawing is larger than 16 MB.', 413);
  }
  return drawing;
}

// --------------------------------------------------------------------------- DXF import

function samePoint(a, b) {
  return a[0] === b[0] && a[1] === b[1];
}

// Fit a circle to the sampled ring the DXF reader returns for a CIRCLE entity. The samples are
// equally spaced, so the mean of the points is the centre and the mean distance is the radius.
function circleFromRing(ring) {
  const points = (ring || []).slice();
  if (points.length > 1 && samePoint(points[0], points[points.length - 1])) points.pop();
  if (points.length < 3) return null;
  let cx = 0;
  let cy = 0;
  points.forEach(([x, y]) => { cx += x; cy += y; });
  cx /= points.length;
  cy /= points.length;
  let radius = 0;
  points.forEach(([x, y]) => { radius += Math.hypot(x - cx, y - cy); });
  radius /= points.length;
  if (!Number.isFinite(cx) || !Number.isFinite(cy) || !(radius > 0) || !Number.isFinite(radius)) return null;
  return { center: [round(cx, 9), round(cy, 9)], radius: round(radius, 9) };
}

// Fit a circle through three sampled points of an ARC (first, middle, last). This recovers the
// centre, radius and CCW angles from the geometry the parser returned; nothing is assumed.
function arcFromPoints(points) {
  if (!Array.isArray(points) || points.length < 3) return null;
  const a = points[0];
  const b = points[Math.floor(points.length / 2)];
  const c = points[points.length - 1];
  const d = 2 * (a[0] * (b[1] - c[1]) + b[0] * (c[1] - a[1]) + c[0] * (a[1] - b[1]));
  if (Math.abs(d) < 1e-12) return null;
  const a2 = a[0] * a[0] + a[1] * a[1];
  const b2 = b[0] * b[0] + b[1] * b[1];
  const c2 = c[0] * c[0] + c[1] * c[1];
  const cx = (a2 * (b[1] - c[1]) + b2 * (c[1] - a[1]) + c2 * (a[1] - b[1])) / d;
  const cy = (a2 * (c[0] - b[0]) + b2 * (a[0] - c[0]) + c2 * (b[0] - a[0])) / d;
  const radius = Math.hypot(a[0] - cx, a[1] - cy);
  if (![cx, cy, radius].every(Number.isFinite) || !(radius > 0)) return null;

  const degrees = ([x, y]) => ((Math.atan2(y - cy, x - cx) * 180 / Math.PI) % 360 + 360) % 360;
  const ccw = (from, to) => ((to - from) % 360 + 360) % 360;
  let start = degrees(a);
  let end = degrees(c);
  const mid = degrees(b);
  let sweep = ccw(start, end);
  // The parser emits arcs counter-clockwise from the start angle to the end angle. If the
  // sampled middle point falls outside that sweep, walk the other way.
  if (ccw(start, mid) > sweep + 1e-6) {
    const swap = start;
    start = end;
    end = swap;
    sweep = ccw(start, end);
  }
  if (!(sweep > 0)) return null;
  return {
    center: [round(cx, 9), round(cy, 9)],
    radius: round(radius, 9),
    startAngle: round(start, 6),
    endAngle: round(start + sweep, 6)
  };
}

function polylineFromPoints(points, closed, layer) {
  const vertices = (points || [])
    .filter(point => Array.isArray(point) && point.length >= 2 && isFiniteNumber(point[0]) && isFiniteNumber(point[1]))
    .map(point => [point[0], point[1]]);
  if (closed) {
    while (vertices.length > 1 && samePoint(vertices[0], vertices[vertices.length - 1])) vertices.pop();
  }
  if (vertices.length < 2) return null;
  return { type: 'polyline', layer, vertices, closed: Boolean(closed) };
}

function entityFromFeature(feature) {
  const geometry = feature && feature.geometry;
  if (!geometry) return null;
  const properties = (feature && feature.properties) || {};
  const layer = cleanLayerName(properties.layer);
  const entityType = String(properties.entity || '').trim().toUpperCase();

  if (geometry.type === 'Point') {
    const position = cleanPoint(geometry.coordinates, 'point');
    const hasText = entityType === 'TEXT' || entityType === 'MTEXT' || typeof properties.text === 'string';
    if (hasText) {
      const text = String(properties.text === undefined || properties.text === null ? '' : properties.text)
        .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ')
        .trim()
        .slice(0, MAX_TEXT_LENGTH);
      if (text) {
        const rawHeight = Number(properties.textHeight);
        const height = Number.isFinite(rawHeight) && rawHeight > 0 ? rawHeight : DEFAULT_TEXT_HEIGHT;
        return { type: 'text', layer, position, text, height };
      }
    }
    return { type: 'point', layer, position };
  }

  if (geometry.type === 'LineString') {
    const points = geometry.coordinates || [];
    if (entityType === 'ARC') {
      const arc = arcFromPoints(points);
      if (arc) return { type: 'arc', layer, ...arc };
    }
    if (entityType === 'LINE' && points.length >= 2) {
      return {
        type: 'line',
        layer,
        start: cleanPoint(points[0], 'line start'),
        end: cleanPoint(points[1], 'line end')
      };
    }
    return polylineFromPoints(points, false, layer);
  }

  if (geometry.type === 'Polygon') {
    const ring = (geometry.coordinates || [])[0];
    if (entityType === 'CIRCLE') {
      const circle = circleFromRing(ring);
      if (circle) return { type: 'circle', layer, ...circle };
    }
    return polylineFromPoints(ring, true, layer);
  }

  return null;
}

/**
 * Import DXF text with the existing parser and return a native drawing.
 * The DXF units come from $INSUNITS. The CRS is kept only when the caller names one.
 */
function drawingFromDxf(text, options = {}) {
  const source = String(text === undefined || text === null ? '' : text);
  if (!source.trim()) fail('The DXF file is empty.');
  const parsed = parseDxf(source);
  if (!parsed.entityCount) fail('The DXF file has no supported entities to import.', 422);

  const entities = [];
  parsed.featureCollection.features.forEach(feature => {
    try {
      const entity = entityFromFeature(feature);
      if (entity) entities.push(entity);
    } catch (err) {
      // A single malformed feature must not hide a valid drawing; it is skipped.
      if (!(err instanceof CadDrawingError)) throw err;
    }
  });
  if (!entities.length) fail('The DXF file has no supported entities to import.', 422);

  const fallbackName = options.fallbackName || 'Imported DXF';
  const name = String(options.name === undefined || options.name === null ? '' : options.name).trim() || fallbackName;
  const units = UNITS_BY_INSUNITS[dxfUnits(source)] || 'unitless';

  return normalizeDrawing({
    format: DRAWING_FORMAT,
    name,
    units,
    crs: options.crs === undefined ? null : options.crs,
    layers: parsed.layers.map(layerName => ({ name: layerName })),
    entities
  });
}

// --------------------------------------------------------------------------- DXF export

function aciForColor(hex) {
  const red = parseInt(hex.slice(1, 3), 16);
  const green = parseInt(hex.slice(3, 5), 16);
  const blue = parseInt(hex.slice(5, 7), 16);
  let best = ACI_COLORS[0];
  let bestDistance = Infinity;
  ACI_COLORS.forEach(entry => {
    const distance = (entry[1] - red) ** 2 + (entry[2] - green) ** 2 + (entry[3] - blue) ** 2;
    if (distance < bestDistance) { best = entry; bestDistance = distance; }
  });
  return best[0];
}

function dxfText(value) {
  return String(value === undefined || value === null ? '' : value).replace(/[\r\n]+/g, ' ').trim();
}

function entityBounds(entity) {
  switch (entity.type) {
    case 'line':
      return [entity.start, entity.end];
    case 'polyline':
      return entity.vertices;
    case 'circle':
    case 'arc':
      return [
        [entity.center[0] - entity.radius, entity.center[1] - entity.radius],
        [entity.center[0] + entity.radius, entity.center[1] + entity.radius]
      ];
    case 'point':
    case 'text':
      return [entity.position];
    default:
      return [];
  }
}

/** Write a native drawing as an ASCII DXF (AC1015) with its layer table and entities. */
function drawingToDxf(input) {
  const drawing = normalizeDrawing(input);
  const pair = (code, value) => `${code}\n${value}\n`;
  const number = value => {
    const rounded = round(Number(value), 6);
    return String(rounded);
  };

  const points = [];
  drawing.entities.forEach(entity => points.push(...entityBounds(entity)));
  const xs = points.map(point => point[0]);
  const ys = points.map(point => point[1]);
  const minX = xs.length ? Math.min(...xs) : 0;
  const minY = ys.length ? Math.min(...ys) : 0;
  const maxX = xs.length ? Math.max(...xs) : 0;
  const maxY = ys.length ? Math.max(...ys) : 0;

  const header = [
    pair(0, 'SECTION') + pair(2, 'HEADER'),
    pair(9, '$ACADVER') + pair(1, 'AC1015'),
    pair(9, '$INSUNITS') + pair(70, INSUNITS_BY_UNIT[drawing.units] || 0),
    pair(9, '$EXTMIN') + pair(10, number(minX)) + pair(20, number(minY)) + pair(30, '0'),
    pair(9, '$EXTMAX') + pair(10, number(maxX)) + pair(20, number(maxY)) + pair(30, '0'),
    pair(0, 'ENDSEC')
  ].join('');

  const lineTypes = [
    pair(0, 'LTYPE') + pair(2, 'CONTINUOUS') + pair(70, 0) + pair(3, 'Solid line') + pair(72, 65) + pair(73, 0) + pair(40, '0.0'),
    pair(0, 'LTYPE') + pair(2, 'DASHED') + pair(70, 0) + pair(3, 'Dashed __ __ __') + pair(72, 65) + pair(73, 2) + pair(40, '0.75') + pair(49, '0.5') + pair(49, '-0.25'),
    pair(0, 'LTYPE') + pair(2, 'DOTTED') + pair(70, 0) + pair(3, 'Dotted . . .') + pair(72, 65) + pair(73, 2) + pair(40, '0.5') + pair(49, '0.25') + pair(49, '-0.25')
  ].join('');

  const layerRows = drawing.layers.map(layer => {
    const aci = aciForColor(layer.color);
    return pair(0, 'LAYER')
      + pair(2, layer.name)
      + pair(70, layer.locked ? 4 : 0)
      + pair(62, layer.visible ? aci : -aci)
      + pair(420, parseInt(layer.color.slice(1), 16))
      + pair(6, layer.lineType.toUpperCase());
  }).join('');

  const tables = pair(0, 'SECTION') + pair(2, 'TABLES')
    + pair(0, 'TABLE') + pair(2, 'LTYPE') + pair(70, 3) + lineTypes + pair(0, 'ENDTAB')
    + pair(0, 'TABLE') + pair(2, 'LAYER') + pair(70, drawing.layers.length) + layerRows + pair(0, 'ENDTAB')
    + pair(0, 'ENDSEC');

  let handle = 0x100;
  const nextHandle = () => (handle++).toString(16).toUpperCase();
  const head = (entity, name, subclass) => pair(0, name) + pair(5, nextHandle()) + pair(100, 'AcDbEntity') + pair(8, entity.layer) + pair(100, subclass);

  const body = drawing.entities.map(entity => {
    switch (entity.type) {
      case 'line':
        return head(entity, 'LINE', 'AcDbLine')
          + pair(10, number(entity.start[0])) + pair(20, number(entity.start[1])) + pair(30, '0')
          + pair(11, number(entity.end[0])) + pair(21, number(entity.end[1])) + pair(31, '0');

      case 'polyline':
        return head(entity, 'LWPOLYLINE', 'AcDbPolyline')
          + pair(90, entity.vertices.length)
          + pair(70, entity.closed ? 1 : 0)
          + entity.vertices.map(([x, y]) => pair(10, number(x)) + pair(20, number(y))).join('');

      case 'circle':
        return head(entity, 'CIRCLE', 'AcDbCircle')
          + pair(10, number(entity.center[0])) + pair(20, number(entity.center[1])) + pair(30, '0')
          + pair(40, number(entity.radius));

      case 'arc':
        return head(entity, 'ARC', 'AcDbCircle')
          + pair(10, number(entity.center[0])) + pair(20, number(entity.center[1])) + pair(30, '0')
          + pair(40, number(entity.radius))
          + pair(100, 'AcDbArc')
          + pair(50, number(entity.startAngle)) + pair(51, number(entity.endAngle));

      case 'point':
        return head(entity, 'POINT', 'AcDbPoint')
          + pair(10, number(entity.position[0])) + pair(20, number(entity.position[1])) + pair(30, '0');

      case 'text':
        return head(entity, 'TEXT', 'AcDbText')
          + pair(10, number(entity.position[0])) + pair(20, number(entity.position[1])) + pair(30, '0')
          + pair(40, number(entity.height))
          + pair(1, dxfText(entity.text));

      default:
        return '';
    }
  }).join('');

  const entities = pair(0, 'SECTION') + pair(2, 'ENTITIES') + body + pair(0, 'ENDSEC');
  const trailer = pair(999, `SiteTrackerPro CAD drawing | units ${drawing.units} | CRS ${drawing.crs || 'local (not set)'} | ${drawing.entities.length} entities`);
  return `${trailer}${header}${tables}${entities}${pair(0, 'EOF')}`;
}

// --------------------------------------------------------------------------- Native file (.stproj)

/** Native drawing file text (JSON). Keeps layers, entities, units and CRS. */
function serializeStproj(input) {
  return JSON.stringify(normalizeDrawing(input), null, 2) + '\n';
}

/** Open a native drawing file. Throws CadDrawingError on bad content. */
function parseStproj(text, options = {}) {
  let parsed;
  try {
    parsed = JSON.parse(String(text === undefined || text === null ? '' : text));
  } catch (err) {
    fail('The drawing file is not valid JSON.');
  }
  if (!isPlainObject(parsed)) fail('The drawing file is not a CAD drawing.');
  if (parsed.format !== undefined && parsed.format !== DRAWING_FORMAT) fail('Unsupported drawing file format.');
  const name = options.name !== undefined && options.name !== null && String(options.name).trim()
    ? options.name
    : parsed.name;
  return normalizeDrawing({ ...parsed, name });
}

module.exports = {
  CadDrawingError,
  DRAWING_FORMAT,
  DRAWING_VERSION,
  MAX_NAME_LENGTH,
  MAX_LAYERS,
  MAX_ENTITIES,
  MAX_DOCUMENT_BYTES,
  normalizeDrawing,
  drawingFromDxf,
  drawingToDxf,
  serializeStproj,
  parseStproj
};
