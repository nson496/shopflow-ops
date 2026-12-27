import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';

const shops = [
  { id: 'shop-us', name: 'Sample Shop', market: 'US' },
  { id: 'shop-uk', name: 'Nail Atelier', market: 'UK' },
  { id: 'shop-th', name: 'LunaCraft TH', market: 'TH' }
];

function seed() {
  return {
    version: 1,
    orders: [
      { shopId: 'shop-us', orderId: 'SC-DEMO-US-1001', placedAt: '2026-12-14T09:15:00+07:00', status: 'awaiting_shipment', statusLabel: 'Chờ gửi hàng', tracking: '', labelId: '', packageId: '', packageSuggestionId: 'pkg-suggest-us-01', recipient: { masked: true, country: 'US' }, items: [{ lineId: 'SC-LI-1001-1', sku: 'NA-OVAL-04', product: 'Bộ móng Oval hồng sữa', variant: 'M · 24 móng', quantity: 1, unitPrice: '18.90 USD' }] },
      { shopId: 'shop-us', orderId: 'SC-DEMO-US-1002', placedAt: '2026-12-14T09:12:00+07:00', status: 'awaiting_shipment', statusLabel: 'Chờ gửi hàng', tracking: '', labelId: '', packageId: '', packageSuggestionId: 'pkg-suggest-us-01', recipient: { masked: true, country: 'US' }, items: [{ lineId: 'SC-LI-1002-1', sku: 'NA-CHROME-02', product: 'Bộ móng Chrome ánh bạc', variant: 'S · 24 móng', quantity: 1, unitPrice: '19.50 USD' }] },
      { shopId: 'shop-uk', orderId: 'SC-DEMO-UK-2001', placedAt: '2026-12-13T16:44:00+07:00', status: 'awaiting_shipment', statusLabel: 'Chờ gửi hàng', tracking: '', labelId: '', packageId: '', recipient: { masked: true, country: 'GB' }, items: [{ lineId: 'SC-LI-2001-1', sku: 'NA-ALMOND-07', product: 'Bộ móng Almond hoa nhỏ', variant: 'L · 24 móng', quantity: 2, unitPrice: '19.00 GBP' }, { lineId: '', sku: '', product: 'Charm hoa resin mini', variant: 'Bạc', quantity: 1, unitPrice: '3.50 GBP' }] },
      { shopId: 'shop-th', orderId: 'SC-DEMO-TH-3001', placedAt: '2026-12-13T11:22:00+07:00', status: 'in_transit', statusLabel: 'Đang vận chuyển', tracking: 'TH-DEMO-TRACK-0301', labelId: '', packageId: 'SC-PKG-TH-0301', recipient: { masked: true, country: 'TH' }, items: [{ lineId: 'SC-LI-3001-1', sku: 'NA-PEARL-03', product: 'Bộ móng ngọc trai', variant: 'S · 24 móng', quantity: 1, unitPrice: '590 THB' }] }
    ],
    packageSuggestions: [{ id: 'pkg-suggest-us-01', shopId: 'shop-us', orderIds: ['SC-DEMO-US-1001', 'SC-DEMO-US-1002'], proposedTracking: 'US-DEMO-TRACK-0101', status: 'suggested' }],
    conversations: [
      { id: 'SC-MSG-US-01', shopId: 'shop-us', buyer: 'Khách demo #101', orderId: 'SC-DEMO-US-1001', unread: true, updatedAt: '2026-12-14T10:04:00+07:00', messages: [{ from: 'buyer', text: 'Does this set include the glue tabs?', time: '10:04' }] },
      { id: 'SC-MSG-UK-01', shopId: 'shop-uk', buyer: 'Khách demo #202', orderId: 'SC-DEMO-UK-2001', unread: true, updatedAt: '2026-12-13T17:30:00+07:00', messages: [{ from: 'buyer', text: 'Could you confirm the size in this order?', time: '17:30' }] },
      { id: 'SC-MSG-TH-01', shopId: 'shop-th', buyer: 'Khách demo #303', orderId: 'SC-DEMO-TH-3001', unread: false, updatedAt: '2026-12-13T12:05:00+07:00', messages: [{ from: 'buyer', text: 'ขอบคุณค่ะ', time: '12:05' }] }
    ],
    listings: [],
    labels: []
  };
}

