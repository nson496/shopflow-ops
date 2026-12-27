import { createHash } from 'node:crypto';
import { mergeSellerCenterOrders } from './seller-center-sync.mjs';

const fail = (code, message) => Object.assign(new Error(message), { code });
const orderSignature = orders => createHash('sha256').update(JSON.stringify((orders || []).map(order => [
  String(order.orderId || ''), String(order.status || ''), String(order.tracking || ''),
  (order.items || []).map(item => [String(item.lineId || ''), String(item.product || ''), String(item.variant || ''), Number(item.quantity || 0)])
]))).digest('hex');

export function createOrderSyncDryRun({ orderSource, sheetAdapter, now = () => new Date().toISOString() } = {}) {
  if (!orderSource?.readOrders || !sheetAdapter?.preview || sheetAdapter.mode !== 'mock-dry-run') throw new TypeError('Dry-run chỉ nhận order source có pagination và mock Sheet adapter.');

  async function run({ shopId, status = '', pageSize = 20, existingOrders = [], shops = [], sheetSyncKeys = [], sheetOptions = {} } = {}) {
    const selectedShop = String(shopId || '').trim();
    if (!selectedShop) throw fail('SHOP_REQUIRED', 'Chọn shop trước khi chạy dry-run.');
    const size = Number(pageSize);
    if (!Number.isInteger(size) || size < 1 || size > 50) throw fail('PAGE_SIZE_INVALID', 'Page size phải là số nguyên từ 1 đến 50.');

    const remoteOrders = [];
    const signatures = new Set();
    const orderIds = new Set();
    let total = null, pageNumber = 1, pagesRead = 0;
    while (true) {
      let page;
      try { page = await orderSource.readOrders({ shopId: selectedShop, status, page: pageNumber, pageSize: size }); }
      catch { throw fail('MOCK_SOURCE_READ_FAILED', `Mock order source lỗi tại trang ${pageNumber}.`); }
      if (page?.source !== 'seller-center-local-demo') throw fail('NON_MOCK_SOURCE_REJECTED', 'Dry-run chỉ chấp nhận Seller Center local simulator.');
      if (Number(page.page) !== pageNumber || Number(page.pageSize) !== size || !Array.isArray(page.orders) || page.orders.length > size || typeof page.hasMore !== 'boolean' || !Number.isInteger(Number(page.total))) {
        throw fail('PAGINATION_SHAPE_INVALID', `Mock order source trả pagination không hợp lệ tại trang ${pageNumber}.`);
      }
      if (Number(page.total) < 0 || page.total > 100_000 || page.orders.some(order => !order || typeof order !== 'object' || !String(order.orderId || '').trim() || !Array.isArray(order.items))) {
        throw fail('ORDER_DATA_INVALID', `Mock order source có dữ liệu đơn không hợp lệ tại trang ${pageNumber}.`);
      }
      if (total === null) total = Number(page.total);
      else if (Number(page.total) !== total) throw fail('PAGINATION_TOTAL_CHANGED', 'Tổng số đơn thay đổi giữa các trang; dry-run đã dừng.');
      const signature = orderSignature(page.orders);
      if (signatures.has(signature)) throw fail('PAGINATION_REPEAT', `Mock order source lặp trang ${pageNumber}; dry-run đã dừng.`);
      signatures.add(signature);
      if (page.hasMore && page.orders.length === 0) throw fail('PAGINATION_EMPTY_PAGE', `Trang ${pageNumber} rỗng nhưng source báo còn trang tiếp.`);
      for(const order of page.orders){const orderId=String(order.orderId);if(orderIds.has(orderId))throw fail('PAGINATION_DUPLICATE_ORDER',`Order ID lặp giữa các trang tại trang ${pageNumber}; dry-run đã dừng.`);orderIds.add(orderId);}
      remoteOrders.push(...page.orders);
      pagesRead++;
      if (!page.hasMore) break;
      if (pageNumber >= Math.max(1, total)) throw fail('PAGINATION_LIMIT', 'Mock source báo còn trang vượt quá số đơn đã khai báo; dry-run đã dừng.');
      pageNumber++;
    }
    if (remoteOrders.length !== total) throw fail('PAGINATION_COUNT_MISMATCH', `Đã đọc ${remoteOrders.length}/${total} đơn; dry-run không tạo preview Sheet.`);

    const draftOrders = structuredClone(existingOrders);
    const draftShops = structuredClone(shops);
    let nextId = 0;
    const merge = mergeSellerCenterOrders({
      orders: draftOrders, shops: draftShops, shopId: selectedShop, remoteOrders,
      createId: prefix => `${prefix}-dry-run-${++nextId}`, now, sourceSystem: 'seller-center-demo', sourceMode: 'local-simulator'
    });
    const remoteIds = new Set(remoteOrders.map(order => String(order.orderId || '')));
    const mergedByOrderId = new Map(draftOrders.filter(order => order.shopId === selectedShop && order.sourceSystem === 'seller-center-demo' && remoteIds.has(String(order.orderId))).map(order => [String(order.orderId),order]));
    const candidateOrders = remoteOrders.map(order => mergedByOrderId.get(String(order.orderId || ''))).filter(Boolean);
    const sheetPreview = await sheetAdapter.preview({
      ...sheetOptions, orders: candidateOrders, shopId: selectedShop, sheetSyncKeys
    });
    const snapshot = typeof orderSource.snapshot === 'function' ? await orderSource.snapshot() : null;
    const suggestions = (snapshot?.packageSuggestions || []).filter(item => item.shopId === selectedShop && item.orderIds?.some(orderId => remoteIds.has(String(orderId))));
    const palette = [2, 3, 4, 5];
    const packageSuggestions = suggestions.map((item, index) => ({
      id: String(item.id), status: String(item.status || ''), orderIds: item.orderIds.map(String),
      suggestedTracking: String(item.proposedTracking || ''), trackingIsProposal: item.status !== 'confirmed',
      groupStyle: palette[index % palette.length]
    }));
    const suggestionByOrder = new Map();
    for (const item of packageSuggestions) for (const orderId of item.orderIds) suggestionByOrder.set(orderId, item);
    const previewRows = sheetPreview.rows.map(row => {
      const suggestion = suggestionByOrder.get(row.orderId);
      return {
        ...row,
        packageSuggestionId: suggestion?.id || '',
        packageSuggestionOrderIds: suggestion?.orderIds || [],
        suggestedTracking: suggestion?.suggestedTracking || '',
        groupStyle: suggestion?.groupStyle || row.groupStyle || 0,
        packageGroupHighlight: Boolean(row.groupHighlight || suggestion)
      };
    });
    const itemCount = remoteOrders.reduce((sum, order) => sum + (order.items || []).length, 0);
    const sheetWrites = sheetAdapter.stats?.().writeAttempts || 0;
    return {
      mode: 'dry-run', source: 'seller-center-local-demo', shopId: selectedShop, status,
      pagesRead, ordersRead: remoteOrders.length, lineItemsRead: itemCount,
      merge, sheetPreview: { ...sheetPreview, rows: previewRows }, packageSuggestions,
      sideEffects: { shopFlowWrites: 0, sheetWrites, driveUploads: 0, platformWrites: 0, profileStarts: 0, profileCloses: 0 },
      completedAt: now()
    };
  }

  return { run };
}
