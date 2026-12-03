'use strict';

/**
 * Append-only audit trail for the whole installation.
 *
 * Why it exists: once more than one person has an account, "who deleted that dataset?"
 * and "who made him an admin?" have to be answerable from inside the app. A console log
 * answers neither - it is gone after a deploy, and on a host without a shell nobody can
 * read it at all.
 *
 * Two rules hold this together:
 *
 *   1. Recording never fails the action it describes. A missing table or a full disk must
 *      not stop somebody signing in or uploading: the failure is logged as a warning and
 *      the request continues. An audit trail that takes the product down with it gets
 *      switched off, and then there is no trail.
 *
 *   2. Nothing secret is stored. No passwords, no tokens, no file contents. Only what
 *      happened, to what, and by whom.
 *
 * The actor is stored twice on purpose: the foreign key for joins while the account exists,
 * and a snapshot of name/email/role so the history still reads correctly after a person is
 * renamed or removed. control_point_status_history already follows this rule.
 */

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;
const MAX_SUMMARY = 500;
const MAX_DETAIL = 2000;
const MAX_TEXT = 300;

// One vocabulary for the whole app. The screen groups by the prefix ('auth.', 'upload.',
// 'delete.', 'user.'), so adding a new event needs no change in the browser.
const ACTIONS = {
  LOGIN: 'auth.login',
  LOGIN_FAILED: 'auth.login_failed',
  MFA_LOGIN: 'auth.mfa_login',
  MFA_ENABLED: 'auth.mfa_enabled',
  MFA_DISABLED: 'auth.mfa_disabled',
  USER_CREATED: 'user.created',
  ROLE_CHANGED: 'user.role_changed',
  UPLOAD_BIM: 'upload.bim',
  UPLOAD_TERRAIN: 'upload.terrain',
  MARKET_PRICE_SYNC: 'market.price_sync',
  MACHINERY_LOG: 'machinery.log',
  FRAUD_CHECK: 'fraud.check',
  UPLOAD_GIS_DATASET: 'upload.gis_dataset',
  UPLOAD_SURVEY_POINTS: 'upload.survey_points',
  UPLOAD_CONTROL_POINTS: 'upload.control_points',
  DELETE_PROJECT: 'delete.project',
  DELETE_BIM_COMPONENTS: 'delete.bim_components',
  DELETE_GIS_DATASET: 'delete.gis_dataset',
  DELETE_GIS_QUERY: 'delete.gis_query',
  DELETE_ALIGNMENT_POINT: 'delete.alignment_point',
  // Recorded by the retention job, so a gap in the history is explained by an entry in it.
  PURGE: 'audit.purge'
};

// The same wording the screen uses, kept server-side so the CSV reads like the app instead of
// like a code book ('auth.login' means nothing to the client receiving the file).
const ACTION_LABELS = {
  'auth.login': 'Signed in',
  'auth.login_failed': 'Failed sign-in',
  'auth.mfa_login': 'Signed in with authenticator',
  'auth.mfa_enabled': 'Two-factor turned on',
  'auth.mfa_disabled': 'Two-factor turned off',
  'user.created': 'Account created',
  'user.role_changed': 'Role changed',
  'upload.bim': 'BIM / take-off upload',
  'upload.terrain': 'Terrain baseline attached',
  'market.price_sync': 'Market prices synchronized',
  'machinery.log': 'Machinery fleet log recorded',
  'fraud.check': 'Invoice risk check completed',
  'upload.gis_dataset': 'GIS dataset upload',
  'upload.survey_points': 'Survey points upload',
  'upload.control_points': 'Control points upload',
  'delete.project': 'Project deleted',
  'delete.bim_components': 'Take-off rows deleted',
  'delete.gis_dataset': 'GIS dataset deleted',
  'delete.gis_query': 'Saved query deleted',
  'delete.alignment_point': 'Alignment point deleted',
  'audit.purge': 'Old audit entries removed'
};

// A download is opened on somebody else's machine and has to be a complete document, so it is
// not paged. The cap is only there so a decade-old trail cannot exhaust the instance's memory;
// a client needing more than this exports month by month using the date filters.
const EXPORT_LIMIT = 20000;

