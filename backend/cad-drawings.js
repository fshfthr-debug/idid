'use strict';
/**
 * CAD drawings (Phase 1).
 *
 * Project-scoped storage for 2D CAD drawings. A drawing belongs to one SiteTrackerPro project;
 * every query filters by project id and the routes sit behind verifyToken and
 * requireProjectAccess, like the other project modules.
 *
 * Endpoints (all under /api/cad/drawings):
 *   GET    /:projectId                              list drawings (summary rows)
 *   POST   /:projectId                              create a drawing (native save)
 *   GET    /:projectId/:drawingId                   open a drawing (native document)
 *   PUT    /:projectId/:drawingId                   save a drawing (replace native document)
 *   DELETE /:projectId/:drawingId                   delete a drawing
 *   POST   /:projectId/import                       import DXF text or a native .stproj file
 *   GET    /:projectId/:drawingId/export/dxf        download DXF with layers
 *   GET    /:projectId/:drawingId/export/stproj     download native .stproj file
 *
 * Import takes JSON: { fileName, content, name?, crs?, format? }. The format follows the file
 * extension (.dxf or .stproj/.json), then the content (JSON object or DXF), then `format`.
 * A DXF file has no CRS, so an imported DXF keeps crs = null unless the caller names one.
 *
 * Mounted by backend-v3-enhanced.js:
 *   createCadDrawingsModule({ app, pool, verifyToken, requireProjectAccess, serverError })
 */

const {
  CadDrawingError,
  DRAWING_FORMAT,
  DRAWING_VERSION,
  MAX_NAME_LENGTH,
  normalizeDrawing,
  drawingFromDxf,
  drawingToDxf,
  serializeStproj,
  parseStproj
} = require('./cad-drawing');

const MAX_IMPORT_BYTES = 20 * 1024 * 1024;

