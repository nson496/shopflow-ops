/**
 * Owns only the short-lived connection between AdsPower Local API and a browser
 * automation runtime. CDP endpoints stay in memory and never enter app state.
 */
export function createAdsPowerBrowserSessionAdapter({ profileAdapter, connect }) {
  if (!profileAdapter?.openBrowserSession || !profileAdapter?.inspectExistingBrowserSession || typeof connect !== 'function') throw new Error('AdsPower profile sessions and a browser connector are required.');
  const sessions = new Map();
  const pendingProfiles = new Map();

  async function connectProfile({ profileId, shopId }) {
    const id = String(profileId || '').trim();
    if (!id) throw new Error('Chọn profile AdsPower trước khi kết nối.');
    const current = sessions.get(id);
    if (current) {
      if (current.shopId !== String(shopId || '')) throw new Error('Profile đang được gắn với shop khác trong một phiên đang mở.');
      return { profileId: id, shopId: current.shopId, openedByRun: current.openedByRun, alreadyActive: !current.openedByRun };
    }

    const opened = await profileAdapter.openBrowserSession(id);
    const openedByRun = opened.opened === true || pendingProfiles.get(id)?.openedByRun === true;
    let attachment;
    try {
      attachment = await connect({ browserWSEndpoint: opened.browserWSEndpoint });
      if (!attachment?.page || typeof attachment.disconnect !== 'function') throw new Error('Browser connector phải trả page và disconnect an toàn.');
    } catch (error) {
      const staffCodes = new Set(['SELLER_CENTER_PAGE_REQUIRED', 'SELLER_CENTER_TAB_AMBIGUOUS', 'SELLER_CENTER_DOMAIN_NOT_CONFIGURED']);
      if (staffCodes.has(error?.code)) {
        pendingProfiles.set(id, { profileId: id, shopId: String(shopId || ''), openedByRun });
      } else if (openedByRun) {
        try { await profileAdapter.closeProfile(id); } catch {}
      }
      const wrapped = new Error(staffCodes.has(error?.code) ? String(error.message || 'Cần nhân viên mở đúng trang Seller Center trong profile.') : 'Không thể kết nối browser AdsPower. Kiểm tra profile đang mở và runtime Puppeteer đã được cài.');
      wrapped.code = error?.code || 'ADSPOWER_BROWSER_CONNECT_FAILED';
      throw wrapped;
    }
    pendingProfiles.delete(id);
    sessions.set(id, { profileId: id, shopId: String(shopId || ''), openedByRun, page: attachment.page, disconnect: attachment.disconnect });
    return { profileId: id, shopId: String(shopId || ''), openedByRun, alreadyActive: !openedByRun && opened.alreadyActive === true };
  }

  // Preview jobs must attach to the selected profile only when AdsPower says
  // it is already open. This path never calls start/stop and never owns it.
  async function connectExistingProfile({ profileId, shopId }) {
    const id = String(profileId || '').trim();
    if (!id) throw new Error('Chá»n profile AdsPower trÆ°á»›c khi káº¿t ná»‘i.');
    const current = sessions.get(id);
    if (current) {
      if (current.shopId !== String(shopId || '')) throw new Error('Profile Ä‘ang Ä‘Æ°á»£c gáº¯n vá»›i shop khÃ¡c trong má»™t phiÃªn Ä‘ang má»Ÿ.');
      return { profileId: id, shopId: current.shopId, openedByRun: false, alreadyActive: true };
    }
    const existing = await profileAdapter.inspectExistingBrowserSession(id);
    if (!existing.profileOpen) {
      const error = new Error('Profile Ä‘Ã£ chá»n chÆ°a má»Ÿ trong AdsPower; ShopFlow khÃ´ng tá»± má»Ÿ profile cho preview.');
      error.code = 'ADSPOWER_PROFILE_NOT_OPEN';
      throw error;
    }
    if (!existing.browserWSEndpoint) {
      const error = new Error('AdsPower xÃ¡c nháº­n profile Ä‘ang má»Ÿ nhÆ°ng chÆ°a tráº£ CDP endpoint há»£p lá»‡.');
      error.code = 'ADSPOWER_CDP_ENDPOINT_MISSING';
      throw error;
    }
    let attachment;
    try {
      attachment = await connect({ browserWSEndpoint: existing.browserWSEndpoint });
      if (!attachment?.page || typeof attachment.disconnect !== 'function') throw new Error('Browser connector pháº£i tráº£ page vÃ  disconnect an toÃ n.');
    } catch (error) {
      const wrapped = new Error(String(error?.message || 'KhÃ´ng thá»ƒ káº¿t ná»‘i browser AdsPower.'));
      wrapped.code = error?.code || 'ADSPOWER_BROWSER_CONNECT_FAILED';
      if (error?.details) wrapped.details = error.details;
      throw wrapped;
    }
    sessions.set(id, { profileId: id, shopId: String(shopId || ''), openedByRun: false, page: attachment.page, disconnect: attachment.disconnect });
    return { profileId: id, shopId: String(shopId || ''), openedByRun: false, alreadyActive: true };
  }

  function getPage(profileId) {
    const session = sessions.get(String(profileId || ''));
    if (!session) throw new Error('Profile AdsPower chưa được kết nối vào phiên browser hiện tại.');
    return session.page;
  }

  async function disconnectProfile({ profileId }) {
    const id = String(profileId || '');
    const session = sessions.get(id);
    if (!session) {
      const pending = pendingProfiles.get(id);
      if (pending?.openedByRun) {
        await profileAdapter.closeProfile(id);
        pendingProfiles.delete(id);
        return { disconnected: false, closedProfile: true };
      }
      pendingProfiles.delete(id);
      return { disconnected: false, preserved: true };
    }
    if (!session.disconnected) {
      await session.disconnect();
      session.disconnected = true;
    }
    if (session.openedByRun) {
      await profileAdapter.closeProfile(id);
      sessions.delete(id);
      return { disconnected: true, closedProfile: true };
    }
    sessions.delete(id);
    return { disconnected: true, closedProfile: false, preserved: true };
  }

  return { connectProfile, connectExistingProfile, getPage, disconnectProfile, activeProfileIds: () => [...sessions.keys()] };
}
