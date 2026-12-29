const fail = (code, message) => Object.assign(new Error(message), { code });

/** One-shot, read-only browser test. The selected AdsPower profile is never started or closed. */
export function createSellerCenterLocalReadTest({ profileAdapter, connector, uiAdapter } = {}) {
  if (typeof profileAdapter?.inspectExistingBrowserSession !== 'function'
    || typeof connector?.connect !== 'function'
    || typeof uiAdapter?.verifyShop !== 'function'
    || typeof uiAdapter?.readOrderPreview !== 'function'
    || typeof uiAdapter?.handleNotifications !== 'function') {
    throw new TypeError('Local Seller Center read test requires profile, CDP, and UI adapters.');
  }

  return {
    async run({ labelOrderId, profileId, shopId, shopName, maxRows = 12 } = {}) {
      const existing = await profileAdapter.inspectExistingBrowserSession(profileId);
      if (!existing.profileOpen) throw fail('ADSPOWER_PROFILE_NOT_OPEN', 'Mở đúng profile trong AdsPower trước khi thử đọc đơn.');
      if (!existing.endpointPresent || !existing.browserWSEndpoint) throw fail('ADSPOWER_CDP_ENDPOINT_MISSING', existing.endpointError || 'Profile đang mở nhưng AdsPower chưa trả CDP endpoint.');
      const attached = await connector.connect({ browserWSEndpoint: existing.browserWSEndpoint });
      let disconnectError;
      try {
        const page = attached.page;
        // A zero-dismissal check observes notices but never clicks them.
        const notices = await uiAdapter.handleNotifications({ page, expectedShopId: shopId, expectedShopName: shopName, maxDismissals: 0, ignorePassiveBanners: true });
        const verified = await uiAdapter.verifyShop({ page, expectedShopId: shopId, expectedShopName: shopName });
        const preview = await uiAdapter.readOrderPreview({ page, maxRows, labelOrderId });
        const parsed = new URL(page.url());
        parsed.username = ''; parsed.password = ''; parsed.search = ''; parsed.hash = '';
        return {
          readOnly: true, profilePreserved: true, scope: preview.scope,
          shop: { id: shopId, name: verified.shopName },
          page: { domain: parsed.hostname.toLowerCase(), url: parsed.href.slice(0, 400), title: String(await page.title().catch(() => '')).slice(0, 160) },
          headers: preview.headers, rows: preview.rows, notices,
          personalDataRead: false
        };
      } finally {
        try { await attached.disconnect(); }
        catch (error) { disconnectError = error; }
        if (disconnectError) throw fail('CDP_DISCONNECT_FAILED', 'Không xác nhận được đã ngắt CDP; kiểm tra kết nối trước khi chạy lại.');
      }
    },
    async runOrderDetail({ profileId, shopId, shopName, orderId, maxRows = 20, freshOrders = false } = {}) {
      if (typeof uiAdapter.openOrderAndReadDetailPreview !== 'function') throw fail('SELLER_CENTER_ORDER_DETAIL_PREVIEW_UNAVAILABLE', 'Adapter chưa có bước mở và đọc chi tiết đơn chỉ đọc.');
      const targetOrderId = String(orderId || '').trim();
      if (!targetOrderId) throw fail('SELLER_CENTER_ORDER_ID_REQUIRED', 'Nhập ID đơn cần đối chiếu trước khi đọc chi tiết.');
      const existing = await profileAdapter.inspectExistingBrowserSession(profileId);
      if (!existing.profileOpen) throw fail('ADSPOWER_PROFILE_NOT_OPEN', 'Mở đúng profile trong AdsPower trước khi thử đọc chi tiết đơn.');
      if (!existing.endpointPresent || !existing.browserWSEndpoint) throw fail('ADSPOWER_CDP_ENDPOINT_MISSING', existing.endpointError || 'Profile đang mở nhưng AdsPower chưa trả CDP endpoint.');
      const attached = freshOrders ? await connector.connectDaily(existing) : await connector.connect(existing);
      let disconnectError;
      try {
        const page = attached.page;
        const notices = await uiAdapter.handleNotifications({ page, expectedShopId: shopId, expectedShopName: shopName, maxDismissals: 0, ignorePassiveBanners: true });
        const verified = await uiAdapter.verifyShop({ page, expectedShopId: shopId, expectedShopName: shopName });
        const preview = await uiAdapter.openOrderAndReadDetailPreview({ page, orderId: targetOrderId, shopId, shopName, maxRows });
        const parsed = new URL(page.url());
        parsed.username = ''; parsed.password = ''; parsed.search = ''; parsed.hash = '';
        return {
          readOnly: true, profilePreserved: true, scope: preview.scope,
          shop: { id: shopId, name: verified.shopName },
          page: { domain: parsed.hostname.toLowerCase(), url: parsed.href.slice(0, 400), title: String(await page.title().catch(() => '')).slice(0, 160) },
          orderId: preview.orderId, orderStatus: preview.orderStatus, placedAt: preview.placedAt,
          tracking: preview.tracking, labelAvailable: preview.labelAvailable,
          items: preview.items, lineItemCount: preview.lineItemCount,
          truncated: preview.truncated, openedViaOrderLink: preview.openedViaOrderLink === true,
          recognizedFields: preview.recognizedFields, notices,
          personalDataRead: false, writeEnabled: false
        };
      } finally {
        try { await attached.disconnect(); }
        catch { disconnectError = true; }
        if (disconnectError) throw fail('CDP_DISCONNECT_FAILED', 'Không xác nhận được đã ngắt CDP; kiểm tra kết nối trước khi chạy lại.');
      }
    },
    async runAllOrders({ pendingLabelIds, profileId, shopId, shopName, status = '', maxOrders = 5000, maxPages = 500, onProgress, signal, freshOrders = false, skipUnavailableDetails = false } = {}) {
      if (typeof uiAdapter.readAllOrderDetails !== 'function') throw fail('SELLER_CENTER_BULK_ORDER_READ_UNAVAILABLE', 'Adapter chưa có luồng đọc toàn bộ chi tiết đơn chỉ đọc.');
      const existing = await profileAdapter.inspectExistingBrowserSession(profileId);
      signal?.throwIfAborted();
      if (!existing.profileOpen) throw fail('ADSPOWER_PROFILE_NOT_OPEN', 'Mở đúng profile trong AdsPower trước khi thử đọc toàn bộ đơn.');
      if (!existing.endpointPresent || !existing.browserWSEndpoint) throw fail('ADSPOWER_CDP_ENDPOINT_MISSING', existing.endpointError || 'Profile đang mở nhưng AdsPower chưa trả CDP endpoint.');
      const connection = { ...existing, signal };
      const attached = pendingLabelIds || freshOrders
        ? await connector.connectDaily(connection)
        : await connector.connect(connection);
      let disconnectError;
      try {
        const page = attached.page;
        if (typeof onProgress === 'function') await onProgress('Xác minh tab Seller Center và shop');
        const notices = await uiAdapter.handleNotifications({ page, expectedShopId: shopId, expectedShopName: shopName, maxDismissals: 0, ignorePassiveBanners: true });
        const verified = await uiAdapter.verifyShop({ page, expectedShopId: shopId, expectedShopName: shopName });
        const result = await uiAdapter.readAllOrderDetails({ page, pendingLabelIds, shopId, shopName, status, maxOrders, maxPages, onProgress, skipUnavailableDetails });
        const parsed = new URL(page.url());
        parsed.username = ''; parsed.password = ''; parsed.search = ''; parsed.hash = '';
        return {
          readOnly: true, profilePreserved: true, shop: { id: shopId, name: verified.shopName },
          page: { domain: parsed.hostname.toLowerCase(), url: parsed.href.slice(0, 400), title: String(await page.title().catch(() => '')).slice(0, 160) },
          orders: result.orders, pendingLabels: result.pendingLabels, orderCount: result.orders.length,
          detailIssues: result.detailIssues || [],
          scannedOrderCount: result.scannedOrderCount ?? result.orders.length,
          matchingOrderCount: result.matchingOrderCount ?? result.orders.length,
          awaitingCollectionCount: result.awaitingCollectionCount,
          lineItemCount: result.orders.reduce((total, order) => total + order.items.length, 0),
          reviewLineCount: result.orders.reduce((total, order) => total + order.items.filter(item => item.lineItemReview).length, 0),
          pagesRead: result.pagesRead, paginationComplete: result.paginationComplete, scanWarning: result.scanWarning || '',
          headers: result.headers, notices, personalDataRead: false, writeEnabled: false
        };
      } finally {
        try { await attached.disconnect(); }
        catch { disconnectError = true; }
        if (disconnectError) throw fail('CDP_DISCONNECT_FAILED', 'Không xác nhận được đã ngắt CDP; kiểm tra kết nối trước khi chạy lại.');
      }
    }
  };
}
