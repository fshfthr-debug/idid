const test = require('node:test');
const assert = require('node:assert');

const createCadDrawingsModule = require('../cad-drawings');
const {
  CadDrawingError,
  DRAWING_FORMAT,
  normalizeDrawing,
  drawingFromDxf,
  drawingToDxf,
  serializeStproj,
  parseStproj
} = require('../cad-drawing');
const { parseDxf } = require('../dxf');

function dxfBody(lines) {
  return lines.map(line => String(line)).join('\n') + '\n';
}

const IMPORT_DXF = dxfBody([
  0, 'SECTION', 2, 'HEADER', 9, '$INSUNITS', 70, 6, 0, 'ENDSEC',
  0, 'SECTION', 2, 'ENTITIES',
  // line on layer ROADS
  0, 'LINE', 8, 'ROADS', 10, 500000, 20, 1000000, 11, 500100, 21, 1000100,
  // closed polyline on layer SITE
  0, 'LWPOLYLINE', 8, 'SITE', 90, 4, 70, 1,
  10, 0, 20, 0, 10, 10, 20, 0, 10, 10, 20, 10, 10, 0, 20, 10,
  // circle and arc on layer PITS
  0, 'CIRCLE', 8, 'PITS', 10, 20, 20, 20, 40, 2,
  0, 'ARC', 8, 'PITS', 10, 40, 20, 40, 40, 3, 50, 0, 51, 90,
  // point and text on layer CP
  0, 'POINT', 8, 'CP', 10, 7, 20, 8,
  0, 'TEXT', 8, 'CP', 10, 7, 20, 8, 40, 0.3, 1, 'CP-01',
  0, 'ENDSEC',
  0, 'EOF'
]);

const NATIVE_DRAWING = {
  name: 'Office plan',
  units: 'm',
  crs: 'EPSG:32637',
  layers: [
    { name: 'WALLS', color: '#00d4b8', visible: true, locked: false, lineType: 'continuous' },
    { name: 'HIDDEN', color: '#ff0000', visible: false, locked: true, lineType: 'dashed' }
  ],
  entities: [
    { id: 'l1', type: 'line', layer: 'WALLS', start: [0, 0], end: [10, 0] },
    { id: 'p1', type: 'polyline', layer: '0', vertices: [[0, 0], [4, 0], [4, 3]], closed: true },
    { id: 'c1', type: 'circle', layer: 'WALLS', center: [5, 5], radius: 2 },
    { id: 'a1', type: 'arc', layer: 'HIDDEN', center: [8, 8], radius: 3, startAngle: 30, endAngle: 150 },
    { id: 'pt1', type: 'point', layer: 'WALLS', position: [1, 2] },
    { id: 't1', type: 'text', layer: 'WALLS', position: [1, 2], text: 'DOOR', height: 0.3 }
  ]
};

// --------------------------------------------------------------------------- DXF import

test('DXF import keeps layers and builds native entities with real circles and arcs', () => {
  const drawing = drawingFromDxf(IMPORT_DXF, { name: 'Site DXF' });

  assert.equal(drawing.format, DRAWING_FORMAT);
  assert.equal(drawing.name, 'Site DXF');
  assert.equal(drawing.units, 'm', 'units come from $INSUNITS 6');
  assert.equal(drawing.crs, null, 'a DXF file has no CRS, so none is invented');
  assert.deepEqual(drawing.layers.map(layer => layer.name), ['0', 'CP', 'PITS', 'ROADS', 'SITE']);

  assert.equal(drawing.entities.length, 6);
  drawing.entities.forEach(entity => {
    assert.ok(entity.id, 'every entity gets an id');
    assert.ok(drawing.layers.some(layer => layer.name === entity.layer), 'every entity layer exists');
  });

  const line = drawing.entities.find(entity => entity.type === 'line');
  assert.equal(line.layer, 'ROADS');
  assert.deepEqual(line.start, [500000, 1000000]);
  assert.deepEqual(line.end, [500100, 1000100]);

  const closed = drawing.entities.find(entity => entity.type === 'polyline' && entity.closed);
  assert.equal(closed.layer, 'SITE');
  assert.deepEqual(closed.vertices, [[0, 0], [10, 0], [10, 10], [0, 10]], 'the repeated closing point is dropped');

  const circle = drawing.entities.find(entity => entity.type === 'circle');
  assert.equal(circle.layer, 'PITS');
  assert.ok(Math.abs(circle.center[0] - 20) < 1e-6 && Math.abs(circle.center[1] - 20) < 1e-6, 'circle centre recovered');
  assert.ok(Math.abs(circle.radius - 2) < 1e-6, 'circle radius recovered');

  const arc = drawing.entities.find(entity => entity.type === 'arc');
  assert.equal(arc.layer, 'PITS');
  assert.ok(Math.abs(arc.center[0] - 40) < 1e-5 && Math.abs(arc.center[1] - 40) < 1e-5, 'arc centre recovered');
  assert.ok(Math.abs(arc.radius - 3) < 1e-5, 'arc radius recovered');
  assert.ok(Math.abs(arc.startAngle - 0) < 1e-4, 'arc starts at 0 degrees');
  assert.ok(Math.abs(arc.endAngle - 90) < 1e-4, 'arc ends at 90 degrees');

  const point = drawing.entities.find(entity => entity.type === 'point');
  assert.deepEqual(point.position, [7, 8]);
  const text = drawing.entities.find(entity => entity.type === 'text');
  assert.equal(text.text, 'CP-01');
  assert.ok(Math.abs(text.height - 0.3) < 1e-9);
});

