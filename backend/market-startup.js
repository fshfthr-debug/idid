'use strict';

/**
 * Start the market-price engine after the HTTP listener is open.
 *
 * The market-price module is created by createMarketPricesModule() and returns
 * { ensureMarketSchema, scheduleSync, syncConmart }. This helper checks that interface,
 * prepares the tables and starts the daily sync only when the module reports a task.
 * Failures are not swallowed: the caller logs the real error with its stack.
 */
async function startMarketEngine({ market, pool, logger = console }) {
  if (!market || typeof market.ensureMarketSchema !== 'function') {
    throw new TypeError('Market price module interface error: ensureMarketSchema(pool) is not available.');
  }

  await market.ensureMarketSchema(pool);
  logger.log('✅ Market price engine ready (supplier_daily_prices, v_regional_price_stats)');

  if (typeof market.scheduleSync !== 'function') {
    logger.log('ℹ️  Conmart daily sync not scheduled (scheduleSync is not available)');
    return { scheduled: false };
  }

  const task = market.scheduleSync();
  if (task) {
    logger.log('🗓️  Conmart daily sync scheduled for 06:00 EAT');
    return { scheduled: true };
  }
  logger.log('ℹ️  Conmart daily sync not scheduled (CONMART_URL is not set)');
  return { scheduled: false };
}

module.exports = { startMarketEngine };
