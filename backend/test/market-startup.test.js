'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { startMarketEngine } = require('../market-startup');
const createMarketPricesModule = require('../market-prices');

function fakeLogger() {
  const lines = [];
  return {
    lines,
    log: (...args) => lines.push(args.join(' ')),
    error: (...args) => lines.push('ERROR ' + args.map(String).join(' '))
  };
}

test('market module exposes the interface the backend starts with', () => {
  const routes = [];
  const app = {
    post: path => routes.push(`POST ${path}`),
    get: path => routes.push(`GET ${path}`)
  };
  const market = createMarketPricesModule({
    app,
    pool: { query: async () => ({ rows: [] }) },
    verifyToken: (req, res, next) => next(),
    requireAdmin: (req, res, next) => next(),
    audit: { record: async () => {} },
    serverError: () => {}
  });

  assert.equal(typeof market.ensureMarketSchema, 'function');
  assert.equal(typeof market.scheduleSync, 'function');
  assert.equal(typeof market.syncConmart, 'function');
  assert.equal(market.PAYMENT_TERMS.CASH.tolerancePct, 0);
  assert.equal(market.PAYMENT_TERMS.CREDIT30.tolerancePct, 10);

  assert.deepEqual(routes.sort(), [
    'GET /api/market/price-stats',
    'GET /api/market/verified-suppliers',
    'POST /api/admin/sync-market-prices',
    'POST /api/kobo-price-webhook'
  ]);
});

test('ensureMarketSchema creates the market tables, indexes and view', async () => {
  const queries = [];
  const market = createMarketPricesModule({
    app: { post() {}, get() {} },
    pool: {
      query: async sql => {
        queries.push(sql.replace(/\s+/g, ' ').trim());
        return { rows: [] };
      }
    },
    verifyToken: (req, res, next) => next(),
    requireAdmin: (req, res, next) => next(),
    audit: { record: async () => {} },
    serverError: () => {}
  });

  await market.ensureMarketSchema();

  assert.ok(queries.some(q => /^CREATE TABLE IF NOT EXISTS supplier_daily_prices/.test(q)));
  assert.ok(queries.some(q => /^CREATE TABLE IF NOT EXISTS project_material_invoices/.test(q)));
  assert.ok(queries.some(q => /idx_supplier_prices_lookup/.test(q)));
  assert.ok(queries.some(q => /idx_supplier_prices_phone/.test(q)));
  assert.ok(queries.some(q => /idx_project_invoices_supplier_date/.test(q)));
  assert.ok(queries.some(q => /^CREATE OR REPLACE VIEW v_regional_price_stats/.test(q)));
});

test('startMarketEngine prepares tables and reports the scheduled sync', async () => {
  const logger = fakeLogger();
  let ensured = false;
  const market = {
    async ensureMarketSchema(pool) {
      assert.equal(pool.marker, 'db');
      ensured = true;
    },
    scheduleSync() {
      return { stop() {} };
    }
  };

  const result = await startMarketEngine({ market, pool: { marker: 'db' }, logger });

  assert.equal(ensured, true);
  assert.deepEqual(result, { scheduled: true });
  assert.ok(logger.lines.some(line => /Market price engine ready/.test(line)));
  assert.ok(logger.lines.some(line => /daily sync scheduled/.test(line)));
});

test('startMarketEngine reports when CONMART_URL leaves the scheduler off', async () => {
  const logger = fakeLogger();
  const result = await startMarketEngine({
    market: { ensureMarketSchema: async () => {}, scheduleSync: () => null },
    pool: {},
    logger
  });

  assert.deepEqual(result, { scheduled: false });
  assert.ok(logger.lines.some(line => /ready/.test(line)));
  assert.ok(logger.lines.some(line => /not scheduled/.test(line)));
  assert.ok(!logger.lines.some(line => /scheduled for/.test(line)));
});

test('startMarketEngine rejects a missing ensureMarketSchema and does not log ready', async () => {
  const logger = fakeLogger();
  await assert.rejects(
    () => startMarketEngine({ market: {}, pool: {}, logger }),
    /ensureMarketSchema\(pool\) is not available/
  );
  assert.ok(!logger.lines.some(line => /ready/.test(line)));
});

test('startMarketEngine passes the real database error to the caller', async () => {
  const logger = fakeLogger();
  const dbError = new Error('permission denied for schema public');
  await assert.rejects(
    () => startMarketEngine({
      market: {
        async ensureMarketSchema() {
          throw dbError;
        },
        scheduleSync() {
          throw new Error('must not be reached');
        }
      },
      pool: {},
      logger
    }),
    err => err === dbError
  );
  assert.ok(!logger.lines.some(line => /ready/.test(line)));
});