test('DXF import rejects empty files and files with no supported entities', () => {
  assert.throws(() => drawingFromDxf('   '), err => err instanceof CadDrawingError && err.status === 400);
  assert.throws(
    () => drawingFromDxf(dxfBody([0, 'SECTION', 2, 'ENTITIES', 0, 'ENDSEC', 0, 'EOF'])),
    err => err instanceof CadDrawingError && err.status === 422
  );
});

test('DXF import keeps a named CRS only when the caller gives one, and rejects a bad one', () => {
  const withCrs = drawingFromDxf(IMPORT_DXF, { name: 'Referenced', crs: 'epsg:32637' });
  assert.equal(withCrs.crs, 'EPSG:32637');
  assert.throws(
    () => drawingFromDxf(IMPORT_DXF, { name: 'Bad CRS', crs: 'UTM zone 37 guessed' }),
    err => err instanceof CadDrawingError && err.status === 400
  );
});

// --------------------------------------------------------------------------- DXF export

test('DXF export writes the layer table with colour, visibility and line type', () => {
  const dxf = drawingToDxf(NATIVE_DRAWING);

  assert.match(dxf, /^\s*999\n/);
  assert.match(dxf, /\$ACADVER\n1\nAC1015\n/);
  assert.match(dxf, /\$INSUNITS\n70\n6\n/, 'metres are code 6');
  assert.match(dxf, /SECTION\n2\nTABLES/);
  assert.match(dxf, /SECTION\n2\nENTITIES/);
  assert.match(dxf, /EOF\n$/);

  assert.match(dxf, /LAYER\n2\nWALLS\n70\n0\n62\n\d+\n420\n\d+\n6\nCONTINUOUS/, 'visible layer');
  assert.match(dxf, /LAYER\n2\nHIDDEN\n70\n4\n62\n-\d+\n420\n16711680\n6\nDASHED/, 'hidden, locked layer keeps colour and line type');

  assert.match(dxf, /LINE\n5\n[0-9A-F]+\n100\nAcDbEntity\n8\nWALLS\n100\nAcDbLine\n/);
  assert.match(dxf, /LWPOLYLINE[\s\S]*?8\n0[\s\S]*?90\n3\n70\n1/, 'closed polyline with 3 vertices');
  assert.match(dxf, /CIRCLE[\s\S]*?8\nWALLS[\s\S]*?40\n2\n/);
  assert.match(dxf, /ARC[\s\S]*?8\nHIDDEN[\s\S]*?40\n3\n100\nAcDbArc\n50\n30\n51\n150\n/);
  assert.match(dxf, /POINT[\s\S]*?8\nWALLS[\s\S]*?10\n1\n20\n2\n/);
  assert.match(dxf, /TEXT[\s\S]*?8\nWALLS[\s\S]*?40\n0\.3\n1\nDOOR\n/);
});

