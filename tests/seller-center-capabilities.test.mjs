import test from 'node:test';
import assert from 'node:assert/strict';
import { sellerCenterCapabilityMap } from '../integrations/seller-center-capabilities.mjs';

test('a declared scope never enables an unimplemented live action', () => {
  const map = sellerCenterCapabilityMap({ approvedScopes: ['inbox_send', 'label_create_buy', 'orders_read_preview_safe_info_dismissal'], gateReady: true });
  assert.equal(map.find(item => item.key === 'inbox_send').status, 'not_implemented');
  assert.equal(map.find(item => item.key === 'label_create_buy').liveActionEnabled, false);
  assert.equal(map.find(item => item.key === 'orders_read').status, 'built_unverified_live');
  assert.equal(map.find(item => item.key === 'orders_read').statusLabel, 'Preview RPA đã xây dựng · chưa kiểm tra trang thật');
  assert.equal(map.find(item => item.key === 'orders_read').readPreviewEnabled, true);
  assert.equal(map.find(item => item.key === 'inbox_send').statusLabel, 'Chưa có RPA live');
  assert.ok(map.every(item => item.liveVerified === false && item.liveActionEnabled === false));
});
