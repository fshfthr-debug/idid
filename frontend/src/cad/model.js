// CAD drawing document model.
//
// The document shape is the same one the backend stores and exports:
//   { format, version, name, units, crs, layers, entities }
//
// Entities (identical to backend/cad-drawing.js):
//   line      { id, type, layer, start: [x, y], end: [x, y] }
//   polyline  { id, type, layer, vertices: [[x, y], ...], closed }
//   circle    { id, type, layer, center: [x, y], radius }
//   arc       { id, type, layer, center: [x, y], radius, startAngle, endAngle }  degrees, CCW
//   point     { id, type, layer, position: [x, y] }
//   text      { id, type, layer, position: [x, y], text, height }
//
// Every function is pure: it returns a new drawing and never changes the input.
// Nothing here guesses a unit or a CRS. A drawing keeps what the caller gives it.

export const DRAWING_FORMAT = 'sitetrackerpro.cad-drawing';
export const DRAWING_VERSION = 1;

export const MAX_NAME_LENGTH = 160;
export const MAX_LAYER_NAME_LENGTH = 64;
export const MAX_LAYERS = 200;
export const MAX_ENTITIES = 20000;
export const MAX_TEXT_LENGTH = 500;
export const DEFAULT_TEXT_HEIGHT = 2.5;

export const DRAWING_UNITS = ['unitless', 'in', 'ft', 'mm', 'cm', 'm'];
export const UNIT_LABELS = {
  unitless: 'Unitless',
  in: 'Inches',
  ft: 'Feet',
  mm: 'Millimetres',
  cm: 'Centimetres',
  m: 'Metres'
};
export const LINE_TYPES = ['continuous', 'dashed', 'dotted'];
export const LINE_TYPE_LABELS = {
  continuous: 'Continuous',
  dashed: 'Dashed',
  dotted: 'Dotted'
};
export const ENTITY_TYPES = ['line', 'polyline', 'circle', 'arc', 'point', 'text'];
export const ENTITY_TYPE_LABELS = {
  line: 'Line',
  polyline: 'Polyline',
  circle: 'Circle',
  arc: 'Arc',
  point: 'Point',
  text: 'Text'
};

export const LAYER_COLORS = ['#00d4b8', '#4da3ff', '#ffb020', '#ff6b6b', '#a78bfa', '#34d399', '#f472b6', '#94a3b8'];
export const DEFAULT_LAYER_COLOR = '#e2e8f0';
export const DEFAULT_LAYER_NAME = '0';

export class CadModelError extends Error {
  constructor(message) {
    super(message);
    this.name = 'CadModelError';
  }
}