test('DXF export round-trips through the existing DXF reader', () => {
  const dxf = drawingToDxf(NATIVE_DRAWING);
  const parsed = parseDxf(dxf);

  assert.deepEqual(parsed.layers.sort(), ['0', 'HIDDEN', 'WALLS']);
  assert.equal(parsed.entityCounts.LINE, 1);
  assert.equal(parsed.entityCounts.LWPOLYLINE, 1);
  assert.equal(parsed.entityCounts.CIRCLE, 1);
  assert.equal(parsed.entityCounts.ARC, 1);
  assert.equal(parsed.entityCounts.POINT, 1);
  assert.equal(parsed.entityCounts.TEXT, 1);
  assert.equal(parsed.entityCount, 6);

  const line = parsed.featureCollection.features.find(feature => feature.properties.entity === 'LINE');
  assert.deepEqual(line.geometry.coordinates, [[0, 0], [10, 0]]);
  assert.equal(line.properties.layer, 'WALLS');

  const arc = parsed.featureCollection.features.find(feature => feature.properties.entity === 'ARC');
  assert.equal(arc.properties.layer, 'HIDDEN');
  const first = arc.geometry.coordinates[0];
  const last = arc.geometry.coordinates[arc.geometry.coordinates.length - 1];
  assert.ok(Math.abs(first[0] - (8 + 3 * Math.cos(Math.PI / 6))) < 1e-6, 'arc start point is kept');
  assert.ok(Math.abs(last[1] - (8 + 3 * Math.sin(150 * Math.PI / 180))) < 1e-6, 'arc end point is kept');

  const text = parsed.featureCollection.features.find(feature => feature.properties.text === 'DOOR');
  assert.ok(text, 'text is kept');
});

// --------------------------------------------------------------------------- Native document

test('drawing normalisation adds layer 0, adds missing entity layers and assigns ids', () => {
  const drawing = normalizeDrawing({
    name: '  Boundary  ',
    entities: [
      { type: 'line', layer: 'roads', start: [0, 0], end: [5, 0] },
      { type: 'line', start: [0, 1], end: [5, 1] }
    ]
  });

  assert.equal(drawing.name, 'Boundary');
  assert.equal(drawing.units, 'unitless', 'no unit is guessed');
  assert.equal(drawing.crs, null, 'no CRS is guessed');
  assert.deepEqual(drawing.layers.map(layer => layer.name), ['0', 'roads']);
  assert.equal(drawing.layers[0].visible, true);
  assert.equal(drawing.entities[0].id, 'e1');
  assert.equal(drawing.entities[0].layer, 'roads');
  assert.equal(drawing.entities[1].layer, '0');
  assert.equal(drawing.entities[1].id, 'e2');
});