// ======================= RETENTION =======================
// The trail is append-only apart from one job: entries older than the retention window are
// deleted, so "who deleted that dataset?" stays answerable for a couple of years without the
// table growing for ever. Two years covers a dispute, an audit or a handover; a client who
// needs a longer paper trail raises AUDIT_RETENTION_DAYS rather than the code.
const DEFAULT_RETENTION_DAYS = 730;
// Anything shorter than a month would let a retention typo erase recent work, so it is floored.
const MIN_RETENTION_DAYS = 30;
// PostgreSQL deletes and the rows they free both have to fit in memory at once, so the purge
// walks the table in batches instead of issuing one DELETE over everything that expired.
const PURGE_BATCH_SIZE = 5000;
const MAX_PURGE_BATCHES = 40;

/**
 * AUDIT_RETENTION_DAYS as a number of days. Empty or unreadable falls back to the default;
 * 0 means keep everything, which is the whole opt-out.
 */
function retentionDays(env = process.env) {
  const raw = env && env.AUDIT_RETENTION_DAYS;
  if (raw === undefined || raw === null || String(raw).trim() === '') return DEFAULT_RETENTION_DAYS;
  const days = Number.parseInt(String(raw).trim(), 10);
  if (!Number.isInteger(days) || days < 0) return DEFAULT_RETENTION_DAYS;
  if (days === 0) return 0;
  return Math.max(days, MIN_RETENTION_DAYS);
}

/**
 * Deletes entries older than the window, in batches, and reports how many went. Callers log
 * the count and record it as an event; a failure here must not stop the app, so it throws and
 * the job decides.
 */
async function purgeExpired(db, { days = retentionDays(), now = new Date(), batchSize = PURGE_BATCH_SIZE } = {}) {
  if (!days) return { deleted: 0, cutoff: null };

  const cutoff = new Date(now.getTime() - days * 24 * 60 * 60 * 1000);
  let deleted = 0;

  for (let batch = 0; batch < MAX_PURGE_BATCHES; batch += 1) {
    const result = await db.query(
      `DELETE FROM audit_events
        WHERE id IN (
          SELECT id FROM audit_events WHERE created_at < $1 ORDER BY created_at, id LIMIT $2
        )`,
      [cutoff, batchSize]
    );
    const removed = result && typeof result.rowCount === 'number' ? result.rowCount : 0;
    deleted += removed;
    // A short batch means the expired range is empty; anything else would delete the same
    // rows again and cost a round trip per row.
    if (removed < batchSize) break;
  }

  return { deleted, cutoff };
}

function clip(value, max) {
  if (value === null || value === undefined) return null;
  const text = String(value);
  return text.length > max ? text.slice(0, max - 1) + '…' : text;
}

async function ensureAuditSchema(db) {
  await db.query(`
    CREATE TABLE IF NOT EXISTS audit_events (
      id BIGSERIAL PRIMARY KEY,
      actor_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      actor_email VARCHAR(255),
      actor_name VARCHAR(255),
      actor_role VARCHAR(20),
      action VARCHAR(40) NOT NULL,
      outcome VARCHAR(12) NOT NULL DEFAULT 'success',
      target_type VARCHAR(30),
      target_id VARCHAR(120),
      project_id INTEGER,
      summary VARCHAR(500) NOT NULL,
      detail TEXT,
      ip VARCHAR(60),
      user_agent VARCHAR(300),
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `);
  // The screen always reads newest-first; the other two cover the two filters people
  // actually use (one person's history, one kind of event).
  await db.query('CREATE INDEX IF NOT EXISTS idx_audit_events_created ON audit_events(created_at DESC)');
  await db.query('CREATE INDEX IF NOT EXISTS idx_audit_events_actor ON audit_events(actor_id, created_at DESC)');
  await db.query('CREATE INDEX IF NOT EXISTS idx_audit_events_action ON audit_events(action, created_at DESC)');
}

/**
 * The address and browser of the request. Behind Render's proxy req.ip is the client once
 * TRUST_PROXY is set, which the deployment sets; the fallback is the socket address.
 */
function clientFacts(req) {
  if (!req) return { ip: null, userAgent: null };
  const socketAddress = req.socket && req.socket.remoteAddress ? req.socket.remoteAddress : null;
  const agent = typeof req.get === 'function' ? req.get('user-agent') : null;
  return {
    ip: clip(req.ip || socketAddress, 60),
    userAgent: clip(agent, 300)
  };
}

