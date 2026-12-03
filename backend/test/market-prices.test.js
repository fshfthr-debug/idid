'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { recordsFromKobo } = require('../market-prices');

test('Kobo quotes normalize VAT-inclusive prices to the ex-VAT baseline', () => {
  const [quote] = recordsFromKobo({
    _uuid: 'quote-1',
    material_type: 'Cement',
    region: 'Addis Ababa',
    unit: 'bag',
    price_etb: '1,150',
    vat_included: true
  });

  assert.equal(quote.price, 1000);
  assert.equal(quote.verified, true);
  assert.equal(quote.sourceId, 'quote-1');
});

test('Kobo quotes marked ex-VAT retain their price and invalid quotes are rejected', () => {
  const [quote] = recordsFromKobo({
    material: 'Sand',
    region: 'Oromia',
    unit: 'm3',
    price: 250,
    vat_included: false
  });
  assert.equal(quote.price, 250);
  assert.throws(() => recordsFromKobo({ material: 'Sand', region: 'Oromia', unit: 'm3', price: 0 }), /positive price/);
});
