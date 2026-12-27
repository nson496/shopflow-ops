const catalog = [
  ['orders_read', 'Đọc đơn', 'orders_read_preview_safe_info_dismissal', 'preview'],
  ['label_read', 'Đọc Label', 'label_read'],
  ['label_download', 'Tải Label', 'label_download'],
  ['label_create_buy', 'Tạo/mua Label', 'label_create_buy'],
  ['shipping_confirm', 'Xác nhận giao hàng', 'shipping_confirm'],
  ['inbox_read', 'Đọc Inbox', 'inbox_read'],
  ['inbox_send', 'Gửi tin', 'inbox_send'],
  ['listing_create', 'Tạo listing', 'listing_create'],
  ['listing_publish', 'Đăng listing', 'listing_publish'],
  ['price_update', 'Cập nhật giá', 'price_update'],
  ['inventory_update', 'Cập nhật tồn kho', 'inventory_update'],
  ['ads_manage', 'Quảng cáo', 'ads_manage'],
  ['refund', 'Hoàn tiền', 'refund'],
  ['order_cancel', 'Hủy đơn', 'order_cancel'],
  ['shop_settings', 'Cài đặt shop', 'shop_settings']
];

export function sellerCenterCapabilityMap({ approvedScopes = [], gateReady = false } = {}) {
  const scopes = new Set(approvedScopes.map(value => String(value).trim().toLowerCase()));
  return catalog.map(([key, label, scope, implementation]) => {
    const scopeDeclared = scopes.has(scope);
    const built = implementation === 'preview';
    const status = !built ? 'not_implemented'
      : !scopeDeclared || !gateReady ? 'not_configured' : 'built_unverified_live';
    return {
      key, label, scope, scopeDeclared, built, liveVerified: false,
      readPreviewEnabled: built && scopeDeclared && gateReady,
      liveActionEnabled: false, status,
      statusLabel: status === 'not_implemented' ? 'Chưa có RPA live'
        : status === 'not_configured' ? 'RPA preview chưa bật trong ShopFlow'
          : 'Preview RPA đã xây dựng · chưa kiểm tra trang thật'
    };
  });
}
