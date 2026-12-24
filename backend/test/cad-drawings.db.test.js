'use strict';

/**
 * Real PostgreSQL integration tests for CAD drawing authorization and the market engine.
 *
 * These tests only run when TEST_DATABASE_URL points at a separate test database whose
 * name ends in _test. They apply the versioned migrations, seed test users, start the real
 * backend as a child process, and send signed JWT requests to it.
 *
 *   TEST_DATABASE_URL='postgresql://postgres@127.0.0.1:5432/sitetrackerpro_test' \
 *     npm --prefix backend run test:db
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const net = require('node:net');
const path = require('node:path');
const { spawn } = require('node:child_process');
const jwt = require('jsonwebtoken');
const { Client } = require('pg');

const { runMigrations, seedDatabase } = require('../scripts/db-setup');

const TEST_DATABASE_URL = String(process.env.TEST_DATABASE_URL || '').trim();
const ENABLED = Boolean(TEST_DATABASE_URL);
const BACKEND_DIR = path.resolve(__dirname, '..');
const JWT_SECRET = crypto.randomBytes(48).toString('hex');
const KOBO_SECRET = 'test-kobo-secret-' + crypto.randomBytes(8).toString('hex');

const state = {
  client: null,
  child: null,
  baseUrl: '',
  logs: '',
  users: {},
  projectId: null,
  otherProjectId: null,
  seedDrawingId: null,
  createdDrawingIds: [],
  createdProjectIds: [],
  koboIds: []
};

function skipReason() {
  return ENABLED ? false : 'Set TEST_DATABASE_URL to a PostgreSQL database whose name ends in _test.';
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

async function api(method, pathname, { token, body, headers = {} } = {}) {
  const requestHeaders = { ...headers };
  if (token) requestHeaders.Authorization = `Bearer ${token}`;
  if (body !== undefined) requestHeaders['Content-Type'] = 'application/json';
  const response = await fetch(state.baseUrl + pathname, {
    method,
    headers: requestHeaders,
    body: body !== undefined ? JSON.stringify(body) : undefined
  });
  const type = response.headers.get('content-type') || '';
  const data = type.includes('application/json') ? await response.json() : await response.text();
  return { status: response.status, data, headers: response.headers };
}

async function waitFor(predicate, { timeoutMs = 20000, intervalMs = 150 } = {}) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      if (await predicate()) return;
    } catch (err) {
      // The server is still binding or initializing; try again.
    }
    await new Promise(resolve => setTimeout(resolve, intervalMs));
  }
  throw new Error(`Timed out after ${timeoutMs} ms. Backend log:\n${state.logs}`);
}

function tokenFor(user) {
  return jwt.sign({ userId: user.id }, JWT_SECRET, { expiresIn: '1h' });
}

function nativeDrawing(name, extra = {}) {
  return {
    name,
    units: 'm',
    crs: 'EPSG:32637',
    layers: [
      { name: 'WALLS', color: '#00d4b8', visible: true, locked: false, lineType: 'continuous' },
      { name: 'DASH', color: '#ffb020', visible: false, locked: true, lineType: 'dashed' }
    ],
    entities: [
      { id: 'l1', type: 'line', layer: 'WALLS', start: [0, 0], end: [10, 0] },
      { id: 'p1', type: 'polyline', layer: 'WALLS', vertices: [[0, 0], [4, 0], [4, 3]], closed: true },
      { id: 'c1', type: 'circle', layer: 'DASH', center: [5, 5], radius: 2 }
    ],
    ...extra
  };
}

const DXF_TEXT = [
  0, 'SECTION', 2, 'HEADER', 9, '$INSUNITS', 70, 6, 0, 'ENDSEC',
  0, 'SECTION', 2, 'ENTITIES',
  0, 'LINE', 8, 'ROADS', 10, 0, 20, 0, 11, 100, 21, 0,
  0, 'LWPOLYLINE', 8, 'SITE', 90, 4, 70, 1, 10, 0, 20, 0, 10, 10, 20, 0, 10, 10, 20, 10, 10, 0, 20, 10,
  0, 'CIRCLE', 8, 'PITS', 10, 20, 20, 20, 40, 2,
  0, 'ENDSEC', 0, 'EOF'
].map(line => String(line)).join('\n') + '\n';

test.before(async () => {
  if (!ENABLED) return;
  const dbName = new URL(TEST_DATABASE_URL).pathname.replace(/^\//, '');
  if (!/_test$/.test(dbName)) {
    throw new Error(`TEST_DATABASE_URL must name a database ending in _test (got ${dbName}).`);
  }

  state.client = new Client({ connectionString: TEST_DATABASE_URL });
  await state.client.connect();
  await runMigrations(state.client, { log: () => {} });
  const seed = await seedDatabase(state.client, {
    env: {
      ...process.env,
      NODE_ENV: 'test',
      DATABASE_URL: TEST_DATABASE_URL,
      DB_NAME: dbName,
      SEED_PASSWORD: crypto.randomBytes(18).toString('base64url')
    },
    log: () => {}
  });
  state.projectId = seed.project.id;
  state.otherProjectId = seed.otherProject.id;
  state.seedDrawingId = seed.drawing.id;

  const users = await state.client.query(
    `SELECT id, email, role FROM users WHERE email IN
      ('owner@test.example.com','other@test.example.com','viewer@test.example.com','admin@test.example.com')`
  );
  for (const row of users.rows) {
    const key = row.email.split('@')[0];
    state.users[key] = { id: row.id, email: row.email, role: row.role, token: tokenFor(row) };
  }
  assert.deepEqual(
    Object.fromEntries(Object.entries(state.users).map(([key, user]) => [key, user.role])),
    { owner: 'analyst', other: 'analyst', viewer: 'viewer', admin: 'admin' }
  );

  const port = await freePort();
  state.baseUrl = `http://127.0.0.1:${port}`;
  state.child = spawn(process.execPath, ['backend-v3-enhanced.js'], {
    cwd: BACKEND_DIR,
    env: {
      ...process.env,
      DATABASE_URL: TEST_DATABASE_URL,
      JWT_SECRET,
      PORT: String(port),
      NODE_ENV: 'test',
      TRUST_PROXY: 'false',
      KOBO_PRICE_WEBHOOK_SECRET: KOBO_SECRET,
      CONMART_URL: '',
      CONMART_SCRAPE_ENABLED: '',
      MFA_DISABLED: '1'
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  state.child.stdout.on('data', chunk => { state.logs += chunk.toString(); });
  state.child.stderr.on('data', chunk => { state.logs += chunk.toString(); });

  await waitFor(async () => {
    const response = await fetch(`${state.baseUrl}/health`);
    if (response.status !== 200) return false;
    return state.logs.includes('Market price engine ready');
  });
  assert.ok(state.logs.includes('Market price engine ready'), 'market engine initializes at startup');
  assert.ok(!state.logs.includes('Market price engine failed'), 'market engine did not fail at startup');
  assert.ok(state.logs.includes('CAD drawings table ready'), 'CAD schema initializes at startup');
});

test.after(async () => {
  if (!ENABLED) return;
  try {
    if (state.client) {
      if (state.createdDrawingIds.length) {
        await state.client.query('DELETE FROM cad_drawings WHERE id = ANY($1::int[])', [state.createdDrawingIds]);
      }
      if (state.createdProjectIds.length) {
        await state.client.query('DELETE FROM projects WHERE id = ANY($1::int[])', [state.createdProjectIds]);
      }
      if (state.koboIds.length) {
        await state.client.query('DELETE FROM supplier_daily_prices WHERE source_record_id = ANY($1::text[])', [state.koboIds]);
      }
      await state.client.end();
    }
  } finally {
    if (state.child) {
      state.child.kill('SIGTERM');
      await new Promise(resolve => state.child.once('exit', resolve));
    }
  }
});

test('CAD drawing lifecycle works with signed JWTs and records ownership', { skip: skipReason() }, async () => {
  const owner = state.users.owner;
  const token = owner.token;

  const created = await api('POST', `/api/cad/drawings/${state.projectId}`, {
    token,
    body: nativeDrawing('DB Lifecycle Drawing')
  });
  assert.equal(created.status, 201);
  assert.equal(created.data.name, 'DB Lifecycle Drawing');
  assert.equal(created.data.source, 'native');
  state.createdDrawingIds.push(created.data.id);

  const row = await state.client.query('SELECT * FROM cad_drawings WHERE id = $1', [created.data.id]);
  assert.equal(row.rows.length, 1);
  assert.equal(row.rows[0].created_by, owner.id);
  assert.equal(row.rows[0].updated_by, owner.id);
  assert.equal(row.rows[0].entity_count, 3);

  const list = await api('GET', `/api/cad/drawings/${state.projectId}`, { token });
  assert.equal(list.status, 200);
  assert.ok(list.data.drawings.some(item => item.id === created.data.id));
  assert.equal(list.data.drawings.find(item => item.id === created.data.id).entities, undefined);

  const opened = await api('GET', `/api/cad/drawings/${state.projectId}/${created.data.id}`, { token });
  assert.equal(opened.status, 200);
  assert.equal(opened.data.entities.length, 3);
  assert.equal(opened.data.crs, 'EPSG:32637');

  const updated = await api('PUT', `/api/cad/drawings/${state.projectId}/${created.data.id}`, {
    token,
    body: nativeDrawing('DB Lifecycle Drawing v2', {
      entities: [
        { id: 'l1', type: 'line', layer: 'WALLS', start: [0, 0], end: [20, 0] },
        { id: 'c1', type: 'circle', layer: 'DASH', center: [5, 5], radius: 2 },
        { id: 'a1', type: 'arc', layer: 'WALLS', center: [8, 8], radius: 3, startAngle: 30, endAngle: 150 }
      ]
    })
  });
  assert.equal(updated.status, 200);
  assert.equal(updated.data.name, 'DB Lifecycle Drawing v2');
  assert.equal(updated.data.entityCount, 3);

  const afterUpdate = await state.client.query('SELECT created_by, updated_by, entity_count FROM cad_drawings WHERE id = $1', [created.data.id]);
  assert.equal(afterUpdate.rows[0].created_by, owner.id);
  assert.equal(afterUpdate.rows[0].updated_by, owner.id);
  assert.equal(afterUpdate.rows[0].entity_count, 3);

  const exportedDxf = await api('GET', `/api/cad/drawings/${state.projectId}/${created.data.id}/export/dxf`, { token });
  assert.equal(exportedDxf.status, 200);
  assert.match(exportedDxf.headers.get('content-type'), /^application\/dxf/);
  assert.match(exportedDxf.data, /LINE[\s\S]*CIRCLE[\s\S]*ARC/);
  assert.match(exportedDxf.data, /WALLS/);

  const exportedNative = await api('GET', `/api/cad/drawings/${state.projectId}/${created.data.id}/export/stproj`, { token });
  assert.equal(exportedNative.status, 200);
  const nativeText = typeof exportedNative.data === 'string'
    ? exportedNative.data
    : JSON.stringify(exportedNative.data, null, 2);
  assert.equal(JSON.parse(nativeText).name, 'DB Lifecycle Drawing v2');

  const importedDxf = await api('POST', `/api/cad/drawings/${state.projectId}/import`, {
    token,
    body: { fileName: 'db-import.dxf', content: DXF_TEXT, name: 'DB Imported DXF' }
  });
  assert.equal(importedDxf.status, 201);
  assert.equal(importedDxf.data.source, 'dxf');
  assert.equal(importedDxf.data.crs, null);
  assert.equal(importedDxf.data.units, 'm');
  assert.equal(importedDxf.data.entityCount, 3);
  state.createdDrawingIds.push(importedDxf.data.id);

  const importedNative = await api('POST', `/api/cad/drawings/${state.projectId}/import`, {
    token,
    body: { fileName: 'copy.stproj', content: nativeText }
  });
  assert.equal(importedNative.status, 201);
  assert.equal(importedNative.data.source, 'stproj');
  assert.equal(importedNative.data.name, 'copy');
  assert.equal(importedNative.data.crs, 'EPSG:32637');
  assert.deepEqual(importedNative.data.entities, updated.data.entities);
  state.createdDrawingIds.push(importedNative.data.id);

  const importRow = await state.client.query('SELECT created_by, updated_by, source FROM cad_drawings WHERE id = $1', [importedDxf.data.id]);
  assert.equal(importRow.rows[0].created_by, owner.id);
  assert.equal(importRow.rows[0].updated_by, owner.id);
  assert.equal(importRow.rows[0].source, 'dxf');
});

test('unauthenticated and invalid-token CAD requests are refused', { skip: skipReason() }, async () => {
  const list = await api('GET', `/api/cad/drawings/${state.projectId}`);
  assert.equal(list.status, 401);
  assert.equal(list.data.error, 'No token');

  const badList = await api('GET', `/api/cad/drawings/${state.projectId}`, { token: 'not-a-real-token' });
  assert.equal(badList.status, 401);
  assert.equal(badList.data.error, 'Invalid token');

  const create = await api('POST', `/api/cad/drawings/${state.projectId}`, { body: nativeDrawing('No token') });
  assert.equal(create.status, 401);
});

test('another analyst cannot read or change drawings in a project they do not own', { skip: skipReason() }, async () => {
  const owner = state.users.owner;
  const other = state.users.other;
  const created = await api('POST', `/api/cad/drawings/${state.projectId}`, {
    token: owner.token,
    body: nativeDrawing('Owner Scope Drawing')
  });
  assert.equal(created.status, 201);
  const drawingId = created.data.id;
  state.createdDrawingIds.push(drawingId);

  const checks = [
    ['GET', `/api/cad/drawings/${state.projectId}`, undefined],
    ['POST', `/api/cad/drawings/${state.projectId}`, nativeDrawing('Cross user')],
    ['GET', `/api/cad/drawings/${state.projectId}/${drawingId}`, undefined],
    ['PUT', `/api/cad/drawings/${state.projectId}/${drawingId}`, nativeDrawing('Cross user edit')],
    ['POST', `/api/cad/drawings/${state.projectId}/import`, { fileName: 'x.dxf', content: DXF_TEXT }],
    ['GET', `/api/cad/drawings/${state.projectId}/${drawingId}/export/dxf`, undefined],
    ['GET', `/api/cad/drawings/${state.projectId}/${drawingId}/export/stproj`, undefined]
  ];
  for (const [method, pathname, body] of checks) {
    const response = await api(method, pathname, { token: other.token, body });
    assert.equal(response.status, 404, `${method} ${pathname} must hide the project from another analyst`);
  }

  const deleteAttempt = await api('DELETE', `/api/cad/drawings/${state.projectId}/${drawingId}`, { token: other.token });
  assert.equal(deleteAttempt.status, 403, 'analyst cannot use DELETE at all');
  assert.equal(deleteAttempt.data.code, 'insufficient_role');

  const ownerDeleteAttempt = await api('DELETE', `/api/cad/drawings/${state.projectId}/${drawingId}`, { token: owner.token });
  assert.equal(ownerDeleteAttempt.status, 403, 'the owner is an analyst, and DELETE is admin-only');

  const stillThere = await state.client.query('SELECT id FROM cad_drawings WHERE id = $1', [drawingId]);
  assert.equal(stillThere.rows.length, 1);
});

test('a drawing cannot be reached through another project id, even by its owner or an admin', { skip: skipReason() }, async () => {
  const owner = state.users.owner;
  const other = state.users.other;
  const viewer = state.users.viewer;
  const created = await api('POST', `/api/cad/drawings/${state.projectId}`, {
    token: owner.token,
    body: nativeDrawing('Scoped Drawing')
  });
  assert.equal(created.status, 201);
  const drawingId = created.data.id;
  state.createdDrawingIds.push(drawingId);

  // The other analyst owns otherProject: that project exists, but the drawing belongs to projectId.
  for (const pathname of [
    `/api/cad/drawings/${state.otherProjectId}/${drawingId}`,
    `/api/cad/drawings/${state.otherProjectId}/${drawingId}/export/dxf`,
    `/api/cad/drawings/${state.otherProjectId}/${drawingId}/export/stproj`
  ]) {
    const response = await api('GET', pathname, { token: other.token });
    assert.equal(response.status, 404, pathname);
    assert.equal(response.data.error, 'Drawing not found in this project.');
  }
  const putAttempt = await api('PUT', `/api/cad/drawings/${state.otherProjectId}/${drawingId}`, {
    token: other.token,
    body: nativeDrawing('Wrong project edit')
  });
  assert.equal(putAttempt.status, 404);

  // The other analyst imports into their own project, then the owner tries that project.
  const otherDrawing = await api('POST', `/api/cad/drawings/${state.otherProjectId}`, {
    token: other.token,
    body: nativeDrawing('Other Analyst Drawing')
  });
  assert.equal(otherDrawing.status, 201);
  state.createdDrawingIds.push(otherDrawing.data.id);

  const crossProject = await api('GET', `/api/cad/drawings/${state.otherProjectId}/${otherDrawing.data.id}`, { token: owner.token });
  assert.equal(crossProject.status, 404);
  assert.equal(crossProject.data.error, 'Project not found');

  // Project access is owner-only: a viewer cannot read another user's project at all.
  const viewerRead = await api('GET', `/api/cad/drawings/${state.projectId}/${drawingId}`, { token: viewer.token });
  assert.equal(viewerRead.status, 404);
  assert.equal(viewerRead.data.error, 'Project not found');
  const viewerList = await api('GET', `/api/cad/drawings/${state.projectId}`, { token: viewer.token });
  assert.equal(viewerList.status, 404);
  const viewerExport = await api('GET', `/api/cad/drawings/${state.projectId}/${drawingId}/export/dxf`, { token: viewer.token });
  assert.equal(viewerExport.status, 404);

  // The role check still refuses viewer writes before any project lookup.
  const viewerCreate = await api('POST', `/api/cad/drawings/${state.projectId}`, {
    token: viewer.token,
    body: nativeDrawing('Viewer cannot create')
  });
  assert.equal(viewerCreate.status, 403);
  const viewerUpdate = await api('PUT', `/api/cad/drawings/${state.projectId}/${drawingId}`, {
    token: viewer.token,
    body: nativeDrawing('Viewer cannot update')
  });
  assert.equal(viewerUpdate.status, 403);
  const viewerImport = await api('POST', `/api/cad/drawings/${state.projectId}/import`, {
    token: viewer.token,
    body: { fileName: 'v.dxf', content: DXF_TEXT }
  });
  assert.equal(viewerImport.status, 403);
  const viewerDelete = await api('DELETE', `/api/cad/drawings/${state.projectId}/${drawingId}`, { token: viewer.token });
  assert.equal(viewerDelete.status, 403);

  // A viewer can read a project they own, but still cannot create or update drawings there.
  const viewerProject = await state.client.query(
    'INSERT INTO projects (user_id, name) VALUES ($1, $2) RETURNING id',
    [viewer.id, 'Viewer Owned Project']
  );
  const viewerProjectId = viewerProject.rows[0].id;
  state.createdProjectIds.push(viewerProjectId);
  const viewerDrawing = await state.client.query(
    `INSERT INTO cad_drawings
       (project_id, name, units, crs, layers, entities, entity_count, source, created_by, updated_by)
     VALUES ($1, 'Viewer Owned Drawing', 'm', NULL, $2, $3, 1, 'native', $4, $4)
     RETURNING id`,
    [
      viewerProjectId,
      JSON.stringify([{ name: '0', color: '#e2e8f0', visible: true, locked: false, lineType: 'continuous' }]),
      JSON.stringify([{ id: 'e1', type: 'line', layer: '0', start: [0, 0], end: [1, 0] }]),
      viewer.id
    ]
  );
  state.createdDrawingIds.push(viewerDrawing.rows[0].id);
  const viewerOwnRead = await api('GET', `/api/cad/drawings/${viewerProjectId}/${viewerDrawing.rows[0].id}`, { token: viewer.token });
  assert.equal(viewerOwnRead.status, 200);
  assert.equal(viewerOwnRead.data.entityCount, 1);
  const viewerOwnList = await api('GET', `/api/cad/drawings/${viewerProjectId}`, { token: viewer.token });
  assert.equal(viewerOwnList.status, 200);
  assert.equal(viewerOwnList.data.count, 1);
  const viewerOwnCreate = await api('POST', `/api/cad/drawings/${viewerProjectId}`, {
    token: viewer.token,
    body: nativeDrawing('Viewer cannot create even in own project')
  });
  assert.equal(viewerOwnCreate.status, 403);
  const viewerOwnUpdate = await api('PUT', `/api/cad/drawings/${viewerProjectId}/${viewerDrawing.rows[0].id}`, {
    token: viewer.token,
    body: nativeDrawing('Viewer cannot update own drawing')
  });
  assert.equal(viewerOwnUpdate.status, 403);
});

test('admin delete policy removes the drawing only inside a project the admin owns', { skip: skipReason() }, async () => {
  const admin = state.users.admin;
  const owner = state.users.owner;
  const ownerDrawing = await api('POST', `/api/cad/drawings/${state.projectId}`, {
    token: owner.token,
    body: nativeDrawing('Admin Cannot Delete This Yet')
  });
  assert.equal(ownerDrawing.status, 201);
  state.createdDrawingIds.push(ownerDrawing.data.id);

  const adminOnOwnerProject = await api('DELETE', `/api/cad/drawings/${state.projectId}/${ownerDrawing.data.id}`, { token: admin.token });
  assert.equal(adminOnOwnerProject.status, 404, 'admin role does not bypass project ownership');
  assert.equal(adminOnOwnerProject.data.error, 'Project not found');

  const project = await state.client.query(
    'INSERT INTO projects (user_id, name) VALUES ($1, $2) RETURNING id',
    [admin.id, 'Admin Owned Project']
  );
  const adminProjectId = project.rows[0].id;
  state.createdProjectIds.push(adminProjectId);

  const adminDrawing = await api('POST', `/api/cad/drawings/${adminProjectId}`, {
    token: admin.token,
    body: nativeDrawing('Admin Owned Drawing')
  });
  assert.equal(adminDrawing.status, 201);
  state.createdDrawingIds.push(adminDrawing.data.id);

  const wrongProjectDelete = await api('DELETE', `/api/cad/drawings/${state.projectId}/${adminDrawing.data.id}`, { token: admin.token });
  assert.equal(wrongProjectDelete.status, 404);
  const stillThere = await state.client.query('SELECT id FROM cad_drawings WHERE id = $1', [adminDrawing.data.id]);
  assert.equal(stillThere.rows.length, 1, 'a wrong project id must not delete the drawing');

  const deleted = await api('DELETE', `/api/cad/drawings/${adminProjectId}/${adminDrawing.data.id}`, { token: admin.token });
  assert.equal(deleted.status, 200);
  assert.equal(deleted.data.success, true);
  const gone = await state.client.query('SELECT id FROM cad_drawings WHERE id = $1', [adminDrawing.data.id]);
  assert.equal(gone.rows.length, 0);
  state.createdDrawingIds = state.createdDrawingIds.filter(id => id !== adminDrawing.data.id);
});

test('market endpoints work against PostgreSQL and keep their authorization rules', { skip: skipReason() }, async () => {
  const owner = state.users.owner;
  const admin = state.users.admin;

  const anonymous = await api('GET', '/api/market/price-stats?material=Cement&unit=bag');
  assert.equal(anonymous.status, 401);

  const missingParams = await api('GET', '/api/market/price-stats', { token: owner.token });
  assert.equal(missingParams.status, 400);

  const noSecret = await api('POST', '/api/kobo-price-webhook', { body: { material_type: 'Cement', region: 'Addis Ababa', unit: 'bag', price_etb: 100 } });
  assert.equal(noSecret.status, 401);

  const badSecret = await api('POST', '/api/kobo-price-webhook', {
    headers: { 'x-kobo-secret': 'wrong-secret' },
    body: { material_type: 'Cement', region: 'Addis Ababa', unit: 'bag', price_etb: 100 }
  });
  assert.equal(badSecret.status, 401);

  const badQuote = await api('POST', '/api/kobo-price-webhook', {
    headers: { 'x-kobo-secret': KOBO_SECRET },
    body: { material_type: 'Cement', region: 'Addis Ababa', unit: 'bag', price_etb: 0 }
  });
  assert.equal(badQuote.status, 422);

  const quoteId = 'db-test-' + crypto.randomUUID();
  state.koboIds.push(quoteId);
  const accepted = await api('POST', '/api/kobo-price-webhook', {
    headers: { 'x-kobo-secret': KOBO_SECRET },
    body: {
      _uuid: quoteId,
      material_type: 'Test Cement',
      region: 'Test Region',
      unit: 'bag',
      price_etb: '1,150',
      vat_included: true,
      supplier_name: 'Test Supplier',
      supplier_phone: '+251900000001',
      in_stock: true
    }
  });
  assert.equal(accepted.status, 202);
  assert.equal(accepted.data.accepted, 1);

  const stored = await state.client.query('SELECT * FROM supplier_daily_prices WHERE source_record_id = $1', [quoteId]);
  assert.equal(stored.rows.length, 1);
  assert.equal(Number(stored.rows[0].price_etb), 1000);
  assert.equal(stored.rows[0].source, 'kobotoolbox');

  const stats = await api('GET', '/api/market/price-stats?material=Test%20Cement&region=Test%20Region&unit=bag', { token: owner.token });
  assert.equal(stats.status, 200);
  assert.ok(stats.data, 'a recent quote produces a regional statistic');
  assert.equal(Number(stats.data.median_price), 1000);
  assert.equal(stats.data.verified_sample_count, 1);
  assert.equal(stats.data.weighted_sample_count, 2, 'verified quote has double weight');

  const suppliers = await api('GET', '/api/market/verified-suppliers?material=Test%20Cement&region=Test%20Region&unit=bag', { token: owner.token });
  assert.equal(suppliers.status, 200);
  assert.equal(suppliers.data.length, 1);
  assert.equal(suppliers.data[0].supplier_name, 'Test Supplier');

  const health = await api('GET', '/health');
  assert.equal(health.status, 200);
  assert.equal(health.data.marketPrices.error, undefined);
  assert.ok(Array.isArray(health.data.marketPrices.sources));
  assert.ok(health.data.marketPrices.sources.some(source => source.source === 'kobotoolbox'));
  assert.equal(health.data.marketPrices.koboConfigured, true);

  const analystSync = await api('POST', '/api/admin/sync-market-prices', { token: owner.token });
  assert.equal(analystSync.status, 403);
  const adminSync = await api('POST', '/api/admin/sync-market-prices', { token: admin.token });
  assert.equal(adminSync.status, 503, 'manual sync explains that CONMART_URL is not set');
  assert.match(adminSync.data.error, /CONMART_URL/);
});
