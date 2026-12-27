import test from 'node:test';
import assert from 'node:assert/strict';
import { assessShippingCost } from '../integrations/shipping-cost-policy.mjs';

const current = { market: 'US', carrier: 'Carrier A', service: 'Standard', currency: 'USD', weightGrams: 500, dimensionsCm: [20, 10, 5], fee: 7 };
const old = { ...current, source: 'order-sheet-history', placedAt: '2026-12-10T00:00:00Z', shipping: 8 };
const input = { current, history: [old], lookbackDays: 30, at: '2026-12-17T00:00:00Z' };

test('fee is allowed only against recent equivalent Shipping history', () => {
  assert.equal(assessShippingCost(input).allowed, true);
  assert.equal(assessShippingCost({ ...input, current: { ...current, fee: 9 } }).reason, 'FEE_EXCEEDS_EQUIVALENT_HISTORY');
  assert.equal(assessShippingCost({ ...input, history: [{ ...old, service: 'Express' }] }).reason, 'NO_EQUIVALENT_HISTORY');
  assert.equal(assessShippingCost({ ...input, history: [{ ...old, shipping: '' }] }).allowed, false);
});

test('default history window is 90 days and incomplete comparisons stop fee decisions', () => {
  assert.equal(assessShippingCost({ ...input, lookbackDays: undefined }).allowed, true);
  assert.equal(assessShippingCost({ ...input, lookbackDays: 0 }).reason, 'LOOKBACK_NOT_CONFIGURED');
  assert.equal(assessShippingCost({ ...input, current: { ...current, dimensionsCm: [] } }).allowed, false);
  assert.equal(assessShippingCost({ ...input, history: [] }).allowed, false);
});
