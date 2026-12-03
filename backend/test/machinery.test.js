'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { evaluateFleetAlerts } = require('../machinery');

test('fleet checks flag accumulated daily thresholds, not values at the boundary', () => {
  const atThreshold = evaluateFleetAlerts('dump_truck_10t', {
    hours: 12,
    trips: 14,
    diesel: 100,
    expectedFuel: 80
  });
  assert.deepEqual(atThreshold, []);

  const overThreshold = evaluateFleetAlerts('dump_truck_10t', {
    hours: 12.5,
    trips: 15,
    diesel: 101,
    expectedFuel: 80
  });
  assert.deepEqual(overThreshold.map(alert => alert.code), [
    'excessive_daily_hours',
    'impossible_dump_truck_trips',
    'diesel_siphoning_review'
  ]);
});

test('diesel without any expected burn is flagged for review', () => {
  const alerts = evaluateFleetAlerts('wheel_loader', {
    hours: 0,
    trips: 0,
    diesel: 1,
    expectedFuel: 0
  });
  assert.equal(alerts[0].code, 'diesel_siphoning_review');
});
