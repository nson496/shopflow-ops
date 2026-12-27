/**
 * Browser operations stay behind this boundary. The demo implementation is
 * local-only; the live adapter remains unavailable until a permitted platform
 * integration is configured and reviewed.
 */
export function createDemoBrowserControlAdapter(sellerCenter) {
  const sessions = new Map();
  function profileIdFor(shopId) { return `demo-profile:${String(shopId || '')}`; }
  return {
    status() { return { mode: 'local-simulator', enabled: true, live: false, message: 'Đang điều khiển Seller Center giả lập trên localhost; không kết nối TikTok.' }; },
    async connectProfile({ shopId }) {
      const profileId = profileIdFor(shopId);
      const result = await sellerCenter.openProfile(profileId, shopId);
      sessions.set(profileId, shopId);
      return { profileId, shopId, openedByRun: result.opened, alreadyActive: result.alreadyActive };
    },
    async verifyShop({ profileId, expectedShopId }) {
      const result = await sellerCenter.verifyShop(profileId, expectedShopId);
      if (!result.verified) {
        const error = new Error(`Shop đang mở không khớp mapping: cần ${result.expectedShopId}, nhận ${result.actualShopId || 'không xác định'}.`);
        error.code = 'SHOP_MISMATCH';
        throw error;
      }
      return result;
    },
    async readOrders({ profileId, shopId, ...filters }) {
      const expected = sessions.get(profileId);
      if (expected !== shopId) throw new Error('Profile demo chưa được xác minh cho shop được yêu cầu.');
      return sellerCenter.readAllOrders({ shopId, ...filters });
    },
    async readConversations({ profileId, shopId }) {
      if (sessions.get(profileId) !== shopId) throw new Error('Profile demo chưa được xác minh cho shop được yêu cầu.');
      return sellerCenter.listConversations({ shopId });
    },
    async performAction({ profileId, shopId, action, payload }) {
      if (sessions.get(profileId) !== shopId) throw new Error('Profile demo chưa được xác minh cho shop được yêu cầu.');
      if (action === 'reply') return sellerCenter.sendReply({ ...payload, confirm: true });
      if (action === 'confirm-package') return sellerCenter.confirmPackageSuggestion(payload.suggestionId, { confirm: true });
      if (action === 'publish-listing') return sellerCenter.publishListing({ ...payload, shopId, confirm: true });
      if (action === 'create-label') return sellerCenter.createLabel({ ...payload, shopId });
      throw new Error(`Thao tác simulator không được hỗ trợ: ${String(action || '')}`);
    },
    async closeProfile({ profileId, openedByRun }) {
      sessions.delete(profileId);
      if (openedByRun) return sellerCenter.closeProfile(profileId);
      return { closed: false, preserved: true };
    }
  };
}

export function createDisabledLiveBrowserControlAdapter(platformUiAdapter) {
  const disabled = () => {
    const error = new Error('Điều khiển Seller Center thật đang khóa. Dùng Local Simulator hoặc cấu hình adapter được nền tảng cho phép.');
    error.code = 'PLATFORM_UI_DISABLED';
    throw error;
  };
  return {
    status() { return { ...platformUiAdapter.status(), mode: 'disabled', enabled: false, live: true }; },
    connectProfile: disabled,
    verifyShop: disabled,
    readOrders: disabled,
    readConversations: disabled,
    performAction: disabled,
    closeProfile: disabled
  };
}

/**
 * Real-browser boundary. It is inert unless the host supplies an explicitly
 * enabled, platform-permitted Seller Center UI adapter and capability map.
 */
export function createSellerCenterBrowserControlAdapter({ browserSessions, sellerCenterUiAdapter, enabled = false, capabilities = {} }) {
  const profileShops = new Map();
  const available = Boolean(enabled && sellerCenterUiAdapter?.enabled === true);
  const requireCapability = capability => {
    if (!available || capabilities[capability] !== true) {
      const error = new Error('Seller Center live adapter chưa được bật cho quyền thao tác này.');
      error.code = 'PLATFORM_UI_DISABLED';
      throw error;
    }
  };
  const requireMappedPage = ({ profileId, shopId }) => {
    if (profileShops.get(String(profileId || '')) !== String(shopId || '')) throw new Error('Profile browser chưa được xác minh với shop này.');
    return browserSessions.getPage(profileId);
  };
  return {
    status() { return { mode: available ? 'seller-center-ui' : 'disabled', enabled: available, live: true, capabilities: { ...capabilities }, message: available ? 'Đã nối adapter giao diện Seller Center được cấu hình.' : 'Browser Seller Center thật đang khóa; dùng simulator local.' }; },
    async connectProfile({ profileId, shopId }) {
      if (!available) { requireCapability('readOrders'); }
      const result = await browserSessions.connectProfile({ profileId, shopId });
      return result;
    },
    async verifyShop({ profileId, expectedShopId, expectedShopName = '' }) {
      requireCapability('readOrders');
      const page = browserSessions.getPage(profileId);
      const result = await sellerCenterUiAdapter.verifyShop({ page, expectedShopId, expectedShopName });
      if (result?.verified !== true || String(result.shopId || '') !== String(expectedShopId || '')) {
        profileShops.delete(String(profileId || ''));
        const error = new Error('Shop hiển thị trong Seller Center không khớp với ánh xạ profile.');
        error.code = 'SHOP_MISMATCH';
        throw error;
      }
      profileShops.set(String(profileId), String(expectedShopId));
      return { verified: true, shopId: String(expectedShopId), shopName: String(result.shopName || '') };
    },
    async readOrders({ profileId, shopId, ...filters }) {
      requireCapability('readOrders');
      const snapshot=await sellerCenterUiAdapter.readOrders({ page: requireMappedPage({ profileId, shopId }), shopId, ...filters });
      return validateSellerCenterOrderSnapshot(snapshot,{shopId,requireStableLineIds:filters.requireStableLineIds===true});
    },
    async readConversations({ profileId, shopId }) {
      requireCapability('readMessages');
      return sellerCenterUiAdapter.readConversations({ page: requireMappedPage({ profileId, shopId }), shopId });
    },
    async performAction({ profileId, shopId, action, payload }) {
      const capability = action === 'reply' ? 'sendReply' : action === 'publish-listing' ? 'publishListing' : action === 'download-label' ? 'downloadLabel' : '';
      if (!capability) throw new Error('Thao tác không nằm trong danh sách UI adapter được hỗ trợ.');
      requireCapability(capability);
      if (payload?.confirm !== true) throw new Error('Cần xác nhận thao tác từ nhân viên trước khi tiếp tục.');
      return sellerCenterUiAdapter.performAction({ page: requireMappedPage({ profileId, shopId }), shopId, action, payload });
    },
    async closeProfile({ profileId }) {
      const result = await browserSessions.disconnectProfile({ profileId });
      profileShops.delete(String(profileId || ''));
      return result;
    }
  };
}
import { validateSellerCenterOrderSnapshot } from './seller-center-order-source.mjs';

