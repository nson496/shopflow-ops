import { createHash } from 'node:crypto';

const MANUAL_HEADERS = new Set(['Xưởng', 'Tình trạng', 'Phí xưởng', 'Phí FF', 'Shipping', 'Scan']);
const PACKAGE_STYLES = [2, 3, 4, 5];

export function visibleOrderSheetHeaders(headers = [], hiddenHeaders = []) {
  const hidden = new Set((hiddenHeaders || []).map(item => Number(typeof item === 'object' ? item.index : item)).filter(Number.isInteger));
  return headers.filter((header, index) => String(header || '').trim() && !hidden.has(index + 1));
}

export function buildOrderSheetPreview({
  orders = [], shopId = 'all', headers = [], hiddenHeaders = [], mapping = {}, defaultMapping = {},
  sheetSyncKeys = [], mapRowByHeader, formatDate = value => String(value || ''), tab = '#Order_T12', readAt = new Date().toISOString()
} = {}) {
  if (typeof mapRowByHeader !== 'function') throw new TypeError('Thiếu mapper theo tên header cho preview Sheet.');
  const originalHeaders = headers;
  const visibleHeaders = visibleOrderSheetHeaders(originalHeaders, hiddenHeaders);
  const resolvedMapping = { ...mapping };
  for (const header of visibleHeaders) if (resolvedMapping[header] === undefined && defaultMapping[header] !== undefined) resolvedMapping[header] = defaultMapping[header];
  const seen = new Set();
  const recorded = new Set((sheetSyncKeys || []).map(String));
  const groupStyles = new Map();
  const rows = [];
  let duplicates = 0, needsReview = 0, append = 0;

  for (const order of orders.filter(item => shopId === 'all' || item.shopId === shopId)) {
    const orderItems=order.items||[];
    for (let itemIndex=0;itemIndex<orderItems.length;itemIndex++) {
      const item=orderItems[itemIndex]||{};
      const lineItemId = String(item.lineId || '');
      const previewLineKey=lineItemId||`needs-review:${itemIndex}:${String(item.product||'')}:${String(item.variant||'')}`;
      const key = createHash('sha256').update([order.shopId, order.orderId, previewLineKey].join('\u001f')).digest('hex');
      const review = !lineItemId || item.lineItemReview === true;
      const duplicate = recorded.has(key) || seen.has(key);
      if (duplicate) duplicates++;
      else if (review) needsReview++;
      else append++;
      seen.add(key);

      const packageId = String(order.packageId || '');
      if (packageId && !groupStyles.has(packageId)) groupStyles.set(packageId, PACKAGE_STYLES[groupStyles.size % PACKAGE_STYLES.length]);
      const recipient = order.recipient || {};
      const masked = recipient.masked === true;
      const source = {
        date: formatDate(order.placedAt), shopName: order.shopName || '', sku: item.skuFromSheet || item.sku || '',
        tracking: String(order.tracking || ''), orderId: String(order.orderId || ''), productUrl: item.productUrl || '',
        productUrl2: item.productUrl2 || '', image: item.image || '', variant: item.variant || '', shape: '', type: item.type || '',
        note: order.note || '', labelUrl: order.labelUrl || '', quantity: String(item.quantity ?? ''), unitPrice: String(item.unitPrice || ''),
        revenue: String(item.revenue || ''), product: item.product || '', recipientName: masked ? '' : recipient.name || '',
        recipientPhone: masked ? '' : recipient.phone || '', recipientAddress: masked ? '' : recipient.address || '',
        recipientAddress2: masked ? '' : recipient.address2 || '', city: masked ? '' : recipient.city || '',
        state: masked ? '' : recipient.state || '', postalCode: masked ? '' : recipient.postalCode || '',
        country: masked ? '' : recipient.country || '', email: masked ? '' : recipient.email || ''
      };
      const values = mapRowByHeader(visibleHeaders, resolvedMapping, source);
      for (const header of visibleHeaders) {
        if (MANUAL_HEADERS.has(header) || /^shape$/i.test(header) || /^dimension$/i.test(header)) values[header] = '';
      }
      rows.push({
        shopId: order.shopId, shopName: order.shopName, orderId: String(order.orderId), packageId, lineItemId, key,
        action: duplicate ? 'duplicate' : review ? 'needs-review' : 'append',
        reason: review ? 'Thiếu line-item ID có thể xác định duy nhất.' : '',
        groupHighlight: Boolean(packageId), groupStyle: packageId ? groupStyles.get(packageId) : 0,
        values
      });
    }
  }
  return {
    mode: 'preview-only', tab, headers: visibleHeaders, rows, totalRows: rows.length,
    counts: { append, duplicates, needsReview, updates: 0 }, canWrite: false,
    writeReason: 'Preview không ghi Google Sheet; khóa ghi phải được xác minh riêng.', readAt
  };
}