test('layer names are unique without regard to case and keep explicit style', () => {
  const drawing = normalizeDrawing({
    name: 'Layers',
    layers: [
      { name: 'Roads', color: '#FFB020', visible: false, locked: true, lineType: 'dashed' },
      { name: 'roads', color: '#000000' },
      { name: 'Other', lineType: 'not-a-type', color: 'red' }
    ],
    entities: []
  });

  assert.deepEqual(drawing.layers.map(layer => layer.name), ['0', 'Roads', 'Other']);
  assert.deepEqual(drawing.layers[1], { name: 'Roads', color: '#ffb020', visible: false, locked: true, lineType: 'dashed' });
  assert.equal(drawing.layers[2].lineType, 'continuous');
  assert.match(drawing.layers[2].color, /^#[0-9a-f]{6}$/, 'a bad colour falls back to a default hex colour');
});

test('drawing normalisation rejects bad data with a clear 400 error', () => {
  const base = { name: 'Bad' };
  const cases = [
    [null, /The drawing must be an object/],
    [{ ...base, units: 'furlong' }, null, 'unknown units fall back to unitless'],
    [{ ...base, crs: 'WGS84' }, /crs must be an EPSG code/],
    [{ ...base, layers: 'SITE' }, /layers must be an array/],
    [{ ...base, entities: 'LINE' }, /entities must be an array/],
    [{ ...base, entities: [{ type: 'spline' }] }, /type must be one of/],
    [{ ...base, entities: [{ type: 'circle', layer: '0', center: [0, 0], radius: -1 }] }, /radius/],
    [{ ...base, entities: [{ type: 'circle', layer: '0', center: [0, 0], radius: '5' }] }, /radius/],
    [{ ...base, entities: [{ type: 'line', layer: '0', start: [0, 0], end: [1] }] }, /end must be \[x, y\]/],
    [{ ...base, entities: [{ type: 'line', layer: '0', start: [0, 0], end: [Number.NaN, 1] }] }, /end must be/],
    [{ ...base, entities: [{ type: 'polyline', layer: '0', vertices: [[0, 0]] }] }, /at least two points/],
    [{ ...base, entities: [{ type: 'arc', layer: '0', center: [0, 0], radius: 2, startAngle: 90, endAngle: 90 }] }, /sweep/],
    [{ ...base, entities: [{ type: 'text', layer: '0', position: [0, 0], text: '   ' }] }, /text is required/],
    [{ ...base, entities: [{ id: 'a', type: 'point', layer: '0', position: [0, 0] }, { id: 'a', type: 'point', layer: '0', position: [1, 0] }] }, /used more than once/],
    [{ name: '   ' }, /name is required/]
  ];

  cases.forEach(([input, expected]) => {
    if (expected === null) {
      assert.equal(normalizeDrawing(input).units, 'unitless');
      return;
    }
    assert.throws(() => normalizeDrawing(input), err => {
      assert.ok(err instanceof CadDrawingError, `expected CadDrawingError for ${JSON.stringify(input)}`);
      assert.equal(err.status, 400);
      assert.match(err.message, expected);
      return true;
    });
  });
});

test('arc angles are normalised to a counter-clockwise sweep', () => {
  const drawing = normalizeDrawing({
    name: 'Arc',
    entities: [{ type: 'arc', layer: '0', center: [0, 0], radius: 2, startAngle: 300, endAngle: 60 }]
  });
  const arc = drawing.entities[0];
  assert.equal(arc.startAngle, 300);
  assert.equal(arc.endAngle, 420, '300 to 60 degrees is a 120 degree sweep');
});

test('native .stproj save and open round trip without loss', () => {
  const drawing = normalizeDrawing(NATIVE_DRAWING);
  const file = serializeStproj(drawing);
  assert.equal(typeof file, 'string');
  const opened = parseStproj(file);

  assert.deepEqual(opened, drawing);
  assert.deepEqual(opened.layers, drawing.layers);
  assert.deepEqual(opened.entities, drawing.entities);
  assert.equal(opened.units, 'm');
  assert.equal(opened.crs, 'EPSG:32637');

  const renamed = parseStproj(file, { name: 'Copy of plan' });
  assert.equal(renamed.name, 'Copy of plan');
});

test('native .stproj open rejects bad or newer files', () => {
  assert.throws(() => parseStproj('{not json'), err => err instanceof CadDrawingError && err.status === 400);
  assert.throws(() => parseStproj('[]'), err => err instanceof CadDrawingError);
  assert.throws(() => parseStproj(JSON.stringify({ format: 'other.cad' })), /Unsupported drawing file format/);
  assert.throws(() => parseStproj(JSON.stringify({ name: 'Future', version: 99, entities: [] })), /newer version/);
});

// --------------------------------------------------------------------------- Router

function fakeRes() {
  return {
    statusCode: 200,
    headers: {},
    body: undefined,
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; return this; },
    setHeader(name, value) { this.headers[name.toLowerCase()] = value; },
    send(payload) { this.body = payload; return this; }
  };
}

function makePool() {
  const store = new Map();
  const calls = [];
  let nextId = 1;
  const stamp = '2026-12-24T00:00:00.000Z';
  return {
    store,
    calls,
    async query(sql, params = []) {
      const query = sql.replace(/\s+/g, ' ').trim();
      calls.push({ query, params });
      if (/^CREATE (TABLE|INDEX)/.test(query)) return { rows: [], rowCount: 0 };
      if (/^INSERT INTO cad_drawings/.test(query)) {
        const row = {
          id: nextId++,
          project_id: params[0],
          name: params[1],
          units: params[2],
          crs: params[3],
          layers: JSON.parse(params[4]),
          entities: JSON.parse(params[5]),
          entity_count: params[6],
          source: params[7],
          created_by: params[8],
          updated_by: params[8],
          created_at: stamp,
          updated_at: stamp
        };
        store.set(row.id, row);
        return { rows: [row], rowCount: 1 };
      }
      if (/^SELECT \* FROM cad_drawings WHERE project_id = \$1 ORDER BY/.test(query)) {
        const rows = [...store.values()].filter(row => row.project_id === params[0]).sort((a, b) => b.id - a.id);
        return { rows, rowCount: rows.length };
      }
      if (/^SELECT \* FROM cad_drawings WHERE id = \$1 AND project_id = \$2/.test(query)) {
        const row = store.get(Number(params[0]));
        const found = Boolean(row && row.project_id === params[1]);
        return { rows: found ? [row] : [], rowCount: found ? 1 : 0 };
      }
      if (/^UPDATE cad_drawings SET name = \$3/.test(query)) {
        const row = store.get(Number(params[0]));
        if (!row || row.project_id !== params[1]) return { rows: [], rowCount: 0 };
        Object.assign(row, {
          name: params[2],
          units: params[3],
          crs: params[4],
          layers: JSON.parse(params[5]),
          entities: JSON.parse(params[6]),
          entity_count: params[7],
          updated_by: params[8],
          updated_at: '2026-12-24T01:00:00.000Z'
        });
        return { rows: [row], rowCount: 1 };
      }
      if (/^DELETE FROM cad_drawings WHERE id = \$1 AND project_id = \$2/.test(query)) {
        const row = store.get(Number(params[0]));
        if (!row || row.project_id !== params[1]) return { rows: [], rowCount: 0 };
        store.delete(row.id);
        return { rows: [], rowCount: 1 };
      }
      throw new Error(`Unexpected SQL in test pool: ${query}`);
    }
  };
}

