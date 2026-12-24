#!/usr/bin/env node
'use strict';

/**
 * Repeatable PostgreSQL setup for SiteTrackerPro.
 *
 * Usage (from the repository root or backend/):
 *   node backend/scripts/db-setup.js migrate
 *   node backend/scripts/db-setup.js status
 *   NODE_ENV=development SEED_PASSWORD='<12+ chars>' node backend/scripts/db-setup.js seed
 *   NODE_ENV=test SEED_PASSWORD='<12+ chars>' node backend/scripts/db-setup.js seed
 *
 * Connection settings come from the environment:
 *   DATABASE_URL, or DB_USER / DB_PASSWORD / DB_HOST / DB_PORT / DB_NAME.
 * backend/.env is loaded when present. No secret is stored in this file.
 *
 * Environments are kept apart on purpose:
 *   - migrate runs in any environment.
 *   - seed refuses production, and in test mode requires a database name ending in _test.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { Client } = require('pg');
const bcrypt = require('bcryptjs');

const BACKEND_DIR = path.resolve(__dirname, '..');
const REPO_DIR = path.resolve(BACKEND_DIR, '..');
const DATABASE_DIR = path.join(REPO_DIR, 'database');
const BASELINE_SQL = path.join(DATABASE_DIR, 'schema.sql');
const MIGRATIONS_DIR = path.join(DATABASE_DIR, 'migrations');
const LOCK_KEY = 727001;

try {
  require('dotenv').config({ path: path.join(BACKEND_DIR, '.env') });
} catch (err) {
  // dotenv is optional when the environment supplies the variables.
}

function connectionConfig(env = process.env) {
  const url = String(env.DATABASE_URL || '').trim();
  if (url) return { connectionString: url };
  if (!env.DB_NAME) throw new Error('Set DB_NAME (or DATABASE_URL) before running database setup.');
  return {
    user: env.DB_USER || undefined,
    password: env.DB_PASSWORD || undefined,
    host: env.DB_HOST || '127.0.0.1',
    port: Number(env.DB_PORT || 5432),
    database: env.DB_NAME
  };
}

function maskConfig(env = process.env) {
  const config = connectionConfig(env);
  if (config.connectionString) return config.connectionString.replace(/:\/\/[^@]*@/, '://***@');
  return `${config.user || 'default'}@${config.host}:${config.port}/${config.database}`;
}

function migrationFiles() {
  if (!fs.existsSync(MIGRATIONS_DIR)) return [];
  return fs.readdirSync(MIGRATIONS_DIR)
    .filter(name => /^\d+_[\w-]+\.sql$/.test(name))
    .sort()
    .map(name => ({
      version: name.split('_')[0],
      name,
      file: path.join(MIGRATIONS_DIR, name)
    }));
}

async function ensureMigrationTable(client) {
  await client.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
}

async function appliedVersions(client) {
  const result = await client.query('SELECT version FROM schema_migrations');
  return new Set(result.rows.map(row => row.version));
}

async function runMigrations(client, { log = console.log } = {}) {
  await ensureMigrationTable(client);
  await client.query('SELECT pg_advisory_lock($1)', [LOCK_KEY]);
  try {
    const applied = await appliedVersions(client);
    const done = [];

    if (!applied.has('0001')) {
      await client.query('BEGIN');
      try {
        await client.query(fs.readFileSync(BASELINE_SQL, 'utf8'));
        await client.query(
          'INSERT INTO schema_migrations (version, name) VALUES ($1, $2)',
          ['0001', 'schema.sql baseline']
        );
        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      }
      applied.add('0001');
      done.push('0001 (schema.sql baseline)');
      log('Applied 0001 (schema.sql baseline)');
    }

    for (const migration of migrationFiles()) {
      if (applied.has(migration.version)) continue;
      await client.query('BEGIN');
      try {
        await client.query(fs.readFileSync(migration.file, 'utf8'));
        await client.query(
          'INSERT INTO schema_migrations (version, name) VALUES ($1, $2)',
          [migration.version, migration.name]
        );
        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK');
        throw new Error(`Migration ${migration.name} failed: ${err.message}`);
      }
      applied.add(migration.version);
      done.push(`${migration.version} (${migration.name})`);
      log(`Applied ${migration.version} (${migration.name})`);
    }

    if (done.length === 0) log('Database schema is already current.');
    return done;
  } finally {
    await client.query('SELECT pg_advisory_unlock($1)', [LOCK_KEY]);
  }
}

async function migrationStatus(client, { log = console.log } = {}) {
  await ensureMigrationTable(client);
  const applied = await appliedVersions(client);
  const rows = [];
  rows.push({ version: '0001', name: 'schema.sql baseline', applied: applied.has('0001') });
  for (const migration of migrationFiles()) {
    rows.push({ version: migration.version, name: migration.name, applied: applied.has(migration.version) });
  }
  rows.forEach(row => log(`${row.applied ? 'applied' : 'PENDING'}  ${row.version}  ${row.name}`));
  return rows;
}

function seedProfile(env) {
  const nodeEnv = String(env.NODE_ENV || 'development').toLowerCase();
  if (nodeEnv === 'production') {
    throw new Error('Seed data is not allowed when NODE_ENV=production.');
  }
  if (nodeEnv === 'test') {
    const dbName = String(env.DB_NAME || '').trim();
    if (!/_test$/.test(dbName)) {
      throw new Error('Test seeding needs a separate database whose name ends in _test.');
    }
    return {
      env: 'test',
      domain: 'test.example.com',
      users: [
        { local: 'owner', role: 'analyst', fullName: 'CAD Test Owner' },
        { local: 'other', role: 'analyst', fullName: 'CAD Test Other Analyst' },
        { local: 'viewer', role: 'viewer', fullName: 'CAD Test Viewer' },
        { local: 'admin', role: 'admin', fullName: 'CAD Test Admin' }
      ],
      projectName: 'CAD Test Project',
      otherProjectName: 'Other Test Project',
      sampleDrawingName: 'Test seed drawing'
    };
  }
  return {
    env: 'development',
    domain: 'dev.example.com',
    users: [
      { local: 'analyst', role: 'analyst', fullName: 'Dev Analyst' },
      { local: 'other', role: 'analyst', fullName: 'Dev Other Analyst' },
      { local: 'viewer', role: 'viewer', fullName: 'Dev Viewer' },
      { local: 'admin', role: 'admin', fullName: 'Dev Admin' }
    ],
    projectName: 'Dev CAD Project',
    otherProjectName: 'Dev Other Project',
    sampleDrawingName: 'Dev sample drawing'
  };
}

function seedPassword(env) {
  const password = String(env.SEED_PASSWORD || '');
  if (password.length < 12) {
    throw new Error('Set SEED_PASSWORD to at least 12 characters. The value is not stored in the repository.');
  }
  return password;
}

async function upsertUser(client, { email, passwordHash, fullName, role }) {
  const result = await client.query(
    `INSERT INTO users (email, password, full_name, role)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (email) DO UPDATE
       SET password = EXCLUDED.password,
           full_name = EXCLUDED.full_name,
           role = EXCLUDED.role
     RETURNING id, email, role`,
    [email, passwordHash, fullName, role]
  );
  return result.rows[0];
}

async function ensureProject(client, { userId, name, description }) {
  const existing = await client.query(
    'SELECT id FROM projects WHERE user_id = $1 AND name = $2 ORDER BY id LIMIT 1',
    [userId, name]
  );
  if (existing.rows.length) return existing.rows[0];
  const inserted = await client.query(
    'INSERT INTO projects (user_id, name, description) VALUES ($1, $2, $3) RETURNING id',
    [userId, name, description]
  );
  return inserted.rows[0];
}

async function ensureSampleDrawing(client, { projectId, userId, name }) {
  const existing = await client.query(
    'SELECT id FROM cad_drawings WHERE project_id = $1 AND name = $2 ORDER BY id LIMIT 1',
    [projectId, name]
  );
  if (existing.rows.length) return existing.rows[0];

  const layers = [
    { name: '0', color: '#e2e8f0', visible: true, locked: false, lineType: 'continuous' },
    { name: 'SITE', color: '#00d4b8', visible: true, locked: false, lineType: 'continuous' }
  ];
  const entities = [
    { id: 'e1', type: 'polyline', layer: 'SITE', vertices: [[0, 0], [20, 0], [20, 12], [0, 12]], closed: true },
    { id: 'e2', type: 'line', layer: 'SITE', start: [0, 0], end: [20, 12] },
    { id: 'e3', type: 'circle', layer: '0', center: [10, 6], radius: 2 }
  ];
  const inserted = await client.query(
    `INSERT INTO cad_drawings
       (project_id, name, units, crs, layers, entities, entity_count, source, created_by, updated_by)
     VALUES ($1, $2, 'm', NULL, $3, $4, $5, 'native', $6, $6)
     RETURNING id`,
    [projectId, name, JSON.stringify(layers), JSON.stringify(entities), entities.length, userId]
  );
  return inserted.rows[0];
}

async function seedDatabase(client, { env = process.env, log = console.log } = {}) {
  const profile = seedProfile(env);
  const password = seedPassword(env);
  const passwordHash = await bcrypt.hash(password, 10);

  await client.query('SELECT pg_advisory_lock($1)', [LOCK_KEY]);
  try {
    const seededUsers = {};
    for (const user of profile.users) {
      const email = `${user.local}@${profile.domain}`;
      const row = await upsertUser(client, {
        email,
        passwordHash,
        fullName: user.fullName,
        role: user.role
      });
      seededUsers[user.local] = row;
      log(`Seeded user ${email} (${row.role})`);
    }

    const owner = seededUsers[profile.users[0].local];
    const other = seededUsers.other;

    const project = await ensureProject(client, {
      userId: owner.id,
      name: profile.projectName,
      description: `${profile.env} seed project for CAD and authorization checks`
    });
    const otherProject = await ensureProject(client, {
      userId: other.id,
      name: profile.otherProjectName,
      description: `${profile.env} seed project owned by another analyst`
    });
    const drawing = await ensureSampleDrawing(client, {
      projectId: project.id,
      userId: owner.id,
      name: profile.sampleDrawingName
    });

    log(`Seeded project "${profile.projectName}" (id ${project.id}) with drawing "${profile.sampleDrawingName}" (id ${drawing.id})`);
    log(`Seeded project "${profile.otherProjectName}" (id ${otherProject.id}) for ${other.email}`);
    return {
      env: profile.env,
      users: Object.values(seededUsers).map(row => ({ id: row.id, email: row.email, role: row.role })),
      project,
      otherProject,
      drawing
    };
  } finally {
    await client.query('SELECT pg_advisory_unlock($1)', [LOCK_KEY]);
  }
}

function usage() {
  console.log([
    'SiteTrackerPro database setup',
    '',
    '  node backend/scripts/db-setup.js migrate   Apply schema and pending migrations',
    '  node backend/scripts/db-setup.js status    Show applied and pending migrations',
    '  node backend/scripts/db-setup.js seed      Insert dev/test seed users and projects',
    '',
    'Seed needs SEED_PASSWORD (12+ characters). Seed refuses NODE_ENV=production.',
    'Test seed needs NODE_ENV=test and a DB_NAME ending in _test.',
    'Connection: DATABASE_URL, or DB_USER / DB_PASSWORD / DB_HOST / DB_PORT / DB_NAME.'
  ].join('\n'));
}

async function main(argv = process.argv.slice(2), env = process.env) {
  const command = argv[0];
  if (!command || command === '--help' || command === '-h') {
    usage();
    return;
  }
  if (!['migrate', 'status', 'seed'].includes(command)) {
    usage();
    throw new Error(`Unknown command: ${command}`);
  }

  const client = new Client(connectionConfig(env));
  await client.connect();
  try {
    if (command === 'migrate') {
      await runMigrations(client);
    } else if (command === 'status') {
      await migrationStatus(client);
    } else if (command === 'seed') {
      await seedDatabase(client, { env });
    }
  } finally {
    await client.end();
  }
}

if (require.main === module) {
  main().catch(err => {
    console.error('Database setup failed:', err.message);
    process.exit(1);
  });
}

module.exports = {
  connectionConfig,
  maskConfig,
  migrationFiles,
  runMigrations,
  migrationStatus,
  seedDatabase,
  seedProfile,
  LOCK_KEY,
  // Kept so callers can build a deterministic test hash without importing bcrypt again.
  randomPassword: () => crypto.randomBytes(18).toString('base64url')
};