const copy = value => JSON.parse(JSON.stringify(value));
const safeId = value => String(value || '').trim().slice(0, 180);
const shopById = id => shops.find(shop => shop.id === id);

function makePdf(lines) {
  const text = lines.map(line => String(line).replace(/[^\x20-\x7E]/g, '?').replace(/[()\\]/g, '\\$&')).join(') Tj 0 -18 Td (');
  const stream = `BT /F1 12 Tf 48 760 Td (${text}) Tj ET`;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`
  ];
  let body = '%PDF-1.4\n';
  const offsets = [0];
  for (let index = 0; index < objects.length; index++) {
    offsets.push(Buffer.byteLength(body));
    body += `${index + 1} 0 obj\n${objects[index]}\nendobj\n`;
  }
  const xref = Buffer.byteLength(body);
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets.slice(1)) body += `${String(offset).padStart(10, '0')} 00000 n \n`;
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return Buffer.from(body, 'ascii');
}

export function createSellerCenterDemo({ storageFile = '', clock = () => new Date() } = {}) {
  let data = seed();
  let initialized = false;
  const openProfiles = new Map();
  const preopenedProfiles = new Set();
  const labelBytes = new Map();

  async function persist() {
    if (!storageFile) return;
    await mkdir(path.dirname(storageFile), { recursive: true });
    const temporary = `${storageFile}.${randomUUID()}.tmp`;
    await writeFile(temporary, JSON.stringify(data, null, 2), { mode: 0o600 });
    await rename(temporary, storageFile);
  }
  async function initialize() {
    if (initialized) return;
    if (storageFile) {
      try {
        const saved = JSON.parse(await readFile(storageFile, 'utf8'));
        if (saved?.version === 1) data = { ...seed(), ...saved };
      } catch (error) {
        if (error.code !== 'ENOENT') throw new Error('Tệp dữ liệu Seller Center demo không đọc được.');
      }
    }
    initialized = true;
  }
  async function ensure() { await initialize(); }

  function requireShop(shopId) {
    const shop = shopById(safeId(shopId));
    if (!shop) throw new Error('Shop demo không tồn tại trong Seller Center giả lập.');
    return shop;
  }
  async function openProfile(profileId, shopId) {
    await ensure();
    const profile = safeId(profileId);
    const shop = requireShop(shopId);
    if (!profile || !profile.startsWith('demo-profile:')) throw new Error('Chỉ profile demo mới được mở trong simulator.');
    if (openProfiles.has(profile)) return { opened: false, alreadyActive: true, shopId: openProfiles.get(profile) };
    if (preopenedProfiles.has(profile)) { openProfiles.set(profile, shop.id); return { opened: false, alreadyActive: true, shopId: shop.id }; }
    openProfiles.set(profile, shop.id);
    return { opened: true, alreadyActive: false, shopId: shop.id };
  }
  async function closeProfile(profileId) {
    const profile = safeId(profileId);
    if (preopenedProfiles.has(profile)) return { closed: false, preserved: true };
    return { closed: openProfiles.delete(profile), preserved: false };
  }
  async function verifyShop(profileId, expectedShopId) {
    await ensure();
    const profile = safeId(profileId);
    const expected = requireShop(expectedShopId);
    const actualShopId = openProfiles.get(profile) || '';
    const actual = shopById(actualShopId);
    return { verified: actualShopId === expected.id, expectedShopId: expected.id, actualShopId, shopName: actual?.name || '' };
  }
  async function readOrders({ shopId, status = '', page = 1, pageSize = 20 } = {}) {
    await ensure();
    requireShop(shopId);
    const limit = Math.max(1, Math.min(50, Number(pageSize) || 20));
    const pageNumber = Math.max(1, Number(page) || 1);
    const filtered = data.orders.filter(order => order.shopId === shopId && (!status || order.status === status));
    const orders = filtered.slice((pageNumber - 1) * limit, pageNumber * limit).map(copy);
    return { orders, page: pageNumber, pageSize: limit, total: filtered.length, hasMore: pageNumber * limit < filtered.length, source: 'seller-center-local-demo' };
  }
  async function readAllOrders({ shopId, status = '', pageSize = 20 } = {}) {
    const pages = [];
    let page = 1;
    let result;
    do { result = await readOrders({ shopId, status, page, pageSize }); pages.push(...result.orders); page++; } while (result.hasMore);
    return pages;
  }
  async function listConversations({ shopId } = {}) {
    await ensure();
    requireShop(shopId);
    return data.conversations.filter(item => item.shopId === shopId).map(copy);
  }
  async function markConversationRead(conversationId) {
    await ensure();
    const conversation = data.conversations.find(item => item.id === safeId(conversationId));
    if (!conversation) throw new Error('Không tìm thấy hội thoại trong simulator.');
    conversation.unread = false;
    await persist();
    return copy(conversation);
  }
  async function confirmPackageSuggestion(suggestionId, { confirm = false } = {}) {
    await ensure();
    if (confirm !== true) throw new Error('Chỉ xác nhận nhóm kiện khi nhân viên bấm xác nhận.');
    const suggestion = data.packageSuggestions.find(item => item.id === safeId(suggestionId));
    if (!suggestion) throw new Error('Không tìm thấy gợi ý nhóm kiện trong simulator.');
    if (suggestion.status === 'confirmed') return copy(suggestion);
    if (suggestion.orderIds.length < 2) throw new Error('Gợi ý kiện không có đủ hai đơn để xác nhận.');
    const matches = suggestion.orderIds.map(orderId => data.orders.find(order => order.shopId === suggestion.shopId && order.orderId === orderId));
    if (matches.some(order => !order)) throw new Error('Đơn trong gợi ý nhóm kiện không còn tồn tại.');
    suggestion.status = 'confirmed';
    suggestion.packageId = `SC-PKG-${suggestion.id.slice(-6).toUpperCase()}`;
    suggestion.confirmedAt = clock().toISOString();
    for (const order of matches) { order.packageId = suggestion.packageId; order.tracking = suggestion.proposedTracking; }
    await persist();
    return copy(suggestion);
  }
  async function sendReply({ conversationId, text, confirm = false, requestId = '' } = {}) {
    await ensure();
    if (confirm !== true) throw new Error('Chưa xác nhận gửi phản hồi giả lập.');
    const clean = String(text || '').trim();
    if (!clean || clean.length > 2000) throw new Error('Phản hồi phải có từ 1 đến 2000 ký tự.');
    const conversation = data.conversations.find(item => item.id === safeId(conversationId));
    if (!conversation) throw new Error('Không tìm thấy hội thoại trong simulator.');
    const request = safeId(requestId);
    if (request) {
      const prior = conversation.messages.find(message => message.requestId === request);
      if (prior) return { sent: true, duplicate: true, conversation: copy(conversation), message: copy(prior) };
    }
    const message = { from: 'staff', text: clean, time: clock().toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' }), delivery: 'sent_demo', requestId: request || randomUUID() };
    conversation.messages.push(message);
    conversation.unread = false;
    conversation.updatedAt = clock().toISOString();
    await persist();
    return { sent: true, duplicate: false, conversation: copy(conversation), message: copy(message), confirmation: 'sent_in_local_simulator' };
  }
  async function publishListing({ product, shopId, listing = {}, confirm = false } = {}) {
    await ensure();
    if (confirm !== true) throw new Error('Chỉ đăng listing demo sau khi nhân viên bấm xác nhận.');
    const shop = requireShop(shopId);
    if (!product?.id || product.status !== 'approved' || product.rightsConfirmed !== true) throw new Error('Listing cần sản phẩm đã duyệt và xác nhận quyền nội dung.');
    const title = String(listing.title || '').trim();
    const price = String(listing.price || '').trim();
    if (Array.from(title).length < 136 || Array.from(title).length > 150) throw new Error('Title listing demo phải dài 136–150 ký tự theo cấu hình nội bộ.');
    if (!price) throw new Error(`Chưa có giá cho shop ${shop.name}.`);
    const prior = data.listings.find(item => item.productId === product.id && item.shopId === shopId);
    if (prior) return { ...copy(prior), duplicate: true };
    const listingId = `DEMO-LIST-${randomUUID().slice(0, 8).toUpperCase()}`;
    const record = { id: listingId, listingId, productId: product.id, shopId, shopName: shop.name, market: shop.market, title, price, skuLimit: Math.max(1, Math.min(300, Number(listing.skuLimit) || 5)), status: 'published_demo', url: `http://127.0.0.1:4173/seller-center-demo.html#listing-${listingId}`, confirmedAt: clock().toISOString() };
    data.listings.push(record);
    await persist();
    return copy(record);
  }
  async function createLabel({ shopId, orderId, packageId = '' } = {}) {
    await ensure();
    requireShop(shopId);
    const orders = data.orders.filter(order => order.shopId === shopId && (packageId ? order.packageId === packageId : order.orderId === orderId));
    if (!orders.length) throw new Error('Không tìm thấy đơn hoặc kiện để tạo label giả lập.');
    const existingId = orders[0].labelId;
    if (existingId && data.labels.some(label => label.id === existingId)) return copy(data.labels.find(label => label.id === existingId));
    const labelId = `SC-LABEL-${randomUUID().slice(0, 8).toUpperCase()}`;
    const sharedOrderIds = orders.map(order => order.orderId);
    const displayId = packageId || orders[0].orderId;
    const filename = `${sharedOrderIds.join('_').replace(/[^A-Za-z0-9._-]/g, '-')}.pdf`;
    const bytes = makePdf(['SHOPFLOW LOCAL SELLER CENTER DEMO', `Shop: ${shopId}`, `Order/package: ${displayId}`, `Tracking: ${orders[0].tracking || 'PENDING'}`, `Orders: ${sharedOrderIds.join(', ')}`]);
    const label = { id: labelId, shopId, orderIds: sharedOrderIds, packageId, tracking: orders[0].tracking || '', filename, mimeType: 'application/pdf', createdAt: clock().toISOString(), status: 'ready_demo', driveStatus: 'pending' };
    data.labels.push(label);
    for (const order of orders) order.labelId = labelId;
    labelBytes.set(labelId, bytes);
    await persist();
    return copy(label);
  }
  async function getLabel(labelId) {
    await ensure();
    const label = data.labels.find(item => item.id === safeId(labelId));
    if (!label) return null;
    if (!labelBytes.has(label.id)) {
      const bytes = makePdf(['SHOPFLOW LOCAL SELLER CENTER DEMO', `Shop: ${label.shopId}`, `Order/package: ${label.packageId || label.orderIds.join(', ')}`, `Tracking: ${label.tracking || 'PENDING'}`, `Orders: ${label.orderIds.join(', ')}`]);
      labelBytes.set(label.id, bytes);
    }
    return { ...copy(label), bytes: Buffer.from(labelBytes.get(label.id)) };
  }
  async function markLabelUploaded(labelId, driveFile) {
    await ensure();
    const label = data.labels.find(item => item.id === safeId(labelId));
    if (!label) throw new Error('Không tìm thấy label trong simulator.');
    label.driveStatus = 'uploaded'; label.driveFile = copy(driveFile); label.driveUploadedAt = clock().toISOString();
    await persist();
    return copy(label);
  }
  async function snapshot() { await ensure(); return copy({ shops, ...data }); }
  async function seedPreopenedProfile(shopId) { const shop = requireShop(shopId); preopenedProfiles.add(`demo-profile:${shop.id}`); openProfiles.set(`demo-profile:${shop.id}`, shop.id); }

  return { initialize, snapshot, openProfile, closeProfile, verifyShop, readOrders, readAllOrders, listConversations, markConversationRead, confirmPackageSuggestion, sendReply, publishListing, createLabel, getLabel, markLabelUploaded, seedPreopenedProfile };
}

export const SELLER_CENTER_DEMO_SHOPS = copy(shops);