function setupRouter() {
  const pool = makePool();
  const routes = new Map();
  const app = {};
  ['get', 'post', 'put', 'delete'].forEach(method => {
    app[method] = (path, ...handlers) => { routes.set(`${method.toUpperCase()} ${path}`, handlers); };
  });
  const verifyToken = (req, res, next) => next();
  const requireProjectAccess = getProjectId => (req, res, next) => {
    const projectId = Number(getProjectId(req));
    if (!projectId) return res.status(400).json({ error: 'projectId is required' });
    req.projectId = projectId;
    next();
  };
  const serverError = (res, where, err) => {
    res.status(500).json({ error: `unexpected failure: ${err.message}` });
  };
  const module = createCadDrawingsModule({ app, pool, verifyToken, requireProjectAccess, serverError });

  async function call(method, path, { params = {}, body = undefined, userId = 42 } = {}) {
    const handlers = routes.get(`${method} ${path}`);
    assert.ok(handlers, `route ${method} ${path} is registered`);
    const res = fakeRes();
    const req = { method, path, params, body, userId };
    let index = 0;
    const next = async () => {
      const handler = handlers[index++];
      if (handler) await handler(req, res, next);
    };
    await next();
    return res;
  }

  return { module, pool, routes, call, verifyToken };
}

test('CAD routes sit behind verifyToken and project access, and create the table on boot', async () => {
  const { module, routes, pool } = setupRouter();

  const create = routes.get('POST /api/cad/drawings/:projectId');
  assert.equal(create.length, 3, 'verifyToken, requireProjectAccess, handler');
  assert.equal(create[0].name, 'verifyToken');
  assert.equal(create[1].name, '', 'requireProjectAccess returns a middleware');
  const exportDxf = routes.get('GET /api/cad/drawings/:projectId/:drawingId/export/dxf');
  assert.equal(exportDxf.length, 3);

  await module.ensureCadDrawingsSchema();
  const queries = pool.calls.map(entry => entry.query);
  assert.ok(queries.some(query => /^CREATE TABLE IF NOT EXISTS cad_drawings/.test(query)));
  assert.ok(queries.some(query => /^CREATE INDEX IF NOT EXISTS idx_cad_drawings_project ON cad_drawings\(project_id\)/.test(query)));
});

