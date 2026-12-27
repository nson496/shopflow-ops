import { createHash } from 'node:crypto';

function fail(code, message, status = 422) {
  return Object.assign(new Error(message), { code, status });
}

/** Resolve exactly one ShopFlow order using its Order ID and optional internal key. */
export function resolveOrderLabelTarget({ orders = [], shopId = '', orderKey = '', orderId = '' } = {}) {
  const shop = String(shopId || '').trim();
  const key = String(orderKey || '').trim();
  const remoteId = String(orderId || '').trim();
  if (!shop) throw fail('ORDER_LABEL_SHOP_REQUIRED', 'Chọn Shop trước khi gắn Label.');
  if (!key && !remoteId) throw fail('ORDER_LABEL_ORDER_ID_REQUIRED', 'Cần mã đơn hàng để gắn Label.');
  const matches = orders.filter(order => String(order?.shopId || '') === shop
    && (!key || String(order?.id || '') === key)
    && (!remoteId || String(order?.orderId || '') === remoteId));
  if (!matches.length) throw fail('ORDER_LABEL_ORDER_NOT_FOUND', 'Không tìm thấy đơn có đúng Order ID trong Shop đã chọn.', 404);
  if (matches.length !== 1) throw fail('ORDER_LABEL_ORDER_AMBIGUOUS', 'Order ID không duy nhất trong Shop; dừng để tránh gắn nhầm Label.', 409);
  return matches[0];
}

export function findOrderLabelsForOrder(labels = [], { shopId = '', order = {} } = {}) {
  const shop = String(shopId || '');
  return labels.filter(label => String(label?.shopId || '') === shop && (
    String(label?.orderKey || '') === String(order?.id || '')
    || String(label?.orderId || '') === String(order?.orderId || '')
    || (Array.isArray(label?.orderIds) && label.orderIds.map(String).includes(String(order?.orderId || '')))
  ));
}

export function findExistingOrderLabel(labels = [], target = {}) {
  return findOrderLabelsForOrder(labels, target)[0] || null;
}

export function orderLabelFilename(orderId, extension) {
  const normalizedExtension = String(extension || '').toLowerCase().replace(/^\./, '');
  if (!['pdf', 'png', 'jpg', 'jpeg'].includes(normalizedExtension)) {
    throw fail('LABEL_FILE_TYPE_UNSUPPORTED', 'Label chỉ nhận PDF, PNG hoặc JPEG.');
  }
  const safeOrderId = String(orderId || '').trim().replace(/[^\p{L}\p{N}_-]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 80);
  if (!safeOrderId) throw fail('ORDER_LABEL_ORDER_ID_REQUIRED', 'Order ID không hợp lệ để đặt tên file Label.');
  return `${safeOrderId}.${normalizedExtension === 'jpeg' ? 'jpg' : normalizedExtension}`;
}

export function orderLabelMimeType(extension) {
  const normalizedExtension = String(extension || '').toLowerCase().replace(/^\./, '');
  if (normalizedExtension === 'pdf') return 'application/pdf';
  if (normalizedExtension === 'png') return 'image/png';
  if (normalizedExtension === 'jpg' || normalizedExtension === 'jpeg') return 'image/jpeg';
  throw fail('LABEL_FILE_TYPE_UNSUPPORTED', 'Label chỉ nhận PDF, PNG hoặc JPEG.');
}

/** Stable across re-exports of the same Order ID; scoped by shop to prevent cross-shop collisions. */
export function orderLabelDriveIdempotencyKey({ shopId = '', orderId = '' } = {}) {
  const identity = `${String(shopId || '').trim()}\u001f${String(orderId || '').trim()}`;
  if (identity === '\u001f' || !String(shopId || '').trim() || !String(orderId || '').trim()) {
    throw fail('ORDER_LABEL_IDENTITY_REQUIRED', 'Cần Shop và Order ID để tạo khóa chống upload trùng.');
  }
  return `shopflow-order-label-${createHash('sha256').update(identity).digest('hex').slice(0, 32)}`;
}

