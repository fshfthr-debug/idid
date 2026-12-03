#!/usr/bin/env node
'use strict';

/**
 * Seeds the NEFAS SILK MIXED-USE G+6 reference project from a terminal.
 *
 * The browser path is POST /api/admin/seed-demo-project (see “Load Complete Nefas Silk Demo
 * Project” in the Step-by-Step Project Guide). This script does the same database work when
 * there is a shell but no signed-in session — for example while preparing a laptop for a
 * presentation.
 *
 * Usage (from the application root, where backend/ and frontend/ live):
 *
 *   node scripts/seed-nefas-silk-demo.js --email admin@example.com
 *   node scripts/seed-nefas-silk-demo.js --admin          # first admin account
 *   node scripts/seed-nefas-silk-demo.js --admin --json   # machine-readable summary
 *
 * It reads the same connection settings as the server: DATABASE_URL, or DB_USER / DB_PASSWORD /
 * DB_HOST / DB_PORT / DB_NAME, with backend/.env loaded when present.
 */

const path = require('path');

// The server loads backend/.env because it is started from backend/. This script is started from
// the application root, so point dotenv at the same file before backend/db.js reads it.
try {
  require('dotenv').config({ path: path.join(__dirname, '..', 'backend', '.env') });
} catch (err) {
  // dotenv is optional for environments that inject the variables directly.
}

const { pool } = require('../backend/db');
const { seedNefasSilkDemo, DEMO_PROJECT } = require('../backend/demo-project');

function parseArgs(argv) {
  const args = { email: '', admin: false, json: false, help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--email' || arg === '-e') {
      args.email = String(argv[i + 1] || '').trim();
      i += 1;
    } else if (arg.startsWith('--email=')) {
      args.email = arg.slice('--email='.length).trim();
    } else if (arg === '--admin') {
      args.admin = true;
    } else if (arg === '--json') {
      args.json = true;
    } else if (arg === '--help' || arg === '-h') {
      args.help = true;
    }
  }
  return args;
}

function usage() {
  console.log([
    'Seed the NEFAS SILK MIXED-USE G+6 reference project.',
    '',
    '  node scripts/seed-nefas-silk-demo.js --email admin@example.com',
    '  node scripts/seed-nefas-silk-demo.js --admin',
    '',
    'Options:',
    '  --email, -e <address>  the admin account that will own the project',
    '  --admin                use the first admin account in the database',
    '  --json                 print the full JSON summary',
    '  --help, -h             show this help',
    '',
    'The terrain DEM is not attached from the shell: open the project in Map intelligence and',
    'use “Addis Ababa baseline” once the Copernicus GeoTIFF is stored, or run the in-app button.'
  ].join('\n'));
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    usage();
    return;
  }

  const columns = 'id, email, full_name, role';
  let user = null;

  if (args.email) {
    const found = await pool.query(`SELECT ${columns} FROM users WHERE lower(email) = lower($1) LIMIT 1`, [args.email]);
    user = found.rows[0] || null;
    if (!user) {
      throw new Error(`No account is registered with ${args.email}.`);
    }
  } else {
    const found = await pool.query(`SELECT ${columns} FROM users WHERE role = 'admin' ORDER BY id LIMIT 1`);
    user = found.rows[0] || null;
    if (!user) {
      throw new Error('There is no admin account yet. Register or promote an account first, then pass --email.');
    }
  }

  if (user.role !== 'admin') {
    throw new Error(`${user.email} is a ${user.role}, not an admin. The demo project can only be seeded by an admin.`);
  }

  const result = await seedNefasSilkDemo({
    pool,
    userId: user.id,
    actor: { id: user.id, email: user.email, name: user.full_name }
  });

  if (args.json) {
    console.log(JSON.stringify({ owner: user.email, ...result }, null, 2));
    return;
  }

  const line = '─'.repeat(64);
  console.log(line);
  console.log(`  ${DEMO_PROJECT.name}`);
  console.log(`  ${result.reused ? 'Reset' : 'Created'} for ${user.email} (project #${result.project.id})`);
  console.log(line);
  console.log(`  Budget            ${Number(result.project.budget).toLocaleString('en-US')} ETB`);
  console.log(`  Location          ${result.project.location}`);
  console.log(`  Timeline          ${result.project.timeline}`);
  console.log(`  Control points    ${result.controlPoints.map(point => `${point.name} (${point.status})`).join(', ')}`);
  console.log(`  Earthworks        cut ${result.totals.cutVolume} m³ · fill ${result.totals.fillVolume} m³ · net ${result.totals.netVolume} m³`);
  console.log(`  GIS workspace     ${result.workspace.name} · ${result.dataset.name} · ${result.alignmentPairs} alignment pairs`);
  console.log(`  Take-off          ${result.takeoff.length} lines · ${result.totals.boq.toLocaleString('en-US')} ETB`);
  console.log(`  Progress          ${result.totals.physicalProgress}% · ${result.totals.budgetSpent.toLocaleString('en-US')} ETB spent`);
  console.log(`  Risk & fraud      1 approved check · 1 blocked payment (${result.blockedPayment.fraud_score}%)`);
  console.log(line);
  console.log('  Open the app, choose the project in the top bar and open Project guide.');
  console.log('  The terrain DEM is attached from Map intelligence (“Addis Ababa baseline”) once');
  console.log('  the Copernicus GeoTIFF is in storage.');
}

main()
  .catch(err => {
    console.error(`✗ ${err.message || err}`);
    process.exitCode = 1;
  })
  .finally(() => pool.end().catch(() => {}));