module.exports = function createCadDrawingsModule({
  app,
  pool,
  verifyToken,
  requireProjectAccess,
  serverError = (res, where, err) => {
    console.error(`${where} failed:`, err.message || err);
    if (!res.headersSent) res.status(500).json({ error: 'Something went wrong on our side. Please try again.' });
  }
}) {
  const asyncHandler = fn => (req, res) => Promise.resolve(fn(req, res)).catch(err => {
    if (err instanceof CadDrawingError) {
      if (!res.headersSent) res.status(err.status || 400).json({ error: err.message });
      return;
    }
    serverError(res, `${req.method} ${req.path}`, err);
  });

  async function ensureCadDrawingsSchema() {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS cad_drawings (
        id SERIAL PRIMARY KEY,
        project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        name VARCHAR(160) NOT NULL,
        units VARCHAR(16) NOT NULL DEFAULT 'unitless',
        crs VARCHAR(40),
        layers JSONB NOT NULL DEFAULT '[]'::jsonb,
        entities JSONB NOT NULL DEFAULT '[]'::jsonb,
        entity_count INTEGER NOT NULL DEFAULT 0,
        source VARCHAR(16) NOT NULL DEFAULT 'native',
        created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
        updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);
    await pool.query('CREATE INDEX IF NOT EXISTS idx_cad_drawings_project ON cad_drawings(project_id)');
  }

  // --------------------------------------------------------------------------- Helpers

  function actorId(req) {
    return req.userId || (req.user && req.user.id) || null;
  }

  function rowToSummary(row) {
    return {
      id: row.id,
      projectId: row.project_id,
      name: row.name,
      units: row.units,
      crs: row.crs || null,
      layerCount: Array.isArray(row.layers) ? row.layers.length : 0,
      entityCount: row.entity_count,
      source: row.source,
      createdAt: row.created_at,
      updatedAt: row.updated_at
    };
  }

  function rowToDrawing(row) {
    return {
      ...rowToSummary(row),
      format: DRAWING_FORMAT,
      version: DRAWING_VERSION,
      layers: Array.isArray(row.layers) ? row.layers : [],
      entities: Array.isArray(row.entities) ? row.entities : []
    };
  }

  // Accept { name, units, crs, layers, entities } or { name, drawing: { ... } }.
  function documentFromBody(body) {
    const source = body && typeof body.drawing === 'object' && body.drawing !== null && !Array.isArray(body.drawing)
      ? body.drawing
      : (body || {});
    const merged = { ...source };
    if (body && typeof body.name === 'string' && body.name.trim()) merged.name = body.name;
    if (body && body.crs !== undefined && merged.crs === undefined) merged.crs = body.crs;
    return normalizeDrawing(merged);
  }

  function fileSlug(name) {
    return String(name || '')
      .replace(/\.[^.]+$/, '')
      .replace(/[^a-z0-9._-]+/gi, '-')
      .replace(/^-+|-+$/g, '')
      .toLowerCase()
      .slice(0, 60) || 'drawing';
  }

  function importFormat(body) {
    const fileName = String(body.fileName || '').trim().toLowerCase();
    if (fileName.endsWith('.dxf')) return 'dxf';
    if (fileName.endsWith('.stproj') || fileName.endsWith('.json')) return 'stproj';
    const requested = String(body.format || '').trim().toLowerCase();
    if (requested === 'dxf' || requested === 'stproj') return requested;
    if (requested) throw new CadDrawingError('format must be dxf or stproj.');
    return String(body.content || '').trimStart().startsWith('{') ? 'stproj' : 'dxf';
  }

  async function loadDrawing(projectId, drawingId) {
    const id = Number(drawingId);
    if (!Number.isInteger(id) || id <= 0) return null;
    const result = await pool.query(
      'SELECT * FROM cad_drawings WHERE id = $1 AND project_id = $2',
      [id, projectId]
    );
    return result.rows[0] || null;
  }

  async function insertDrawing(req, document, source) {
    const result = await pool.query(
      `INSERT INTO cad_drawings (project_id, name, units, crs, layers, entities, entity_count, source, created_by, updated_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $9)
       RETURNING *`,
      [
        req.projectId,
        document.name,
        document.units,
        document.crs,
        JSON.stringify(document.layers),
        JSON.stringify(document.entities),
        document.entities.length,
        source,
        actorId(req)
      ]
    );
    return result.rows[0];
  }

  // --------------------------------------------------------------------------- Routes

  app.get('/api/cad/drawings/:projectId', verifyToken, requireProjectAccess(req => req.params.projectId), asyncHandler(async (req, res) => {
    const result = await pool.query(
      'SELECT * FROM cad_drawings WHERE project_id = $1 ORDER BY updated_at DESC, id DESC',
      [req.projectId]
    );
    res.json({ drawings: result.rows.map(rowToSummary), count: result.rows.length });
  }));

  app.post('/api/cad/drawings/:projectId', verifyToken, requireProjectAccess(req => req.params.projectId), asyncHandler(async (req, res) => {
    if (!req.body || typeof req.body !== 'object') throw new CadDrawingError('A drawing body is required.');
    const document = documentFromBody(req.body);
    const row = await insertDrawing(req, document, 'native');
    res.status(201).json(rowToDrawing(row));
  }));

  // Import must be registered before the :drawingId routes? The paths differ ("import" is a
  // fixed segment, "export" sits under :drawingId), so there is no conflict.
  app.post('/api/cad/drawings/:projectId/import', verifyToken, requireProjectAccess(req => req.params.projectId), asyncHandler(async (req, res) => {
    const body = req.body || {};
    const content = typeof body.content === 'string' ? body.content : '';
    if (!content.trim()) throw new CadDrawingError('Provide the drawing text in content.');
    if (Buffer.byteLength(content, 'utf8') > MAX_IMPORT_BYTES) {
      throw new CadDrawingError('The drawing file is larger than 20 MB.', 413);
    }

    const format = importFormat(body);
    const fileName = String(body.fileName || '').trim();
    const fallbackName = fileName.replace(/\.[^.]+$/, '').trim() || (format === 'dxf' ? 'Imported DXF' : 'Imported drawing');
    const rawName = typeof body.name === 'string' && body.name.trim() ? body.name.trim() : '';
    if (rawName && rawName.length > MAX_NAME_LENGTH) {
      throw new CadDrawingError(`The drawing name can have at most ${MAX_NAME_LENGTH} characters.`);
    }

    let document;
    if (format === 'dxf') {
      document = drawingFromDxf(content, { name: rawName, fallbackName, crs: body.crs });
    } else {
      document = parseStproj(content, { name: rawName || fallbackName });
    }

    const row = await insertDrawing(req, document, format);
    res.status(201).json(rowToDrawing(row));
  }));

  app.get('/api/cad/drawings/:projectId/:drawingId', verifyToken, requireProjectAccess(req => req.params.projectId), asyncHandler(async (req, res) => {
    const row = await loadDrawing(req.projectId, req.params.drawingId);
    if (!row) return res.status(404).json({ error: 'Drawing not found in this project.' });
    res.json(rowToDrawing(row));
  }));

  app.put('/api/cad/drawings/:projectId/:drawingId', verifyToken, requireProjectAccess(req => req.params.projectId), asyncHandler(async (req, res) => {
    const id = Number(req.params.drawingId);
    if (!Number.isInteger(id) || id <= 0) return res.status(404).json({ error: 'Drawing not found in this project.' });
    if (!req.body || typeof req.body !== 'object') throw new CadDrawingError('A drawing body is required.');
    const document = documentFromBody(req.body);

    const result = await pool.query(
      `UPDATE cad_drawings
          SET name = $3, units = $4, crs = $5, layers = $6, entities = $7,
              entity_count = $8, updated_by = $9, updated_at = CURRENT_TIMESTAMP
        WHERE id = $1 AND project_id = $2
        RETURNING *`,
      [
        id,
        req.projectId,
        document.name,
        document.units,
        document.crs,
        JSON.stringify(document.layers),
        JSON.stringify(document.entities),
        document.entities.length,
        actorId(req)
      ]
    );
    if (!result.rows.length) return res.status(404).json({ error: 'Drawing not found in this project.' });
    res.json(rowToDrawing(result.rows[0]));
  }));

  app.delete('/api/cad/drawings/:projectId/:drawingId', verifyToken, requireProjectAccess(req => req.params.projectId), asyncHandler(async (req, res) => {
    const result = await pool.query(
      'DELETE FROM cad_drawings WHERE id = $1 AND project_id = $2',
      [Number(req.params.drawingId), req.projectId]
    );
    if (!result.rowCount) return res.status(404).json({ error: 'Drawing not found in this project.' });
    res.json({ success: true, deleted: 1, id: Number(req.params.drawingId) });
  }));

  app.get('/api/cad/drawings/:projectId/:drawingId/export/dxf', verifyToken, requireProjectAccess(req => req.params.projectId), asyncHandler(async (req, res) => {
    const row = await loadDrawing(req.projectId, req.params.drawingId);
    if (!row) return res.status(404).json({ error: 'Drawing not found in this project.' });
    const dxf = drawingToDxf(rowToDrawing(row));
    res.setHeader('Content-Type', 'application/dxf; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${fileSlug(row.name)}.dxf"`);
    res.send(dxf);
  }));

  app.get('/api/cad/drawings/:projectId/:drawingId/export/stproj', verifyToken, requireProjectAccess(req => req.params.projectId), asyncHandler(async (req, res) => {
    const row = await loadDrawing(req.projectId, req.params.drawingId);
    if (!row) return res.status(404).json({ error: 'Drawing not found in this project.' });
    const text = serializeStproj(rowToDrawing(row));
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${fileSlug(row.name)}.stproj"`);
    res.send(text);
  }));

  return { ensureCadDrawingsSchema };
};

module.exports.CadDrawingError = CadDrawingError;
module.exports.MAX_IMPORT_BYTES = MAX_IMPORT_BYTES;
