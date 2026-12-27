import test from 'node:test';
import assert from 'node:assert/strict';
import { classifySellerCenterNotice } from '../integrations/seller-center-notification-policy.mjs';

test('only a known informational notice with one exact dismiss action may be closed', () => {
  const safe = classifySellerCenterNotice({ role: 'dialog', text: "What's new: updated features", actions: ['Not now'] });
  assert.deepEqual(safe, { safeToDismiss: true, action: 'not now', category: 'informational_update' });
  for (const actions of [['Accept'], ['Close', 'Learn more'], ['Continue'], []]) {
    assert.equal(classifySellerCenterNotice({ role: 'dialog', text: "What's new: updated features", actions }).safeToDismiss, false);
  }
  assert.equal(classifySellerCenterNotice({ role: 'alert', text: 'New features are available', actions: [] }).safeToDismiss, true);
});

test('verification, costs, terms and unknown notices always stop', () => {
  for (const notice of [
    { text: 'Verify you are human', actions: ['Close'] },
    { text: 'Buy shipping label for a fee', actions: ['Not now'] },
    { text: 'Accept terms and conditions', actions: ['Close'] },
    { text: 'Important account update', actions: ['Close'] }
  ]) assert.equal(classifySellerCenterNotice({ role: 'dialog', ...notice }).safeToDismiss, false);
});
