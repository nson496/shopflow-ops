const iso = value => (value instanceof Date ? value : new Date(value)).toISOString();

/**
 * Coordinates one daily ShopFlow pass. Sync and Drive implementations are
 * injected so the state machine can be tested without network or browser IO.
 */
export function createDailyOpsRunner({ syncOrders, resolveLabel, uploadLabel, saveRun, now = () => new Date(), createId = () => `daily-${Date.now()}` }) {
  for (const [name, value] of Object.entries({ syncOrders, resolveLabel, uploadLabel, saveRun })) {
    if (typeof value !== 'function') throw new TypeError(`${name} must be a function`);
  }
  let inFlight = null;

  async function run({ profileId, shopId, targets, trigger = 'manual' } = {}) {
    if (inFlight) return { ok: false, code: 'DAILY_RUN_ALREADY_ACTIVE', run: inFlight.snapshot };
    const selected = Array.isArray(targets) ? targets : [{profileId,shopId}];
    if (!selected.length || selected.some(item=>!String(item?.profileId||'').trim()||!String(item?.shopId||'').trim())) throw new TypeError('At least one mapped profile and shop are required.');
    if(new Set(selected.map(item=>item.profileId)).size!==selected.length)throw new TypeError('Duplicate profiles in daily run.');
    const first=selected[0];

    const run = {
      id: createId(), trigger, profileId:first.profileId, shopId:first.shopId,
      profileIds:selected.map(item=>item.profileId),targets:selected.map(item=>({profileId:item.profileId,shopId:item.shopId,profileName:item.profileName||'',shopName:item.shopName||''})),results:[],
      status: 'running', stage: 'Đang chuẩn bị',
      startedAt: iso(now()), finishedAt: '', orderCount: 0, scannedOrderCount: 0, newOrderCount: 0,
      sheetWritten: 0, labelsUploaded: 0, labelsPending:0, notifications: [], errorCode: ''
    };
    const active = { snapshot: run };
    inFlight = active;
    const save = async () => { active.snapshot = structuredClone(run); await saveRun(structuredClone(run)); };
    function recordScan(summary, progress) {
      if (!progress || (progress.pagesRead === 0 && !summary.scanAvailable)) return;
      const orderCount = Number(progress.orderCount ?? progress.orders?.length ?? 0);
      const scannedOrderCount = Number(progress.scannedOrderCount ?? orderCount);
      const matchingOrderCount = Number(progress.matchingOrderCount ?? orderCount);
      run.orderCount += orderCount - summary.orderCount;
      run.scannedOrderCount += scannedOrderCount - (summary.scannedOrderCount ?? 0);
      run.matchingOrderCount = (run.matchingOrderCount ?? 0) + matchingOrderCount - (summary.matchingOrderCount ?? 0);
      if (progress.awaitingCollectionCount !== undefined) {
        run.awaitingCollectionCount = (run.awaitingCollectionCount ?? 0) + progress.awaitingCollectionCount - (summary.awaitingCollectionCount ?? 0);
        summary.awaitingCollectionCount = progress.awaitingCollectionCount;
      }
      Object.assign(summary, {scanAvailable:true, orderCount, scannedOrderCount, matchingOrderCount,
        pagesRead:progress.pagesRead ?? summary.pagesRead});
      summary.scanComplete ??= false;
    }

    try {
      for(const target of selected){
      const {profileId,shopId}=target;
      const summary={profileId,shopId,profileName:target.profileName||profileId,shopName:target.shopName||shopId,status:'running',orderCount:0,newOrderCount:0,sheetWritten:0,labelsUploaded:0,labelsPending:0};
      run.results.push(summary);
      run.stage = `${summary.profileName}: đang đọc đơn và cập nhật Sheet`;
      await save();
      const sync = await syncOrders({ profileId, shopId, onStage: (stage, progress) => {
        run.stage = String(stage || run.stage);
        recordScan(summary, progress);
        return save();
      } });
      const newOrders = Array.isArray(sync?.newOrders) ? sync.newOrders : [];
      if (sync?.preview) {
        recordScan(summary, sync.preview);
        summary.scanComplete = sync.preview.paginationComplete !== false && !sync.preview.scanWarning;
      }
      if (Array.isArray(sync?.newOrders)) {
        summary.newOrdersKnown = true;
        summary.newOrderCount = newOrders.length;
        run.newOrderCount += summary.newOrderCount;
      }
      if (!sync || sync.ok !== true || sync.status !== 'completed' || sync.sheetSync?.status !== 'written') {
        run.status = sync?.status === 'blocked' ? 'blocked' : 'needs_review';
        run.errorCode = String(sync?.code || sync?.error?.code || sync?.sheetSync?.code || (sync?.sheetSync?.status === 'written' ? 'ORDER_SYNC_UNCONFIRMED' : 'ORDER_OR_SHEET_RESULT_UNCERTAIN'));
        summary.failedStage = run.stage;
        run.failedStage = run.stage;
        run.notifications.push({ profileId,shopId,kind: 'needs_review', message: String(sync?.error?.message || sync?.error || sync?.sheetSync?.message || 'Chưa xác nhận chắc chắn kết quả đồng bộ đơn và Google Sheet. Đã dừng; cần đối chiếu trước khi chạy lại.') });
        summary.status=run.status;
        break;
      }

      summary.scanWarning = sync.preview?.scanWarning || '';
      if (summary.scanWarning) run.notifications.push({ profileId, shopId, kind: 'scan_warning', message: summary.scanWarning });
      summary.sheetWritten=Number(sync.sheetSync?.written || 0);
      run.sheetWritten += summary.sheetWritten;
      const targets = sync.labelOrders ?? newOrders;
      run.stage = 'Đang kiểm tra nhãn trên TikTok và Drive';
      await save();

      for (const order of targets) {
        let match;
        try { match = await resolveLabel({ order, shopId, profileId, onStage: stage => { run.stage = stage; return save(); } }); }
        catch (error) {
          run.notifications.push({ profileId,shopId,orderId: order.orderId, kind: 'needs_review', message: `Order ${order.orderId}: không xác minh được Label (${String(error?.code || 'LABEL_LOOKUP_FAILED')}).` });
          run.status = 'needs_review';
          break;
        }
        if (match?.status === 'uploaded') continue;
        if (match?.status === 'missing') {run.labelsPending++;summary.labelsPending++;}
        if (match?.status !== 'available' || !match.label || !match.bytes) {
          run.notifications.push({ profileId,shopId,orderId: order.orderId, kind: ['ambiguous','uncertain'].includes(match?.status) ? 'needs_review' : 'label_missing', message: match?.message || `Order ${order.orderId}: chưa có file Label sẵn sàng trong ShopFlow.` });
          if (match?.status === 'ambiguous' || match?.status === 'uncertain') {
            run.status = 'needs_review';
            break;
          }
          continue;
        }

        run.stage = `Đang đưa Label Order ${order.orderId} lên Drive`;
        await save();
        try {
          const uploaded = await uploadLabel({ label: match.label, bytes: match.bytes, mimeType: match.mimeType || 'application/pdf', shopId });
          if (!uploaded?.ok) throw Object.assign(new Error('Drive chưa xác nhận chắc chắn kết quả upload.'), { code: uploaded?.code || 'DRIVE_UPLOAD_UNCONFIRMED', uncertain: true });
          run.labelsUploaded += uploaded.duplicate ? 0 : 1;
          summary.labelsUploaded += uploaded.duplicate ? 0 : 1;
        } catch (error) {
          run.status = 'needs_review';
          run.errorCode = String(error?.code || 'DRIVE_UPLOAD_UNCERTAIN');
          run.notifications.push({ profileId,shopId,orderId: order.orderId, kind: 'needs_review', message: `Order ${order.orderId}: kết quả Drive chưa chắc chắn. Dừng tại đây, không tự thử lại; hãy đối chiếu Drive/ShopFlow.` });
          break;
        }
      }

      summary.status=run.status==='needs_review'?'needs_review':summary.labelsPending||summary.scanWarning?'partial':'completed';
      if(run.status==='needs_review'){
        summary.failedStage = run.stage;
        run.failedStage = run.stage;
        break;
      }
      }

      if (run.status !== 'needs_review'&&run.status!=='blocked') run.status = run.notifications.length ? 'partial' : 'completed';
      run.stage = run.status === 'completed' ? 'Hoàn tất' : run.status === 'partial' ? 'Hoàn tất một phần · cần xem thông báo' : 'Đã dừng · cần đối chiếu';
      return await finish();
    } catch (error) {
      run.failedStage = run.stage;
      const summary = run.results.at(-1);
      if (summary?.status === 'running') {
        summary.status = 'needs_review';
        summary.failedStage = run.stage;
      }
      run.status = 'needs_review';
      run.stage = 'Đã dừng · cần đối chiếu';
      run.errorCode = String(error?.code || 'DAILY_RUN_UNCERTAIN');
      run.notifications.push({ kind: 'needs_review', message: 'Lượt chạy dừng do lỗi; không tự chạy lại vì chưa xác định được toàn bộ kết quả.' });
      return await finish();
    } finally {
      inFlight = null;
    }

    async function finish() {
      run.finishedAt = iso(now());
      if (run.status === 'completed') {
        run.notifications.push({kind:'completed', message:`Đã xong · ${run.newOrderCount} đơn mới · Sheet ${run.sheetWritten} dòng · Drive ${run.labelsUploaded} nhãn mới.`});
      }
      await save();
      return { ok: run.status === 'completed' || run.status === 'partial', run: structuredClone(run) };
    }
  }

  return { run, isRunning: () => Boolean(inFlight) };
}
