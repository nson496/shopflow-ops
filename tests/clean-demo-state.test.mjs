import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanDemoState, createSetupState } from '../integrations/clean-demo-state.mjs';

test('cleanup removes known fixtures and simulator records while preserving configured workspace data', () => {
  const source = {
    shops: [{ id: 'shop-us', name: 'Unmapped sample shop' }, { id: 'shop-real', name: 'Mapped shop' }],
    orders: [
      { id: 'ord-18372', orderId: 'sample' },
      { id: 'remote-1', sourceSystem: 'seller-center-demo' },
      { id: 'real-1', sourceSystem: 'seller-center-ui', orderId: 'real-order' }
    ],
    messages: [
      { id: 'msg-1' },
      { id: 'remote-msg', sourceSystem: 'seller-center-demo' },
      { id: 'real-msg', sourceSystem: 'seller-center-ui' }
    ],
    products: [{ id: 'prd-1' }, { id: 'product-real', name: 'Real product' }],
    labelFiles: [{ id: 'demo-label', source: 'seller-center-demo' }, { id: 'manual-label', source: 'manual' }],
    demoRuns: [{ id: 'demo-run' }],
    demoActionRequests: [{ id: 'demo-action' }],
    demoPackageSuggestions: [{ id: 'demo-package' }],
    audit: [{ id: 'seed-audit', actor: 'Admin demo', action: 'Khởi tạo workspace' }, { id: 'real-audit', action: 'Profile mapping saved' }],
    adsPower: { profiles: [{ id: 'profile-1', shopId: 'shop-real' }], apiBase: 'http://127.0.0.1:50325' },
    settings: { sheetUrl: 'configured-sheet', sheetTab: 'Orders', mapping: { Order: 'orderId' } },
    skuCatalog: [{ sku: 'keep-this' }]
  };

  const result = cleanDemoState(source);
  assert.deepEqual(result.state.orders.map(item => item.id), ['real-1']);
  assert.deepEqual(result.state.messages.map(item => item.id), ['real-msg']);
  assert.deepEqual(result.state.products.map(item => item.id), ['product-real']);
  assert.deepEqual(result.state.labelFiles.map(item => item.id), ['manual-label']);
  assert.deepEqual(result.state.demoRuns, []);
  assert.deepEqual(result.state.demoActionRequests, []);
  assert.deepEqual(result.state.demoPackageSuggestions, []);
  assert.deepEqual(result.state.shops, [{ id: 'shop-real', name: 'Mapped shop' }]);
  assert.deepEqual(result.state.adsPower, source.adsPower);
  assert.deepEqual(result.state.settings, source.settings);
  assert.deepEqual(result.state.skuCatalog, source.skuCatalog);
  assert.equal(result.state.audit[0].id, 'real-audit');
  assert.equal(source.orders.length, 3, 'cleanup must not mutate the input fixture');
});

test('fresh setup state starts without sample shops or rows and does not carry old profile selections', () => {
  const state = createSetupState({
    shops: [{ id: 'sample-shop' }], orders: [{ id: 'ord-18372' }], messages: [{ id: 'msg-1' }],
    products: [{ id: 'prd-1' }], settings: { sheetTab: 'Orders' },
    adsPower: { profiles: [{ id: 'profile-1', shopId: 'sample-shop' }], apiBase: 'local-api' },
    audit: [{ id: 'seed', actor: 'Admin demo', action: 'Khởi tạo workspace' }]
  });
  assert.deepEqual(state.shops, []);
  assert.deepEqual(state.orders, []);
  assert.deepEqual(state.messages, []);
  assert.deepEqual(state.products, []);
  assert.deepEqual(state.adsPower.profiles, []);
  assert.equal(state.adsPower.apiBase, 'local-api');
  assert.deepEqual(state.settings, { sheetTab: 'Orders' });
});