function fail(message) {
  throw new CadModelError(message);
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

export function normalizeLayerName(value) {
  const name = String(value === undefined || value === null ? '' : value)
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return (name || DEFAULT_LAYER_NAME).slice(0, MAX_LAYER_NAME_LENGTH);
}

function cleanColor(value, fallback) {
  const color = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return /^#[0-9a-f]{6}$/.test(color) ? color : fallback;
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

function cleanName(value) {
  const name = String(value === undefined || value === null ? '' : value).trim();
  if (!name) fail('A drawing name is required.');
  if (name.length > MAX_NAME_LENGTH) fail(`The drawing name can have at most ${MAX_NAME_LENGTH} characters.`);
  return name;
}

function cleanUnits(value, fallback = 'unitless') {
  return typeof value === 'string' && DRAWING_UNITS.includes(value) ? value : fallback;
}

// null means "local drawing coordinates". A named CRS is kept as given. Nothing is inferred.
function cleanCrs(value) {
  if (value === undefined || value === null || value === '') return null;
  const crs = String(value).trim().toUpperCase();
  if (!/^EPSG:\d{4,6}$/.test(crs)) {
    fail('crs must be an EPSG code such as EPSG:32637, or null for local coordinates.');
  }
  return crs;
}

export function defaultLayerColor(index) {
  if (index === 0) return DEFAULT_LAYER_COLOR;
  return LAYER_COLORS[(index - 1) % LAYER_COLORS.length];
}

function normalizeLayer(raw, index) {
  if (raw !== undefined && raw !== null && !isPlainObject(raw)) fail('A layer must be an object.');
  const source = raw || {};
  const lineType = typeof source.lineType === 'string' && LINE_TYPES.includes(source.lineType.trim().toLowerCase())
    ? source.lineType.trim().toLowerCase()
    : 'continuous';
  return {
    name: normalizeLayerName(source.name),
    color: cleanColor(source.color, defaultLayerColor(index)),
    visible: source.visible === undefined ? true : Boolean(source.visible),
    locked: source.locked === undefined ? false : Boolean(source.locked),
    lineType
  };
}

/** Normalise one entity. Does not check layer existence or id uniqueness. */
export function normalizeEntity(raw) {
  if (!isPlainObject(raw)) fail('An entity must be an object.');
  const type = String(raw.type || '').trim().toLowerCase();
  if (!ENTITY_TYPES.includes(type)) fail(`Entity type must be one of ${ENTITY_TYPES.join(', ')}.`);
  const layer = normalizeLayerName(raw.layer);
  const id = raw.id === undefined || raw.id === null ? '' : String(raw.id).trim().slice(0, 64);
  const base = { id, type, layer };

  switch (type) {
    case 'line':
      return { ...base, start: cleanPoint(raw.start, 'Line start'), end: cleanPoint(raw.end, 'Line end') };

    case 'polyline': {
      if (!Array.isArray(raw.vertices) || raw.vertices.length < 2) {
        fail('A polyline needs at least two points.');
      }
      return {
        ...base,
        vertices: raw.vertices.map((point, index) => cleanPoint(point, `Polyline point ${index + 1}`)),
        closed: Boolean(raw.closed)
      };
    }

    case 'circle':
      return {
        ...base,
        center: cleanPoint(raw.center, 'Circle center'),
        radius: cleanPositive(raw.radius, 'Circle radius')
      };

    case 'arc': {
      const start = ((cleanAngle(raw.startAngle, 'Arc start angle') % 360) + 360) % 360;
      const endRaw = ((cleanAngle(raw.endAngle, 'Arc end angle') % 360) + 360) % 360;
      const sweep = ((endRaw - start) % 360 + 360) % 360;
      if (sweep === 0) fail('An arc must sweep more than 0 degrees.');
      return {
        ...base,
        center: cleanPoint(raw.center, 'Arc center'),
        radius: cleanPositive(raw.radius, 'Arc radius'),
        startAngle: start,
        endAngle: start + sweep
      };
    }

    case 'point':
      return { ...base, position: cleanPoint(raw.position, 'Point position') };

    case 'text': {
      const text = String(raw.text === undefined || raw.text === null ? '' : raw.text)
        // eslint-disable-next-line no-control-regex
        .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ')
        .trim();
      if (!text) fail('Text is required.');
      if (text.length > MAX_TEXT_LENGTH) fail(`Text can have at most ${MAX_TEXT_LENGTH} characters.`);
      const height = raw.height === undefined || raw.height === null
        ? DEFAULT_TEXT_HEIGHT
        : cleanPositive(raw.height, 'Text height');
      return { ...base, position: cleanPoint(raw.position, 'Text position'), text, height };
    }

    default:
      return fail('Entity type is not supported.');
  }
}

/** Build an empty drawing with layer "0". */
export function createDrawing(options = {}) {
  return {
    format: DRAWING_FORMAT,
    version: DRAWING_VERSION,
    name: cleanName(options.name === undefined ? 'Untitled drawing' : options.name),
    units: cleanUnits(options.units),
    crs: cleanCrs(options.crs),
    layers: [{ name: DEFAULT_LAYER_NAME, color: DEFAULT_LAYER_COLOR, visible: true, locked: false, lineType: 'continuous' }],
    entities: []
  };
}

/**
 * Validate and normalise a drawing document (for example one loaded from the server).
 * Throws CadModelError when the data is not a valid drawing.
 */
export function normalizeDrawing(input) {
  if (!isPlainObject(input)) fail('The drawing must be an object.');
  if (input.format !== undefined && input.format !== DRAWING_FORMAT) fail('Unsupported drawing format.');
  if (input.version !== undefined) {
    const version = Number(input.version);
    if (!Number.isFinite(version) || version < 1) fail('Unsupported drawing version.');
    if (version > DRAWING_VERSION) fail('This drawing needs a newer version of SiteTrackerPro.');
  }
  if (input.entities !== undefined && input.entities !== null && !Array.isArray(input.entities)) {
    fail('Entities must be an array.');
  }
  const rawEntities = input.entities || [];
  if (rawEntities.length > MAX_ENTITIES) fail(`A drawing can hold at most ${MAX_ENTITIES} entities.`);

  // Layer 0 always exists. Every layer named by an entity is added when missing.
  const layers = [];
  const byKey = new Map();
  const pushLayer = raw => {
    const layer = normalizeLayer(raw, layers.length);
    const key = layer.name.toLowerCase();
    if (byKey.has(key)) return;
    if (layers.length >= MAX_LAYERS) fail(`A drawing can hold at most ${MAX_LAYERS} layers.`);
    layers.push(layer);
    byKey.set(key, layer);
  };
  pushLayer({ name: DEFAULT_LAYER_NAME });
  if (input.layers !== undefined && input.layers !== null && !Array.isArray(input.layers)) fail('Layers must be an array.');
  (input.layers || []).forEach(pushLayer);
  rawEntities.forEach(entity => {
    if (isPlainObject(entity) && typeof entity.layer === 'string') pushLayer({ name: entity.layer });
  });

  const seenIds = new Set();
  const entities = rawEntities.map((raw, index) => {
    if (!isPlainObject(raw)) fail(`Entity ${index + 1} must be an object.`);
    const entity = normalizeEntity(raw);
    if (!byKey.has(entity.layer.toLowerCase())) fail(`Layer "${entity.layer}" is not in the layer list.`);
    if (!entity.id) {
      let next = index + 1;
      while (seenIds.has(`e${next}`)) next += 1;
      entity.id = `e${next}`;
    }
    if (seenIds.has(entity.id)) fail(`Entity id "${entity.id}" is used more than once.`);
    seenIds.add(entity.id);
    return entity;
  });

  return {
    format: DRAWING_FORMAT,
    version: DRAWING_VERSION,
    name: cleanName(input.name),
    units: cleanUnits(input.units),
    crs: cleanCrs(input.crs),
    layers,
    entities
  };
}

export function cloneDrawing(drawing) {
  return JSON.parse(JSON.stringify(drawing));
}

export function layerByName(drawing, name) {
  const key = normalizeLayerName(name).toLowerCase();
  return drawing.layers.find(layer => layer.name.toLowerCase() === key);
}

export function isLayerVisible(drawing, name) {
  const layer = layerByName(drawing, name);
  return layer ? layer.visible : true;
}

export function isLayerLocked(drawing, name) {
  const layer = layerByName(drawing, name);
  return layer ? layer.locked : false;
}

export function isEntityEditable(drawing, entity) {
  return Boolean(entity) && isLayerVisible(drawing, entity.layer) && !isLayerLocked(drawing, entity.layer);
}

export function getEntity(drawing, id) {
  return drawing.entities.find(entity => entity.id === id) || null;
}

/** Add a layer. The name must be new (layers are unique without regard to case). */
export function addLayer(drawing, raw) {
  const layer = normalizeLayer(raw, drawing.layers.length);
  if (layerByName(drawing, layer.name)) fail(`Layer "${layer.name}" already exists.`);
  if (drawing.layers.length >= MAX_LAYERS) fail(`A drawing can hold at most ${MAX_LAYERS} layers.`);
  return { ...drawing, layers: [...drawing.layers, layer] };
}

/** Change a layer. A rename also moves the entities that use the layer. */
export function updateLayer(drawing, name, changes = {}) {
  const layer = layerByName(drawing, name);
  if (!layer) fail(`Layer "${name}" was not found.`);
  if (!isPlainObject(changes)) fail('Layer changes must be an object.');
  const nextName = changes.name === undefined ? layer.name : normalizeLayerName(changes.name);
  if (layer.name === DEFAULT_LAYER_NAME && nextName !== DEFAULT_LAYER_NAME) {
    fail('Layer 0 cannot be renamed.');
  }
  const existing = layerByName(drawing, nextName);
  if (nextName.toLowerCase() !== layer.name.toLowerCase() && existing) {
    fail(`Layer "${nextName}" already exists.`);
  }
  const index = drawing.layers.findIndex(entry => entry === layer);
  const next = normalizeLayer({ ...layer, ...changes, name: nextName }, index);
  const renamed = next.name !== layer.name;
  const layers = drawing.layers.map(entry => (entry === layer ? next : entry));
  const entities = renamed
    ? drawing.entities.map(entity => (
      entity.layer.toLowerCase() === layer.name.toLowerCase() ? { ...entity, layer: next.name } : entity
    ))
    : drawing.entities;
  return { ...drawing, layers, entities };
}

/**
 * Delete a layer. Layer 0 cannot be deleted. A layer that holds entities needs
 * moveEntitiesTo: the name of another layer that takes those entities.
 */
export function deleteLayer(drawing, name, options = {}) {
  const layer = layerByName(drawing, name);
  if (!layer) fail(`Layer "${name}" was not found.`);
  if (layer.name === DEFAULT_LAYER_NAME) fail('Layer 0 cannot be deleted.');
  const users = drawing.entities.filter(entity => entity.layer.toLowerCase() === layer.name.toLowerCase());
  let entities = drawing.entities;
  if (users.length) {
    const targetName = typeof options.moveEntitiesTo === 'string' ? options.moveEntitiesTo.trim() : '';
    const targetLayer = targetName ? layerByName(drawing, targetName) : null;
    if (!targetLayer) {
      fail(`Layer "${layer.name}" has ${users.length} entities. Move or erase them first.`);
    }
    if (targetLayer === layer) fail('Choose another layer for the entities.');
    entities = drawing.entities.map(entity => (
      entity.layer.toLowerCase() === layer.name.toLowerCase() ? { ...entity, layer: targetLayer.name } : entity
    ));
  }
  return {
    ...drawing,
    layers: drawing.layers.filter(entry => entry !== layer),
    entities
  };
}

function addMissingLayers(drawing, names) {
  let layers = drawing.layers;
  names.forEach(name => {
    if (layers.some(layer => layer.name.toLowerCase() === name.toLowerCase())) return;
    if (layers.length >= MAX_LAYERS) fail(`A drawing can hold at most ${MAX_LAYERS} layers.`);
    layers = [...layers, normalizeLayer({ name }, layers.length)];
  });
  return layers;
}

function canonicalLayerName(layers, name) {
  const layer = layers.find(entry => entry.name.toLowerCase() === name.toLowerCase());
  return layer ? layer.name : name;
}

/** Add entities. Missing ids are created (e1, e2, ...). Missing layers are added. */
export function addEntities(drawing, raws) {
  if (!Array.isArray(raws)) fail('Entities must be an array.');
  if (drawing.entities.length + raws.length > MAX_ENTITIES) {
    fail(`A drawing can hold at most ${MAX_ENTITIES} entities.`);
  }
  if (!raws.length) return { drawing, entities: [] };

  const clean = raws.map(raw => normalizeEntity(raw));
  const layers = addMissingLayers(drawing, clean.map(entity => entity.layer));
  clean.forEach(entity => { entity.layer = canonicalLayerName(layers, entity.layer); });

  const used = new Set(drawing.entities.map(entity => entity.id));
  let maxNumber = 0;
  drawing.entities.forEach(entity => {
    const match = /^e(\d+)$/.exec(entity.id);
    if (match) maxNumber = Math.max(maxNumber, Number(match[1]));
  });

  const reserved = new Set(clean.filter(entry => entry.id).map(entry => entry.id));
  clean.forEach(entity => {
    if (entity.id) {
      if (used.has(entity.id)) fail(`Entity id "${entity.id}" is already used.`);
    } else {
      let id;
      do {
        maxNumber += 1;
        id = `e${maxNumber}`;
      } while (used.has(id) || reserved.has(id));
      entity.id = id;
    }
    used.add(entity.id);
  });

  return {
    drawing: { ...drawing, layers, entities: [...drawing.entities, ...clean] },
    entities: clean
  };
}

export function addEntity(drawing, raw) {
  const result = addEntities(drawing, [raw]);
  return { drawing: result.drawing, entity: result.entities[0] };
}

/** Change an entity. The entity type and id cannot change. */
export function updateEntity(drawing, id, changes = {}) {
  if (!isPlainObject(changes)) fail('Entity changes must be an object.');
  const current = getEntity(drawing, id);
  if (!current) fail(`Entity "${id}" was not found.`);
  if (changes.type !== undefined && String(changes.type).trim().toLowerCase() !== current.type) {
    fail('An entity type cannot be changed.');
  }
  const merged = normalizeEntity({ ...current, ...changes, id: current.id });
  const layers = addMissingLayers(drawing, [merged.layer]);
  merged.layer = canonicalLayerName(layers, merged.layer);
  return {
    ...drawing,
    layers,
    entities: drawing.entities.map(entity => (entity.id === id ? merged : entity))
  };
}

/** Remove entities by id. Unknown ids are ignored. */
export function deleteEntities(drawing, ids) {
  const remove = new Set(ids || []);
  return { ...drawing, entities: drawing.entities.filter(entity => !remove.has(entity.id)) };
}

/** Return a copy of a drawing with a new name, units or CRS. Nothing is inferred. */
export function updateDrawingInfo(drawing, changes = {}) {
  return {
    ...drawing,
    name: changes.name === undefined ? drawing.name : cleanName(changes.name),
    units: changes.units === undefined ? drawing.units : cleanUnits(changes.units, drawing.units),
    crs: changes.crs === undefined ? drawing.crs : cleanCrs(changes.crs)
  };
}