/**
 * Appends one event. Never throws: a failure is a warning in the log, not an error for the
 * person who was actually trying to sign in or upload something.
 */
async function record(db, event) {
  const options = event || {};
  const facts = options.req ? clientFacts(options.req) : { ip: options.ip || null, userAgent: options.userAgent || null };
  const actorId = Number.isInteger(options.actorId)
    ? options.actorId
    : (Number.isInteger(options.userId) ? options.userId : null);

  let detail = null;
  if (options.detail !== undefined && options.detail !== null) {
    try {
      detail = clip(JSON.stringify(options.detail), MAX_DETAIL);
    } catch (err) {
      detail = null;
    }
  }

  try {
    await db.query(
      `INSERT INTO audit_events
         (actor_id, actor_email, actor_name, actor_role, action, outcome,
          target_type, target_id, project_id, summary, detail, ip, user_agent)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
      [
        actorId,
        clip(options.actorEmail, 255),
        clip(options.actorName, 255),
        clip(options.actorRole, 20),
        clip(options.action, 40),
        clip(options.outcome || 'success', 12),
        clip(options.targetType, 30),
        clip(options.targetId === undefined || options.targetId === null ? null : String(options.targetId), 120),
        Number.isInteger(options.projectId) ? options.projectId : null,
        clip(options.summary || options.action || 'event', MAX_SUMMARY),
        detail,
        clip(facts.ip, 60),
        clip(facts.userAgent, 300)
      ]
    );
  } catch (err) {
    console.warn('audit: could not record "' + (options.action || 'event') + '":', err.message || err);
  }
}

function normaliseLimit(value) {
  const parsed = Number.parseInt(value, 10);
  if (!Number.isInteger(parsed) || parsed <= 0) return DEFAULT_LIMIT;
  return Math.min(parsed, MAX_LIMIT);
}

function normaliseOffset(value) {
  const parsed = Number.parseInt(value, 10);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : 0;
}

function asDate(value) {
  if (!value) return null;
  const parsed = new Date(String(value));
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

/**
 * Builds the WHERE clause for a list request. `action` may be exact ('delete.project') or a
 * whole family ending in a dot ('upload.'), which is what the screen's group filter sends.
 */
function buildFilter({ action, actor, projectId, from, to }) {
  const conditions = [];
  const params = [];

  if (action) {
    const value = String(action).trim();
    if (value) {
      params.push(value.endsWith('.') ? value + '%' : value);
      conditions.push(value.endsWith('.')
        ? `action LIKE $${params.length}`
        : `action = $${params.length}`);
    }
  }

  if (actor) {
    const term = '%' + String(actor).trim() + '%';
    if (term !== '%%') {
      params.push(term);
      conditions.push(`(actor_email ILIKE $${params.length} OR actor_name ILIKE $${params.length})`);
    }
  }

  const project = Number.parseInt(projectId, 10);
  if (Number.isInteger(project) && project > 0) {
    params.push(project);
    conditions.push(`project_id = $${params.length}`);
  }

  const since = asDate(from);
  if (since) {
    params.push(since);
    conditions.push(`created_at >= $${params.length}`);
  }

  const until = asDate(to);
  if (until) {
    params.push(until);
    conditions.push(`created_at <= $${params.length}`);
  }

  return {
    where: conditions.length ? 'WHERE ' + conditions.join(' AND ') : '',
    params
  };
}

const SELECT_COLUMNS = `
  id, actor_id, actor_email, actor_name, actor_role, action, outcome,
  target_type, target_id, project_id, summary, detail, ip, user_agent, created_at
`;

function shape(row) {
  let detail = null;
  if (row.detail) {
    try {
      detail = JSON.parse(row.detail);
    } catch (err) {
      detail = null;
    }
  }
  return {
    id: Number(row.id),
    actorId: row.actor_id === null || row.actor_id === undefined ? null : Number(row.actor_id),
    actorEmail: row.actor_email,
    actorName: row.actor_name,
    actorRole: row.actor_role,
    action: row.action,
    outcome: row.outcome,
    targetType: row.target_type,
    targetId: row.target_id,
    projectId: row.project_id === null || row.project_id === undefined ? null : Number(row.project_id),
    summary: row.summary,
    detail,
    ip: row.ip,
    userAgent: row.user_agent,
    createdAt: row.created_at
  };
}

/**
 * One page of the trail, newest first, plus the total so the screen can say "50 of 312"
 * and know when to stop asking.
 */
async function listEvents(db, options = {}) {
  const limit = normaliseLimit(options.limit);
  const offset = normaliseOffset(options.offset);
  const { where, params } = buildFilter(options);

  const counted = await db.query(`SELECT COUNT(*)::int AS total FROM audit_events ${where}`, params);
  const total = counted.rows && counted.rows[0] ? Number(counted.rows[0].total) : 0;

  const pageParams = params.concat([limit, offset]);
  const result = await db.query(
    `SELECT ${SELECT_COLUMNS}
       FROM audit_events
       ${where}
       ORDER BY created_at DESC, id DESC
       LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
    pageParams
  );

  return {
    events: (result.rows || []).map(shape),
    total,
    limit,
    offset,
    hasMore: offset + (result.rows || []).length < total
  };
}

// ======================= CSV EXPORT =======================
// Excel decides a cell's type by its first character: '=' or '+' at the start of a summary
// turns the text into a formula and can run when the file is opened. Nothing in the trail
// legitimately starts with those, so they are escaped to text before quoting.
function csvCell(value) {
  if (value === null || value === undefined) return '';
  let text = String(value);
  if (/^[=+\-@\t\r]/.test(text)) text = "'" + text;
  return /[",\r\n]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text;
}

function isoWhen(value) {
  if (!value) return '';
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? String(value) : date.toISOString();
}

const CSV_COLUMNS = [
  { header: 'When (UTC)', value: event => isoWhen(event.createdAt) },
  { header: 'Event', value: event => ACTION_LABELS[event.action] || event.action },
  { header: 'Outcome', value: event => event.outcome || '' },
  { header: 'Who', value: event => event.actorName || '' },
  { header: 'Email', value: event => event.actorEmail || '' },
  { header: 'Role', value: event => event.actorRole || '' },
  { header: 'What happened', value: event => event.summary || '' },
  { header: 'Project', value: event => (event.projectId === null || event.projectId === undefined ? '' : 'Project ' + event.projectId) },
  { header: 'Target', value: event => [event.targetType, event.targetId].filter(Boolean).join(' ') },
  { header: 'IP address', value: event => event.ip || '' },
  { header: 'Browser', value: event => event.userAgent || '' },
  { header: 'Detail', value: event => (event.detail ? JSON.stringify(event.detail) : '') }
];

/**
 * The whole filtered trail as CSV text. No byte-order mark here: the browser's download helper
 * adds it, which is where every other export in the app gets it too.
 */
function toCsv(events) {
  const lines = [CSV_COLUMNS.map(column => csvCell(column.header)).join(',')];
  for (const event of events || []) {
    lines.push(CSV_COLUMNS.map(column => csvCell(column.value(event))).join(','));
  }
  return lines.join('\r\n') + '\r\n';
}

function exportFilename(now = new Date()) {
  return 'sitetrackerpro-audit-' + now.toISOString().slice(0, 10) + '.csv';
}

/**
 * Every event matching the filters, newest first, up to the export cap. No count query: the file
 * is generated from the rows themselves, so a second round trip would only add latency.
 */
async function exportEvents(db, options = {}) {
  const { where, params } = buildFilter(options);
  const result = await db.query(
    `SELECT ${SELECT_COLUMNS}
       FROM audit_events
       ${where}
       ORDER BY created_at DESC, id DESC
       LIMIT $${params.length + 1}`,
    params.concat([EXPORT_LIMIT])
  );
  const events = (result.rows || []).map(shape);
  return { events, truncated: events.length >= EXPORT_LIMIT };
}

module.exports = {
  ACTIONS,
  ACTION_LABELS,
  EXPORT_LIMIT,
  DEFAULT_RETENTION_DAYS,
  MIN_RETENTION_DAYS,
  PURGE_BATCH_SIZE,
  retentionDays,
  purgeExpired,
  toCsv,
  csvCell,
  exportEvents,
  exportFilename,
  DEFAULT_LIMIT,
  MAX_LIMIT,
  MAX_SUMMARY,
  MAX_TEXT,
  ensureAuditSchema,
  clientFacts,
  record,
  listEvents,
  buildFilter,
  normaliseLimit,
  normaliseOffset
};