test('create, list, open and save a drawing inside one project', async () => {
  const { pool, call } = setupRouter();

  const created = await call('POST', '/api/cad/drawings/:projectId', {
    params: { projectId: '7' },
    body: {
      name: 'Boundary',
      units: 'm',
      crs: 'EPSG:32637',
      layers: [{ name: 'SITE', color: '#00d4b8' }],
      entities: [{ type: 'line', layer: 'SITE', start: [0, 0], end: [100, 0] }]
    }
  });
  assert.equal(created.statusCode, 201);
  assert.equal(created.body.id, 1);
  assert.equal(created.body.projectId, 7);
  assert.equal(created.body.name, 'Boundary');
  assert.equal(created.body.format, DRAWING_FORMAT);
  assert.equal(created.body.entityCount, 1);
  assert.equal(created.body.layerCount, 2);
  assert.equal(created.body.source, 'native');
  assert.equal(created.body.entities[0].id, 'e1');

  const insert = pool.calls.find(entry => /^INSERT INTO cad_drawings/.test(entry.query));
  assert.equal(insert.params[0], 7, 'the row is stored under the project from the URL');
  assert.equal(insert.params[8], 42, 'the actor is recorded');

  const list = await call('GET', '/api/cad/drawings/:projectId', { params: { projectId: '7' } });
  assert.equal(list.statusCode, 200);
  assert.equal(list.body.count, 1);
  assert.equal(list.body.drawings[0].name, 'Boundary');
  assert.equal(list.body.drawings[0].entities, undefined, 'the list returns summaries only');

  const opened = await call('GET', '/api/cad/drawings/:projectId/:drawingId', { params: { projectId: '7', drawingId: '1' } });
  assert.equal(opened.statusCode, 200);
  assert.equal(opened.body.layers.length, 2);
  assert.deepEqual(opened.body.entities[0].start, [0, 0]);

  // another project cannot open, save or delete this drawing
  const foreign = await call('GET', '/api/cad/drawings/:projectId/:drawingId', { params: { projectId: '8', drawingId: '1' } });
  assert.equal(foreign.statusCode, 404);
  assert.equal(foreign.body.error, 'Drawing not found in this project.');

  const saved = await call('PUT', '/api/cad/drawings/:projectId/:drawingId', {
    params: { projectId: '7', drawingId: '1' },
    body: {
      name: 'Boundary v2',
      units: 'm',
      crs: 'EPSG:32637',
      layers: [{ name: 'SITE' }],
      entities: [
        { type: 'line', layer: 'SITE', start: [0, 0], end: [100, 0] },
        { type: 'circle', layer: 'SITE', center: [50, 50], radius: 10 }
      ]
    }
  });
  assert.equal(saved.statusCode, 200);
  assert.equal(saved.body.name, 'Boundary v2');
  assert.equal(saved.body.entityCount, 2);
  assert.equal(saved.body.entities[1].type, 'circle');

  const badSave = await call('PUT', '/api/cad/drawings/:projectId/:drawingId', {
    params: { projectId: '7', drawingId: '1' },
    body: { name: 'Broken', entities: [{ type: 'line', layer: 'SITE', start: [0, 0], end: 'oops' }] }
  });
  assert.equal(badSave.statusCode, 400);
  assert.match(badSave.body.error, /end must be \[x, y\]/);

  const unchanged = await call('GET', '/api/cad/drawings/:projectId/:drawingId', { params: { projectId: '7', drawingId: '1' } });
  assert.equal(unchanged.body.name, 'Boundary v2', 'a rejected save does not change the stored drawing');

  const removed = await call('DELETE', '/api/cad/drawings/:projectId/:drawingId', { params: { projectId: '7', drawingId: '1' } });
  assert.equal(removed.statusCode, 200);
  assert.equal(removed.body.success, true);
  const removedAgain = await call('DELETE', '/api/cad/drawings/:projectId/:drawingId', { params: { projectId: '7', drawingId: '1' } });
  assert.equal(removedAgain.statusCode, 404);
});

test('create accepts a wrapped drawing document and rejects a missing name or body', async () => {
  const { call } = setupRouter();

  const wrapped = await call('POST', '/api/cad/drawings/:projectId', {
    params: { projectId: '7' },
    body: { drawing: { name: 'Wrapped', entities: [{ type: 'point', layer: '0', position: [1, 1] }] } }
  });
  assert.equal(wrapped.statusCode, 201);
  assert.equal(wrapped.body.name, 'Wrapped');

  const noName = await call('POST', '/api/cad/drawings/:projectId', { params: { projectId: '7' }, body: { entities: [] } });
  assert.equal(noName.statusCode, 400);
  assert.match(noName.body.error, /name is required/);

  const noBody = await call('POST', '/api/cad/drawings/:projectId', { params: { projectId: '7' }, body: undefined });
  assert.equal(noBody.statusCode, 400);
});

