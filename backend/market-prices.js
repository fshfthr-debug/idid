'use strict';

const crypto = require('crypto');
const cron = require('node-cron');
const cheerio = require('cheerio');

const text = value => String(value == null ? '' : value).trim();
const canonical = value => text(value).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
const priceNumber = value => {
  const parsed = Number(String(value == null ? '' : value).replace(/,/g, '').replace(/[^\d.eE+-]/g, ''));
  return Number.isFinite(parsed) ? parsed : NaN;
};

// Payment terms widen the ceiling an invoice is judged against. A 30-day supplier credit
// costs more than cash in Ethiopia, so the markup is allowed instead of scored as overcharge.
const PAYMENT_TERMS = Object.freeze({
  CASH: Object.freeze({ id: 'cash', label: 'Cash', tolerancePct: 0 }),
  CREDIT30: Object.freeze({ id: 'credit30', label: '30-day supplier credit', tolerancePct: 10 })
});

function recordsFromKobo(body) {
  const records = Array.isArray(body) ? body : Array.isArray(body.submissions) ? body.submissions : [body];
  return records.map((record) => {
    const sourceId = text(record._uuid || record.uuid || record._id || record.id);
    const price = priceNumber(record.price_etb ?? record.price ?? record.unit_price);
    const vatIncluded = record.vat_included === undefined && record.includes_vat === undefined
      ? true
      : String(record.vat_included ?? record.includes_vat).toLowerCase() === 'true'
        || String(record.vat_included ?? record.includes_vat) === '1';
    const material = text(record.material_type || record.material || record.item);
    const region = text(record.region || record.city || record.woreda);
    const unit = text(record.unit || record.measurement_unit);
    const observedAt = new Date(record.observed_at || record.date || record._submission_time || Date.now());
    if (!material || !region || !unit || !Number.isFinite(price) || price <= 0 || Number.isNaN(observedAt.getTime())) {
      throw new Error('Each Kobo quote needs material_type, region, unit, a positive price, and a valid observation date.');
    }
    return {
      sourceId: sourceId || crypto.createHash('sha256').update(JSON.stringify(record)).digest('hex'),
      material,
      region,
      unit,
      price: Number((vatIncluded ? price / 1.15 : price).toFixed(2)),
      supplierName: text(record.supplier_name || record.supplier) || null,
      supplierPhone: text(record.supplier_phone || record.phone) || null,
      verified: true,
      inStock: String(record.in_stock ?? record.stock_available ?? '').toLowerCase() === 'true'
        || String(record.in_stock ?? record.stock_available ?? '') === '1',
      observedAt
    };
  });
}

