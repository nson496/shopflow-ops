import test from 'node:test';
import assert from 'node:assert/strict';
import { parseApprovedSellerCenterTargets, approvedSellerCenterTargetHasScope, isUsableSellerCenterApprovalReference } from '../integrations/seller-center-approval-scope.mjs';

test('sample or explicitly invalid approval references cannot open a live gate', () => {
  for (const reference of ['', 'SAMPLE-TTS-US-FULL-000001', 'Status: SAMPLE ONLY – NOT VALID', 'dummy-ticket', 'example/123', 'placeholder', 'fake approval']) {
    assert.equal(isUsableSellerCenterApprovalReference(reference), false);
  }
  assert.equal(isUsableSellerCenterApprovalReference('TTS-US-2026-12345'), true);
});

test('approval target matches only the exact shop, profile, market and scope', () => {
  const { targets, error } = parseApprovedSellerCenterTargets(JSON.stringify([
    { shopId: 'shop-a', profileId: 'profile-a', market: 'US', scopes: ['orders_read_preview_safe_info_dismissal'] }
  ]));
  assert.equal(error, '');
  const allowed = { shopId: 'shop-a', profileId: 'profile-a', market: 'US', scope: 'orders_read_preview_safe_info_dismissal' };
  assert.equal(approvedSellerCenterTargetHasScope(targets, allowed), true);
  for (const change of [{ shopId: 'shop-b' }, { profileId: 'profile-b' }, { market: 'UK' }, { scope: 'messages_send' }]) {
    assert.equal(approvedSellerCenterTargetHasScope(targets, { ...allowed, ...change }), false);
  }
});

test('missing, invalid and duplicate target configurations fail closed', () => {
  assert.notEqual(parseApprovedSellerCenterTargets('').error, '');
  assert.notEqual(parseApprovedSellerCenterTargets('{').error, '');
  assert.notEqual(parseApprovedSellerCenterTargets('[]').error, '');
  const target = { shopId: 'shop-a', profileId: 'profile-a', market: 'US', scopes: ['orders_read_preview_safe_info_dismissal'] };
  assert.notEqual(parseApprovedSellerCenterTargets(JSON.stringify([target, target])).error, '');
  assert.notEqual(parseApprovedSellerCenterTargets(JSON.stringify([{ ...target, scopes: ['orders_read_preview_safe_info_dismissal', 'send-all!'] }])).error, '');
});

test('an explicit all-mapped-profiles grant supports dynamic selection for only its listed scope', () => {
  const { targets, error } = parseApprovedSellerCenterTargets(JSON.stringify([
    { allMappedProfiles: true, scopes: ['orders_read_preview_safe_info_dismissal'] }
  ]));
  assert.equal(error, '');
  assert.equal(approvedSellerCenterTargetHasScope(targets, { shopId: 'any-shop', profileId: 'selected-profile', market: 'UK', scope: 'orders_read_preview_safe_info_dismissal' }), true);
  assert.equal(approvedSellerCenterTargetHasScope(targets, { shopId: 'any-shop', profileId: 'selected-profile', market: 'UK', scope: 'messages_send' }), false);
  assert.notEqual(parseApprovedSellerCenterTargets(JSON.stringify([{ allMappedProfiles: true, shopId: 'shop-a', scopes: ['orders_read_preview_safe_info_dismissal'] }])).error, '');
});