test('DXF import endpoint stores a new drawing from the existing parser', async () => {
  const { pool, call } = setupRouter();

  const imported = await call('POST', '/api/cad/drawings/:projectId/import', {
    params: { projectId: '7' },
    body: { fileName: 'site-plan.dxf', content: IMPORT_DXF, name: 'Site plan' }
  });
  assert.equal(imported.statusCode, 201);
  assert.equal(imported.body.name, 'Site plan');
  assert.equal(imported.body.source, 'dxf');
  assert.equal(imported.body.units, 'm');
  assert.equal(imported.body.crs, null);
  assert.equal(imported.body.entityCount, 6);
  assert.equal(imported.body.layers.length, 5);
  assert.ok(imported.body.entities.some(entity => entity.type === 'circle'));
  assert.ok(imported.body.entities.some(entity => entity.type === 'arc'));

  const insert = pool.calls.find(entry => /^INSERT INTO cad_drawings/.test(entry.query));
  assert.equal(insert.params[7], 'dxf', 'the source is recorded');

  const unnamed = await call('POST', '/api/cad/drawings/:projectId/import', {
    params: { projectId: '7' },
    body: { fileName: 'grading.dxf', content: IMPORT_DXF }
  });
  assert.equal(unnamed.statusCode, 201);
  assert.equal(unnamed.body.name, 'grading', 'the file name becomes the drawing name');

  const empty = await call('POST', '/api/cad/drawings/:projectId/import', { params: { projectId: '7' }, body: { fileName: 'x.dxf', content: '' } });
  assert.equal(empty.statusCode, 400);
  assert.match(empty.body.error, /Provide the drawing text/);

  const noGeometry = await call('POST', '/api/cad/drawings/:projectId/import', {
    params: { projectId: '7' },
    body: { fileName: 'empty.dxf', content: dxfBody([0, 'SECTION', 2, 'ENTITIES', 0, 'ENDSEC', 0, 'EOF']) }
  });
  assert.equal(noGeometry.statusCode, 422);
  assert.match(noGeometry.body.error, /no supported entities/);
});

test('DXF export endpoint sends a DXF file with the drawing layers', async () => {
  const { call } = setupRouter();

  const created = await call('POST', '/api/cad/drawings/:projectId', {
    params: { projectId: '7' },
    body: NATIVE_DRAWING
  });
  assert.equal(created.statusCode, 201);

  const exported = await call('GET', '/api/cad/drawings/:projectId/:drawingId/export/dxf', {
    params: { projectId: '7', drawingId: String(created.body.id) }
  });
  assert.equal(exported.statusCode, 200);
  assert.match(exported.headers['content-type'], /^application\/dxf/);
  assert.match(exported.headers['content-disposition'], /^attachment; filename="office-plan\.dxf"$/);
  assert.equal(typeof exported.body, 'string');

  const parsed = parseDxf(exported.body);
  assert.deepEqual(parsed.layers.sort(), ['0', 'HIDDEN', 'WALLS']);
  assert.equal(parsed.entityCounts.CIRCLE, 1);
  assert.equal(parsed.entityCounts.ARC, 1);
  assert.equal(parsed.entityCounts.LINE, 1);

  const missing = await call('GET', '/api/cad/drawings/:projectId/:drawingId/export/dxf', {
    params: { projectId: '7', drawingId: '999' }
  });
  assert.equal(missing.statusCode, 404);
});

test('native .stproj export and import work as a file pair', async () => {
  const { call } = setupRouter();

  const created = await call('POST', '/api/cad/drawings/:projectId', { params: { projectId: '7' }, body: NATIVE_DRAWING });
  const exported = await call('GET', '/api/cad/drawings/:projectId/:drawingId/export/stproj', {
    params: { projectId: '7', drawingId: String(created.body.id) }
  });
  assert.equal(exported.statusCode, 200);
  assert.match(exported.headers['content-disposition'], /filename="office-plan\.stproj"/);
  const file = exported.body;
  assert.equal(JSON.parse(file).format, DRAWING_FORMAT);
  assert.equal(parseStproj(file).entities.length, 6);

  const imported = await call('POST', '/api/cad/drawings/:projectId/import', {
    params: { projectId: '7' },
    body: { fileName: 'office-plan.stproj', content: file }
  });
  assert.equal(imported.statusCode, 201);
  assert.equal(imported.body.source, 'stproj');
  assert.equal(imported.body.name, 'office-plan', 'the stored name replaces the old file name');
  assert.equal(imported.body.crs, 'EPSG:32637');
  assert.equal(imported.body.units, 'm');
  assert.deepEqual(imported.body.entities, created.body.entities);
  assert.deepEqual(imported.body.layers, created.body.layers);

  const badFile = await call('POST', '/api/cad/drawings/:projectId/import', {
    params: { projectId: '7' },
    body: { fileName: 'broken.stproj', content: '{not json' }
  });
  assert.equal(badFile.statusCode, 400);
  assert.match(badFile.body.error, /not valid JSON/);
});