function createMarketPricesModule({ app, pool, verifyToken, requireAdmin, audit, serverError, koboLimiter = null }) {
  const reportError = serverError || ((res, where, err) => {
    console.error(`${where} failed:`, err.message || err);
    if (!res.headersSent) res.status(500).json({ error: 'The market-price operation failed.' });
  });
  const asyncHandler = (fn) => (req, res) => fn(req, res).catch(err => reportError(res, `${req.method} ${req.path}`, err));

  async function ensureMarketSchema() {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS supplier_daily_prices (
        id BIGSERIAL PRIMARY KEY,
        source VARCHAR(40) NOT NULL,
        source_record_id VARCHAR(160),
        material_type VARCHAR(255) NOT NULL,
        region VARCHAR(120) NOT NULL,
        unit VARCHAR(50) NOT NULL,
        price_etb NUMERIC(15,2) NOT NULL CHECK (price_etb > 0),
        supplier_name VARCHAR(255),
        supplier_phone VARCHAR(40),
        verified BOOLEAN NOT NULL DEFAULT FALSE,
        in_stock BOOLEAN NOT NULL DEFAULT FALSE,
        observed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        UNIQUE (source, source_record_id)
      )
    `);
    await pool.query(`
      CREATE TABLE IF NOT EXISTS project_material_invoices (
        id BIGSERIAL PRIMARY KEY,
        project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        supplier_name VARCHAR(255),
        supplier_phone VARCHAR(40),
        material_type VARCHAR(255) NOT NULL,
        unit VARCHAR(50),
        quantity NUMERIC(15,3) NOT NULL DEFAULT 0,
        unit_price_etb NUMERIC(15,2) NOT NULL DEFAULT 0,
        total_amount_etb NUMERIC(15,2) NOT NULL CHECK (total_amount_etb >= 0),
        payment_terms VARCHAR(20) NOT NULL DEFAULT 'cash',
        invoice_number VARCHAR(120),
        invoice_date TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        evidence_sha256 VARCHAR(64),
        created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    await pool.query('CREATE INDEX IF NOT EXISTS idx_supplier_prices_lookup ON supplier_daily_prices (material_type, region, unit, observed_at DESC)');
    await pool.query('CREATE INDEX IF NOT EXISTS idx_supplier_prices_phone ON supplier_daily_prices (supplier_phone, observed_at DESC)');
    await pool.query('CREATE INDEX IF NOT EXISTS idx_project_invoices_supplier_date ON project_material_invoices (supplier_phone, invoice_date DESC)');
    await pool.query(`
      CREATE OR REPLACE VIEW v_regional_price_stats WITH (security_invoker = true) AS
      WITH recent AS (
        SELECT material_type, region, unit, price_etb::double precision AS price, verified
          FROM supplier_daily_prices
         WHERE observed_at >= NOW() - INTERVAL '14 days'
           AND price_etb > 0
      ),
      weighted AS (
        SELECT material_type, region, unit, price, verified, FALSE AS extra_weight FROM recent
        UNION ALL
        SELECT material_type, region, unit, price, verified, TRUE AS extra_weight FROM recent WHERE verified
      ),
      medians AS (
        SELECT material_type, region, unit,
               percentile_cont(0.5) WITHIN GROUP (ORDER BY price) AS median_price,
               COUNT(*)::integer AS weighted_sample_count,
               COUNT(*) FILTER (WHERE verified AND NOT extra_weight)::integer AS verified_sample_count
          FROM weighted
         GROUP BY material_type, region, unit
      )
      SELECT m.material_type, m.region, m.unit, m.median_price,
             percentile_cont(0.5) WITHIN GROUP (ORDER BY ABS(w.price - m.median_price)) AS mad_price,
             m.weighted_sample_count, m.verified_sample_count
        FROM medians m
        JOIN weighted w USING (material_type, region, unit)
       GROUP BY m.material_type, m.region, m.unit, m.median_price,
                m.weighted_sample_count, m.verified_sample_count
    `);
  }

  async function insertQuote(quote, source) {
    return pool.query(
      `INSERT INTO supplier_daily_prices
        (source, source_record_id, material_type, region, unit, price_etb, supplier_name,
         supplier_phone, verified, in_stock, observed_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
       ON CONFLICT (source, source_record_id) DO UPDATE SET
         material_type = EXCLUDED.material_type, region = EXCLUDED.region, unit = EXCLUDED.unit,
         price_etb = EXCLUDED.price_etb, supplier_name = EXCLUDED.supplier_name,
         supplier_phone = EXCLUDED.supplier_phone, verified = EXCLUDED.verified,
         in_stock = EXCLUDED.in_stock, observed_at = EXCLUDED.observed_at`,
      [source, quote.sourceId, quote.material, quote.region, quote.unit, quote.price,
        quote.supplierName, quote.supplierPhone, quote.verified, quote.inStock, quote.observedAt]
    );
  }

  app.post('/api/kobo-price-webhook', ...(koboLimiter ? [koboLimiter] : []), asyncHandler(async (req, res) => {
    const secret = text(process.env.KOBO_PRICE_WEBHOOK_SECRET);
    if (!secret) return res.status(503).json({ error: 'Kobo price webhook is not configured.' });
    const supplied = text(req.get('x-kobo-secret'));
    const expectedBytes = Buffer.from(secret);
    const suppliedBytes = Buffer.from(supplied);
    if (expectedBytes.length !== suppliedBytes.length || !crypto.timingSafeEqual(expectedBytes, suppliedBytes)) {
      return res.status(401).json({ error: 'Invalid webhook secret.' });
    }

    let quotes;
    try {
      quotes = recordsFromKobo(req.body);
    } catch (err) {
      return res.status(422).json({ error: err.message });
    }
    if (quotes.length < 1 || quotes.length > 500) return res.status(400).json({ error: 'Submit between 1 and 500 quotes per webhook.' });
    for (const quote of quotes) await insertQuote(quote, 'kobotoolbox');
    res.status(202).json({ accepted: quotes.length, vatNormalization: '15%', normalizedToExVat: true });
  }));

  async function syncConmart() {
    const configured = text(process.env.CONMART_URL);
    if (!configured) throw new Error('Set CONMART_URL to the Conmart public price-list page before syncing.');
    const url = new URL(configured);
    if (url.protocol !== 'https:') throw new Error('CONMART_URL must use HTTPS.');
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 15000);
    let html;
    try {
      const response = await fetch(url, { signal: controller.signal, headers: { 'User-Agent': 'SiteTrackerPro-market-price-sync/1.0' } });
      if (!response.ok) throw new Error(`Conmart responded with HTTP ${response.status}.`);
      html = await response.text();
      if (Buffer.byteLength(html, 'utf8') > 5 * 1024 * 1024) throw new Error('Conmart response exceeds the 5 MB parsing limit.');
    } finally {
      clearTimeout(timeout);
    }

    const $ = cheerio.load(html);
    const imported = [];
    $('table').each((_, table) => {
      const rows = $(table).find('tr');
      if (rows.length < 2) return;
      const headings = $(rows[0]).find('th,td').map((__, cell) => canonical($(cell).text())).get();
      const at = (...names) => names.reduce((found, name) => found >= 0 ? found : headings.indexOf(name), -1);
      const materialAt = at('material', 'material_type', 'product', 'item', 'name');
      const priceAt = at('price', 'price_etb', 'unit_price', 'rate');
      if (materialAt < 0 || priceAt < 0) return;
      const regionAt = at('region', 'city', 'location');
      const unitAt = at('unit', 'measurement_unit');
      const supplierAt = at('supplier', 'supplier_name');
      const phoneAt = at('phone', 'supplier_phone', 'telephone');
      const stockAt = at('in_stock', 'availability', 'stock');
      rows.slice(1).each((__, row) => {
        const cells = $(row).find('th,td').map((___, cell) => text($(cell).text())).get();
        const price = priceNumber(cells[priceAt]);
        if (!cells[materialAt] || !Number.isFinite(price) || price <= 0) return;
        imported.push({
          sourceId: crypto.createHash('sha256').update(`${url.href}\n${cells.join('|')}`).digest('hex'),
          material: cells[materialAt],
          region: regionAt >= 0 ? cells[regionAt] : 'Ethiopia',
          unit: unitAt >= 0 ? cells[unitAt] : 'unit',
          price: Number(price.toFixed(2)),
          supplierName: supplierAt >= 0 ? cells[supplierAt] : null,
          supplierPhone: phoneAt >= 0 ? cells[phoneAt] : null,
          verified: false,
          inStock: stockAt >= 0 && /in.?stock|available|yes/i.test(cells[stockAt]),
          observedAt: new Date()
        });
      });
    });
    if (!imported.length) throw new Error('No price rows with material and price columns were found in the Conmart page.');
    for (const quote of imported) await insertQuote(quote, 'conmart');
    return { imported: imported.length, source: url.origin };
  }

  app.get('/api/market/price-stats', verifyToken, asyncHandler(async (req, res) => {
    const material = text(req.query.material);
    const region = text(req.query.region || 'Ethiopia');
    const unit = text(req.query.unit);
    if (!material || !unit) return res.status(400).json({ error: 'material and unit query parameters are required.' });
    const result = await pool.query(
      `SELECT * FROM v_regional_price_stats
        WHERE lower(material_type) = lower($1) AND lower(region) = lower($2) AND lower(unit) = lower($3)
        LIMIT 1`,
      [material, region, unit]
    );
    res.json(result.rows[0] || null);
  }));

  app.get('/api/market/verified-suppliers', verifyToken, asyncHandler(async (req, res) => {
    const material = text(req.query.material);
    const region = text(req.query.region || 'Ethiopia');
    const unit = text(req.query.unit);
    if (!material || !unit) return res.status(400).json({ error: 'material and unit query parameters are required.' });
    const result = await pool.query(
      `SELECT supplier_name, supplier_phone, MIN(price_etb)::numeric(15,2) AS price_etb
         FROM supplier_daily_prices
        WHERE verified = TRUE AND in_stock = TRUE AND supplier_phone IS NOT NULL
          AND lower(material_type) = lower($1) AND lower(region) = lower($2)
          AND lower(unit) = lower($3) AND observed_at >= NOW() - INTERVAL '14 days'
        GROUP BY supplier_name, supplier_phone
        ORDER BY MIN(price_etb) ASC
        LIMIT 3`,
      [material, region, unit]
    );
    res.json(result.rows);
  }));

  app.post('/api/admin/sync-market-prices', verifyToken, requireAdmin, asyncHandler(async (req, res) => {
    if (!text(process.env.CONMART_URL)) {
      return res.status(503).json({ error: 'Conmart price sync is not configured. Set CONMART_URL on the server.' });
    }
    const result = await syncConmart();
    if (audit && audit.record) {
      await audit.record(pool, {
        action: audit.ACTIONS && audit.ACTIONS.MARKET_PRICE_SYNC ? audit.ACTIONS.MARKET_PRICE_SYNC : 'market.price_sync',
        actorId: req.userId,
        summary: `Synced ${result.imported} Conmart market price row(s)`,
        detail: result,
        req
      });
    }
    res.json({ success: true, ...result });
  }));

  function scheduleSync() {
    if (!process.env.CONMART_URL) return null;
    return cron.schedule('0 6 * * *', () => {
      syncConmart().then((result) => {
        console.log(`Conmart daily market-price sync: ${result.imported} row(s)`);
      }).catch((err) => {
        console.error('Conmart daily market-price sync failed:', err.message || err);
      });
    }, { timezone: 'Africa/Addis_Ababa' });
  }

  return { ensureMarketSchema, scheduleSync, syncConmart, PAYMENT_TERMS, recordsFromKobo };
}

module.exports = createMarketPricesModule;
module.exports.recordsFromKobo = recordsFromKobo;
module.exports.PAYMENT_TERMS = PAYMENT_TERMS;
