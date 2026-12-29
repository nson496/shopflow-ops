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

test('shipment instructions on the order detail page are passive only with an informational control', () => {
  const text = 'Shipment Instructions Schedule a pickup with your local USPS office online or by phone';
  const banner = {role:'alert',text,actions:['Show more'],detailInfoCallout:true};
  assert.equal(classifySellerCenterNotice(banner).category, 'shipment_instructions');
  assert.equal(classifySellerCenterNotice({...banner,detailInfoCallout:false}).category,'unsafe_confirmation');
  assert.equal(classifySellerCenterNotice({...banner,role:'dialog'}).category,'unsafe_confirmation');
  assert.equal(classifySellerCenterNotice({...banner,actions:['Confirm pickup']}).category,'unsafe_confirmation');
  assert.equal(classifySellerCenterNotice({...banner,text:text+' Verify your identity'}).category,'human_verification');
});
