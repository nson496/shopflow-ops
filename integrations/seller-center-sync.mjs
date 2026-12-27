import { createHash } from 'node:crypto';

const orderKey = (shopId, orderId) => `${shopId}\u001f${orderId}`;
const statusMap = { awaiting_shipment: 'new', in_transit: 'shipped', delivered: 'shipped', cancelled: 'needs_info' };

export function mergeSellerCenterOrders({ orders, shops, shopId, remoteOrders, createId, now = () => new Date().toISOString(), sourceSystem = 'seller-center-demo', sourceMode = 'local-simulator' }) {
  const shop = (shops || []).find(item => item.id === shopId);
  if (!shop || shop.id !== shopId) throw new Error('Shop không còn trong workspace.');
  let added = 0, updated = 0, ambiguous = 0, conflicts = 0;
  for (const source of remoteOrders || []) {
    const key = orderKey(shopId, source.orderId);
    let order = orders.find(item => item.sourceSystem === sourceSystem && orderKey(item.shopId, item.orderId) === key);
    const collision = orders.find(item => orderKey(item.shopId, item.orderId) === key && item.sourceSystem !== sourceSystem);
    if (!order && collision) { conflicts++; continue; }
    if (!order) {
      order = { id: createId('ord'), orderId: String(source.orderId), shopId, shopName: shop.name, placedAt: String(source.placedAt || now()), status: statusMap[source.status] || (sourceSystem === 'seller-center-demo' ? 'new' : 'needs_info'), statusLabel: String(source.statusLabel || (sourceSystem === 'seller-center-demo' ? 'Đơn mới' : 'Cần rà soát trạng thái')), owner: 'Chưa phân công', packageId: source.packageId || null, tracking: String(source.tracking || ''), trackingSource: sourceSystem, sellerLabelAvailable: source.labelAvailable === true, items: [], recipient: { masked: true }, note: '', priority: 'normal', sourceSystem, sourceMode, platformOrderStatus: String(source.status || ''), packageSuggestionId: source.packageSuggestionId || '', needsLineItemReview: source.needsLineItemReview === true, lastSyncedAt: now() };
      orders.unshift(order); added++;
    } else {
      updated++; order.platformOrderStatus = String(source.status || order.platformOrderStatus || ''); order.statusLabel = String(source.statusLabel || order.statusLabel || ''); order.placedAt = order.placedAt || String(source.placedAt || ''); order.packageSuggestionId = source.packageSuggestionId || order.packageSuggestionId || ''; order.recipient = { masked: true, country: source.recipient?.country || order.recipient?.country || '' }; order.lastSyncedAt = now();
      if (source.needsLineItemReview === true) order.needsLineItemReview = true;
      if (source.tracking && (!order.tracking || order.trackingSource === sourceSystem)) { order.tracking = String(source.tracking); order.trackingSource = sourceSystem; }
      if (source.labelAvailable === true) order.sellerLabelAvailable = true;
      if (source.packageId && !order.packageId) order.packageId = source.packageId;
    }
    const lineSeen = new Set(order.items.map(item => item.lineId).filter(Boolean));
    for (let index = 0; index < (source.items || []).length; index++) {
      const sourceItem = source.items[index] || {};
      const lineId = String(sourceItem.lineId || `needs-review-${createHash('sha256').update(`${shopId}\u001f${source.orderId}\u001f${index}`).digest('hex').slice(0, 12)}`);
      const missingLineId = !sourceItem.lineId;
      if (missingLineId) { ambiguous++; order.needsLineItemReview = true; }
      const next = { lineId, sku: String(sourceItem.sku || ''), product: String(sourceItem.product || ''), variant: String(sourceItem.variant || ''), quantity: Math.max(0, Number(sourceItem.quantity) || 0), unitPrice: String(sourceItem.unitPrice || ''), productUrl: String(sourceItem.productUrl || ''), image: String(sourceItem.image || ''), lineItemReview: missingLineId };
      const existing = order.items.find(item => item.lineId === lineId);
      if (existing) Object.assign(existing, next);
      else if (!lineSeen.has(lineId)) { order.items.push(next); lineSeen.add(lineId); }
    }
    order.items = order.items.map(item => ({ ...item }));
  }
  shop.lastSync = sourceSystem === 'seller-center-demo' ? 'Vừa đồng bộ simulator' : 'Vừa đồng bộ Seller Center qua AdsPower';
  if (sourceSystem === 'seller-center-demo') { shop.state = 'demo'; shop.stateLabel = 'Local simulator'; shop.issue = 'Nguồn Seller Center giả lập'; }
  return { added, updated, ambiguous, conflicts };
}

export function mergeSellerCenterConversations({ messages, shops, shopId, remoteMessages, now = () => new Date().toISOString() }) {
  const shop = (shops || []).find(item => item.id === shopId);
  if (!shop || shop.id !== shopId) throw new Error('Shop không còn trong workspace.');
  let added = 0, updated = 0;
  for (const source of remoteMessages || []) {
    let target = messages.find(item => item.sourceSystem === 'seller-center-demo' && item.id === source.id);
    const sourceMessages = (source.messages || []).map(message => ({ ...message, delivery: message.delivery || 'received_demo' }));
    const last = sourceMessages.at(-1) || {};
    const time = new Date(source.updatedAt || now()).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' });
    if (!target) {
      target = { id: String(source.id), shopId, shopName: shop.name, buyer: String(source.buyer || 'Khách demo'), initials: 'KD', lastMessage: String(last.text || ''), time, createdAt: String(source.updatedAt || now()), unread: source.unread === true, needsReply: last.from === 'buyer', owner: 'Chưa phân công', orderId: String(source.orderId || ''), messages: sourceMessages, sourceSystem: 'seller-center-demo', sourceMode: 'local-simulator' };
      messages.unshift(target); added++;
    } else {
      updated++; target.messages = sourceMessages; target.lastMessage = String(last.text || ''); target.time = time; target.unread = source.unread === true; target.needsReply = last.from === 'buyer'; target.updatedAt = String(source.updatedAt || now());
    }
  }
  shop.lastSync = 'Inbox simulator vừa đồng bộ';
  return { added, updated };
}

export function applySellerCenterDemoReply(messages, conversation) {
  const shopFlow = messages.find(item => item.sourceSystem === 'seller-center-demo' && item.id === conversation.id);
  if (!shopFlow) throw new Error('Hãy đồng bộ hội thoại simulator trước khi trả lời.');
  shopFlow.messages = conversation.messages.map(message => ({ ...message }));
  const last = shopFlow.messages.at(-1) || {};
  shopFlow.lastMessage = String(last.text || ''); shopFlow.needsReply = last.from === 'buyer'; shopFlow.unread = false; shopFlow.time = String(last.time || ''); shopFlow.updatedAt = conversation.updatedAt;
  return shopFlow;
}