/** Stage an already-exported file under the exact Order ID before Drive preview. */
export function attachOrderLabelFile({
  orders = [], labels = [], manualLabelData, shopId = '', orderKey = '', orderId = '',
  filename = '', bytes, tracking = '', confirmTracking = false, labelId = '',
  at = new Date().toISOString(), currentMs = Date.now(), ttlMs = 30 * 60_000
} = {}) {
  if (!(manualLabelData instanceof Map)) throw new TypeError('Label staging Map is required.');
  const order = resolveOrderLabelTarget({ orders, shopId, orderKey, orderId });
  const verifiedTracking = String(tracking || '').trim().slice(0, 160);
  if (verifiedTracking && confirmTracking !== true) throw fail('ORDER_LABEL_TRACKING_CONFIRMATION_REQUIRED', 'Xác nhận tracking đã được đọc đúng trước khi lưu.');
  if (verifiedTracking && order.tracking && String(order.tracking) !== verifiedTracking) throw fail('ORDER_LABEL_TRACKING_MISMATCH', 'Tracking không khớp đơn đã chọn; kiểm tra lại hoặc để trống.');
  const extension = String(filename || '').toLowerCase().split('.').at(-1);
  const storedFilename = orderLabelFilename(order.orderId, extension);
  const mimeType = orderLabelMimeType(extension);
  const content = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes || []);
  if (!content.length || content.length > 20_000_000) throw fail('ORDER_LABEL_BYTES_INVALID', 'Label rỗng hoặc vượt quá 20 MB.', 413);
  const matches = findOrderLabelsForOrder(labels, { shopId, order });
  if (matches.length > 1) throw fail('ORDER_LABEL_DUPLICATES_NEED_REVIEW', 'Có nhiều Label đã gắn với Order ID này. Kiểm tra thủ công trước khi thêm file.', 409);
  const existing = matches[0];
  if (existing) {
    const staged = manualLabelData.get(existing.id);
    if (existing.source !== 'seller-center-file' || existing.driveFileId || existing.driveUrl || existing.driveStatus === 'uploaded'
      || (staged && Number(staged.expiresAt || 0) > currentMs)) {
      throw fail('ORDER_LABEL_ALREADY_EXISTS', 'Đơn này đã có Label trong ShopFlow hoặc Drive. Mở Label hiện tại/kiểm tra Drive trước khi thêm bản khác.', 409);
    }
    manualLabelData.set(existing.id, { bytes: content, mimeType, expiresAt: currentMs + ttlMs });
    existing.filename = storedFilename;
    existing.orderKey = order.id;
    existing.orderId = order.orderId;
    existing.tracking = verifiedTracking || existing.tracking || '';
    existing.driveUploadKey ||= orderLabelDriveIdempotencyKey({ shopId: order.shopId, orderId: order.orderId });
    existing.driveStatus = existing.driveStatus === 'recovery_pending' ? 'recovery_pending' : 'pending';
    if (verifiedTracking) order.tracking = verifiedTracking;
    order.labelId = existing.id;
    order.labelUrl = `/api/labels/${existing.id}`;
    return { order, label: existing, reused: true, bytes: content.length, mimeType };
  }
  if (!String(labelId || '').trim()) throw fail('ORDER_LABEL_ID_REQUIRED', 'Thiếu mã Label nội bộ.');
  const label = {
    id: String(labelId).trim(), orderKey: order.id, shopId: order.shopId, orderId: order.orderId,
    tracking: verifiedTracking, filename: storedFilename, at: String(at), source: 'seller-center-file',
    driveStatus: 'pending', driveUploadKey: orderLabelDriveIdempotencyKey({ shopId: order.shopId, orderId: order.orderId })
  };
  manualLabelData.set(label.id, { bytes: content, mimeType, expiresAt: currentMs + ttlMs });
  labels.unshift(label);
  if (verifiedTracking) order.tracking = verifiedTracking;
  order.labelId = label.id;
  order.labelUrl = `/api/labels/${label.id}`;
  return { order, label, reused: false, bytes: content.length, mimeType };
}
