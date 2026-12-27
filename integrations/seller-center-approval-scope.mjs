const text = value => String(value || '').trim();

// Reject obvious examples only. Passing this check is an operator attestation,
// not independent verification of a document or platform grant.
export function isUsableSellerCenterApprovalReference(raw) {
  const reference = text(raw);
  if (!reference) return false;
  if (/(?:^|[^a-z0-9])(sample|example|dummy|placeholder)(?:$|[^a-z0-9])/i.test(reference)) return false;
  if (/\b(?:not valid|invalid|not approved|fake)\b/i.test(reference)) return false;
  return true;
}

export function parseApprovedSellerCenterTargets(raw) {
  if (!text(raw)) return { targets: [], error: 'Chưa khai báo shop/Profile nằm trong phạm vi TikTok chấp thuận.' };
  let entries;
  try { entries = JSON.parse(raw); }
  catch { return { targets: [], error: 'SELLER_CENTER_TIKTOK_APPROVED_TARGETS_JSON không phải JSON hợp lệ.' }; }
  if (!Array.isArray(entries) || !entries.length) return { targets: [], error: 'Danh sách shop/Profile được chấp thuận phải có ít nhất một mục.' };
  const targets = [];
  const seen = new Set();
  for (const entry of entries) {
    const universal = entry?.allMappedProfiles === true;
    const shopId = text(entry?.shopId);
    const profileId = text(entry?.profileId);
    const market = text(entry?.market).toUpperCase();
    const scopes = Array.isArray(entry?.scopes) ? entry.scopes.map(value => text(value).toLowerCase()) : [];
    if (!scopes.length || scopes.some(scope => !/^[a-z0-9_]+$/.test(scope))
      || (universal ? Boolean(shopId || profileId || market) : (!shopId || !profileId || !/^[A-Z]{2,8}$/.test(market)))) {
      return { targets: [], error: 'Mỗi mục cần danh sách scopes và đúng một kiểu đích: allMappedProfiles=true hoặc shopId/profileId/market chính xác.' };
    }
    const key = universal ? '*' : `${shopId}\u001f${profileId}\u001f${market}`;
    if (seen.has(key)) return { targets: [], error: 'Danh sách phạm vi TikTok có shop/Profile/market trùng.' };
    seen.add(key);
    targets.push({ allMappedProfiles: universal, shopId, profileId, market, scopes: [...new Set(scopes)] });
  }
  return { targets, error: '' };
}

export function approvedSellerCenterTargetHasScope(targets, { shopId, profileId, market, scope }) {
  return targets.some(target => (target.allMappedProfiles === true
    || (target.shopId === text(shopId) && target.profileId === text(profileId) && target.market === text(market).toUpperCase()))
    && target.scopes.includes(text(scope).toLowerCase()));
}
