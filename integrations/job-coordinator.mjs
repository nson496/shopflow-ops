const JOB_TYPES = new Set(['order_check', 'inbox', 'product_research', 'listing_prep', 'export']);
const ACTIVE = new Set(['queued', 'opening', 'waiting_staff', 'syncing', 'paused', 'closing', 'close_error']);
const BLOCKING = new Set(['opening', 'waiting_staff', 'syncing', 'paused', 'closing', 'close_error']);

function cleanText(value, limit = 500) {
  return String(value || '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, limit);
}

export function createJobCoordinator({ getState, persist, profileAdapter }) {
  let pumpPromise = null;
  const closeTasks = new Map();
  const orderSyncTasks = new Map();
  function state() { return getState(); }
  function activeForProfile(profileId) {
    return (state().adsPower.jobs || []).find(job => job.profileId === profileId && ACTIVE.has(job.status));
  }
  function mappedProfile(profileId) {
    return (state().adsPower.profiles || []).find(profile => profile.id === profileId);
  }
  function summarize(job) {
    const records = Array.isArray(job.records) ? job.records : [];
    return {
      processed: records.length,
      success: records.filter(item => item.outcome === 'success').length,
      errors: records.filter(item => item.outcome === 'error').length,
      skipped: records.filter(item => item.outcome === 'skipped').length
    };
  }
  function meetsTarget(job) {
    const summary = summarize(job);
    return summary.success >= job.targetSuccesses && summary.processed >= job.targetRows;
  }
  async function profileAlreadyClosed(job) {
    if (typeof profileAdapter.inspectExistingBrowserSession !== 'function') return false;
    try {
      const session = await profileAdapter.inspectExistingBrowserSession(job.profileId);
      return session?.apiReachable === true && session.profileOpen === false;
    } catch { return false; }
  }
  async function closeAndFinish(job, terminal) {
    if (closeTasks.has(job.id)) return closeTasks.get(job.id);
    const task = (async () => {
      job.status = 'closing';
      job.terminalStatus = terminal;
      job.finishedAt = new Date().toISOString();
      await persist();
      if (job.profileOpenedByJob) {
        try {
          if (!await profileAlreadyClosed(job)) await profileAdapter.closeProfile(job.profileId);
          job.profileOpenedByJob = false;
          job.profileClosedAt = new Date().toISOString();
          job.closeError = '';
        } catch (error) {
          if (await profileAlreadyClosed(job)) {
            job.profileOpenedByJob = false;
            job.profileClosedAt = new Date().toISOString();
            job.closeError = '';
          } else {
          job.status = 'close_error';
          job.closeError = cleanText(error.message, 240);
          job.error = 'Chưa đóng được profile do lượt chạy mở; hàng đợi tạm dừng để nhân viên kiểm tra.';
          await persist();
          return false;
          }
        }
      }
      const finalStatus = job.runStopRequested && terminal === 'completed' ? 'stopped' : terminal;
      job.status = finalStatus;
      if (job.error === 'Chưa đóng được profile do lượt chạy mở; hàng đợi tạm dừng để nhân viên kiểm tra.') job.error = '';
      delete job.terminalStatus;
      await persist();
      return true;
    })();
    closeTasks.set(job.id, task);
    try { return await task; }
    finally { closeTasks.delete(job.id); }
  }
  async function launchNext() {
    if (pumpPromise) return pumpPromise;
    pumpPromise = (async () => {
      while (true) {
        const data = state().adsPower;
        if ((data.jobs || []).some(job => BLOCKING.has(job.status))) return;
        const next = (data.jobs || []).find(job => job.status === 'queued' && !job.runStopRequested);
        if (!next) return;
        next.status = 'opening';
        next.startedAt = next.startedAt || new Date().toISOString();
        await persist();
        if (data.mode === 'adspower_api') {
          try {
            const result = await profileAdapter.openProfile(next.profileId);
            next.profileOpenedByJob = result.opened === true;
            next.preExistingProfile = result.alreadyActive === true;
          } catch (error) {
            next.status = 'error';
            next.error = cleanText(error.message, 240);
            next.finishedAt = new Date().toISOString();
            await persist();
            if (!next.continueOnProfileError) {
              for (const job of data.jobs.filter(item => item.runId === next.runId && item.status === 'queued')) {
                job.status = 'blocked';
                job.error = 'Profile trước đó lỗi; tùy chọn không tiếp tục profile kế tiếp.';
              }
              await persist();
            }
            continue;
          }
        }
        if (next.stopRequested || next.runStopRequested) {
          next.error = 'Đã dừng profile theo yêu cầu nhân viên.';
          const closed = await closeAndFinish(next, 'stopped');
          if (!closed) return;
          continue;
        }
        next.status = 'waiting_staff';
        next.error = '';
        await persist();
        return;
      }
    })();
    try { return await pumpPromise; }
    finally { pumpPromise = null; }
  }
  async function finish(job, terminal = 'completed') {
    const closed = await closeAndFinish(job, terminal);
    if (!closed) return;
    if (terminal === 'needs_attention' && !job.continueOnProfileError) {
      for (const next of (state().adsPower.jobs || []).filter(item => item.runId === job.runId && item.status === 'queued')) {
        next.status = 'blocked';
        next.error = 'Profile trước đó gặp lỗi; tùy chọn không tiếp tục profile kế tiếp.';
      }
      await persist();
    }
    await launchNext();
  }
  async function reconcileClosedProfiles() {
    for (const job of (state().adsPower.jobs || []).filter(item => item.status === 'close_error')) {
      if (closeTasks.has(job.id) || !await profileAlreadyClosed(job)) continue;
      const terminal = job.runStopRequested && job.terminalStatus === 'completed' ? 'stopped' : job.terminalStatus || 'stopped';
      await closeAndFinish(job, terminal);
      await launchNext();
    }
  }
  async function start(input) {
    const data = state().adsPower;
    const profileIds = [...new Set((Array.isArray(input.profileIds) ? input.profileIds : []).map(value => String(value).trim()).filter(Boolean))];
    if (!profileIds.length) throw new Error('Chọn ít nhất một profile đã liên kết Shop và Marketplace/Region.');
    const type = String(input.type || '');
    if (!JOB_TYPES.has(type)) throw new Error('Loại công việc không hợp lệ.');
    if (data.platformLiveEnabled === true) throw new Error('Platform UI adapter vẫn bị khóa; live actions không được phép chạy.');
    for (const profileId of profileIds) {
      const profile = mappedProfile(profileId);
      if (!profile?.shopId || !profile?.platform || !profile?.region) throw new Error('Liên kết rõ profile → Shop → Marketplace/Region trước khi Start.');
      if (profile.manualStatus === 'needs_login') throw new Error('Profile cần nhân viên đăng nhập thủ công trước khi chạy job.');
      if (activeForProfile(profileId)) throw new Error(`Profile ${profile.name || profileId} đang có job chưa kết thúc.`);
    }
    const targetSuccesses = Math.max(0, Math.min(100_000, Number(input.targetSuccesses) || 0));
    const targetRows = Math.max(0, Math.min(100_000, Number(input.targetRows) || 0));
    if (!targetSuccesses && !targetRows) throw new Error('Đặt ít nhất một mục tiêu thao tác thành công hoặc số dòng cần xử lý.');
    const runId = `run-${Math.random().toString(36).slice(2, 10)}`;
    const jobs = profileIds.map(profileId => {
      const profile = mappedProfile(profileId);
      return {
        id: `job-${Math.random().toString(36).slice(2, 10)}`,
        runId, profileId, profileName: profile.name, shopId: profile.shopId,
        platform: profile.platform, region: profile.region, type,
        status: 'queued', createdAt: new Date().toISOString(), startedAt: '', finishedAt: '',
        targetSuccesses, targetRows,
        skipProcessed: input.skipProcessed === true,
        continueOnItemError: input.continueOnItemError === true,
        continueOnProfileError: input.continueOnProfileError === true,
        records: [], profileOpenedByJob: false, preExistingProfile: false,
        shopVerification: 'pending', error: '', closeError: ''
      };
    });
    data.jobs.unshift(...jobs);
    await persist();
    await launchNext();
    return { runId, jobs };
  }
  async function record(jobId, input) {
    const job = (state().adsPower.jobs || []).find(item => item.id === jobId);
    if (!job) throw new Error('Không tìm thấy job.');
    if (job.status !== 'waiting_staff') throw new Error('Job chưa ở trạng thái chờ nhân viên hoặc đã tạm dừng.');
    if (job.shopVerification !== 'confirmed' && input.shopVerified !== true) {
      throw new Error('Xác nhận đúng shop đang mở trên Seller Center trước khi ghi kết quả.');
    }
    if (input.verified !== true) throw new Error('Xác nhận đã kiểm tra kết quả trên giao diện trình duyệt trước khi ghi tiến độ.');
    if (job.shopVerification !== 'confirmed') {
      job.shopVerification = 'confirmed';
      job.shopVerifiedAt = new Date().toISOString();
    }
    const outcome = input.outcome === 'error' ? 'error' : 'success';
    if (job.skipProcessed && input.alreadyProcessed === true) {
      job.records.push({ id: `item-${Date.now()}`, outcome: 'skipped', note: 'Nhân viên xác nhận mục đã xử lý.', at: new Date().toISOString() });
    } else {
      job.records.push({ id: `item-${Date.now()}`, outcome, note: 'Nhân viên đã xác minh kết quả trên giao diện.', at: new Date().toISOString() });
    }
    job.lastAction = 'manual_staff_confirmation';
    job.progress = summarize(job);
    if (outcome === 'error' && !job.continueOnItemError) {
      job.error = 'Nhân viên ghi nhận lỗi; job dừng theo tùy chọn.';
      await persist();
      await finish(job, 'needs_attention');
      return job;
    }
    await persist();
    if (meetsTarget(job)) await finish(job, 'completed');
    return job;
  }
  async function reportShopMismatch(jobId) {
    const job = (state().adsPower.jobs || []).find(item => item.id === jobId);
    if (!job || job.status !== 'waiting_staff') throw new Error('Chỉ có thể báo lệch shop khi job đang chờ nhân viên.');
    job.shopVerification = 'mismatch';
    job.shopVerifiedAt = new Date().toISOString();
    job.error = 'Shop đang mở trên Seller Center không khớp mapping của profile; job đã dừng để kiểm tra.';
    await persist();
    await finish(job, 'needs_attention');
    return job;
  }
  async function pause(jobId) {
    const job = (state().adsPower.jobs || []).find(item => item.id === jobId);
    if (!job) throw new Error('Không tìm thấy job.');
    if (job.status === 'syncing') throw new Error('Job đang đọc/ghi; hãy chờ kết quả trước khi tạm dừng.');
    if (job.status === 'waiting_staff') { job.status = 'paused'; job.pausedAt = new Date().toISOString(); await persist(); return job; }
    if (job.status === 'paused') { job.status = 'waiting_staff'; job.pausedAt = ''; await persist(); return job; }
    throw new Error('Job không thể tạm dừng ở trạng thái hiện tại.');
  }
  function cancelOrderSync(job) {
    const task = orderSyncTasks.get(job.id);
    const sheetWriteStarted = task?.sheetWriteStarted ?? true;
    const message = sheetWriteStarted
      ? 'Đã dừng job và mở lại Profile cho job mới. Nếu yêu cầu ghi đã gửi, kiểm tra kết quả trong Sheet.'
      : 'Đã dừng job trước khi gửi yêu cầu ghi Sheet. Có thể chọn lại Profile.';
    job.status = 'stopped';
    job.runStopRequested = true;
    job.finishedAt = new Date().toISOString();
    job.error = message;
    job.orderSyncAttempt = { ...job.orderSyncAttempt, status: 'stopped', finishedAt: job.finishedAt, message };
    // Keep the browser open for the next job, including browsers opened by this job.
    job.profileOpenedByJob = false;
    task?.controller.abort(new Error(message));
  }
  async function stop(jobId, { immediate = false } = {}) {
    const job = (state().adsPower.jobs || []).find(item => item.id === jobId);
    if (!job) throw new Error('Không tìm thấy job.');
    if (!ACTIVE.has(job.status)) return job;
    if (job.status === 'syncing') {
      if (immediate) {
        cancelOrderSync(job);
        await persist();
        void launchNext().catch(() => {});
        return job;
      }
      job.runStopRequested = true;
      job.error = 'Đã yêu cầu dừng; job sẽ dừng sau khi lượt đọc hiện tại kết thúc.';
      await persist();
      return job;
    }
    if (job.status === 'opening') {
      job.stopRequested = true;
      job.error = 'Đang chờ yêu cầu mở profile kết thúc an toàn trước khi dừng.';
      await persist();
      await launchNext();
      return job;
    }
    if (job.status === 'close_error') {
      const terminal = job.runStopRequested && job.terminalStatus === 'completed' ? 'stopped' : job.terminalStatus || 'stopped';
      const closed = await closeAndFinish(job, terminal);
      if (closed) await launchNext();
      return job;
    }
    job.error = 'Đã dừng profile này theo yêu cầu nhân viên.';
    const closed = await closeAndFinish(job, 'stopped');
    if (closed) await launchNext();
    return job;
  }
  async function stopRun(runId) {
    const data = state().adsPower;
    const runJobs = (data.jobs || []).filter(job => job.runId === String(runId));
    if (!runJobs.length) throw new Error('Không tìm thấy lượt chạy.');
    const toClose = [];
    for (const job of runJobs) {
      if (!ACTIVE.has(job.status)) continue;
      job.runStopRequested = true;
      if (job.status === 'queued') {
        job.status = 'stopped';
        job.finishedAt = new Date().toISOString();
        job.error = 'Đã hủy job đang chờ cùng lượt chạy.';
      } else if (job.status === 'opening') {
        job.stopRequested = true;
        job.error = 'Đang chờ yêu cầu mở profile kết thúc an toàn trước khi dừng lượt.';
      } else if (job.status === 'syncing') {
        cancelOrderSync(job);
      } else if (job.status !== 'closing' && job.status !== 'close_error') {
        toClose.push(job);
      }
    }
    await persist();
    for (const job of toClose) {
      job.error = 'Đã dừng cùng lượt chạy theo yêu cầu nhân viên.';
      if (!await closeAndFinish(job, 'stopped')) break;
    }
    await Promise.all(runJobs.map(job => closeTasks.get(job.id)).filter(Boolean));
    // Wait for an in-flight open/close operation. The queue pump then serves the
    // next unrelated run, while canceled jobs from this run remain stopped.
    await launchNext();
    const pending = runJobs.filter(job => ACTIVE.has(job.status));
    return { runId: String(runId), jobs: runJobs, complete: pending.length === 0, pending: pending.map(job => ({ id: job.id, status: job.status })) };
  }
  async function retry(jobId) {
    const job = (state().adsPower.jobs || []).find(item => item.id === jobId);
    if (!job || !['error', 'needs_attention'].includes(job.status) || job.runStopRequested) throw new Error('Job không ở trạng thái có thể thử lại.');
    if (activeForProfile(job.profileId)) throw new Error('Profile đã có job khác đang hoạt động.');
    for (const next of (state().adsPower.jobs || []).filter(item => item.runId === job.runId && item.status === 'blocked')) {
      next.status = 'queued'; next.error = '';
    }
    job.status = 'queued'; job.error = ''; job.finishedAt = '';
    job.shopVerification = 'pending';
    await persist();
    await launchNext();
    return job;
  }
  async function runOrderSync(jobId, { profileId, shopId, run } = {}) {
    const key = String(jobId || '');
    if (!key) throw new Error('Thiếu job cần đồng bộ đơn.');
    if (orderSyncTasks.has(key)) throw new Error('Job này đang đọc Seller Center hoặc ghi Sheet.');
    if (typeof run !== 'function') throw new Error('Thiếu luồng đồng bộ đơn.');
    const job = (state().adsPower.jobs || []).find(item => item.id === key);
    if (!job) throw new Error('Không tìm thấy job.');
    if (job.status !== 'waiting_staff') throw new Error('Job chưa chờ xử lý hoặc đã kết thúc.');
    if (job.type !== 'order_check' || job.profileId !== String(profileId || '') || job.shopId !== String(shopId || '')) {
      throw new Error('Job không khớp với Profile/Shop của luồng đồng bộ đơn.');
    }

    const sync = { controller: new AbortController(), sheetWriteStarted: false };
    const { signal } = sync.controller;
    const stopped = () => ({
      completed: false, message: job.error,
      result: { ok: true, status: 'stopped' }, job
    });
    orderSyncTasks.set(key, sync);
    try {
      job.error = '';
      job.status = 'syncing';
      job.orderSyncAttempt = { status: 'running', startedAt: new Date().toISOString() };
      try { await persist(); }
      catch (error) { job.status = 'waiting_staff'; job.orderSyncAttempt = { status: 'error', finishedAt: new Date().toISOString(), message: 'Không lưu được trạng thái trước khi bắt đầu.' }; throw error; }
      let result;
      try {
        if (signal.aborted) return stopped();
        result = await run({ signal, onSheetWriteStart: () => { sync.sheetWriteStarted = true; } });
      } catch (error) {
        if (signal.aborted) return stopped();
        const message = cleanText(error?.message || 'Đồng bộ đơn thất bại.', 300);
        job.error = job.runStopRequested ? 'Đã yêu cầu dừng; job sẽ dừng sau khi lượt đọc hiện tại kết thúc.' : message;
        job.orderSyncAttempt = { status: 'error', finishedAt: new Date().toISOString(), message };
        if (!job.runStopRequested) job.status = 'waiting_staff';
        await persist();
        if (signal.aborted) return stopped();
        if (job.runStopRequested) await finish(job, 'stopped');
        throw error;
      }
      if (signal.aborted) return stopped();

      const syncSucceeded = result?.ok === true
        && result.status === 'completed'
        && (result.preview?.paginationComplete === true || Boolean(result.preview?.scanWarning))
        && result.sheetSync?.status === 'written';
      if (!syncSucceeded) {
        const orderPrefix = result?.error?.orderId ? `Đơn ${result.error.orderId}: ` : '';
        const message = cleanText(
          orderPrefix + (result?.sheetSync?.message || result?.error?.message || 'Chưa xác nhận đủ kết quả đọc Seller Center và ghi Google Sheet.'),
          300
        );
        job.error = job.runStopRequested ? 'Đã yêu cầu dừng; không có xác nhận ghi Sheet hoàn tất.' : message;
        job.orderSyncAttempt = {
          status: 'not_completed', finishedAt: new Date().toISOString(), message,
          readOrders: Number(result?.preview?.orderCount ?? result?.readProgress?.orderCount) || 0,
          scannedOrders: Number(result?.preview?.scannedOrderCount ?? result?.readProgress?.scannedOrderCount) || 0,
          readLines: Number(result?.preview?.lineItemCount) || 0,
          sheetStatus: cleanText(result?.sheetSync?.status || result?.status || 'unknown', 40)
        };
        if (!job.runStopRequested) job.status = 'waiting_staff';
        await persist();
        if (signal.aborted) return stopped();
        if (job.runStopRequested) await finish(job, 'stopped');
        return { completed: false, message, result, job };
      }

      const orderCount = Number(result.preview.orderCount) || 0;
      const lineItemCount = Number(result.preview.lineItemCount) || 0;
      const sheetWritten = Number(result.sheetSync.written) || 0;
      const sheetDuplicates = Number(result.sheetSync.duplicates) || 0;
      const finishedAt = new Date().toISOString();
      job.records = Array.isArray(job.records) ? job.records : [];
      job.records.push({
        id: `item-${Date.now()}`, outcome: 'success',
        note: `Đã đọc ${orderCount} đơn; Sheet ghi ${sheetWritten} dòng, trùng ${sheetDuplicates}.`,
        at: finishedAt
      });
      job.progress = summarize(job);
      job.lastAction = 'seller_center_orders_sheet_sync';
      job.orderSync = {
        status: 'completed', orderCount, lineItemCount,
        pagesRead: Number(result.preview.pagesRead) || 0,
        scanWarning: cleanText(result.preview.scanWarning, 300),
        sheetWritten, sheetDuplicates, finishedAt
      };
      job.orderSyncAttempt = { status: 'completed', finishedAt };
      job.error = '';
      await persist();
      if (signal.aborted) return stopped();
      await finish(job, 'completed');
      const completed = job.status === 'completed' || job.status === 'stopped';
      const message = completed ? '' : job.closeError || job.error || 'Sheet đã ghi nhưng job chưa dừng được.';
      return { completed, message, result, job };
    } finally { orderSyncTasks.delete(key); }
  }
  return { start, record, reportShopMismatch, pause, stop, stopRun, retry, runOrderSync, reconcileClosedProfiles, summarize };
}

export const SUPPORTED_JOB_TYPES = [
  { id: 'order_check', label: 'Kiểm tra đơn' },
  { id: 'inbox', label: 'Inbox' },
  { id: 'product_research', label: 'Nghiên cứu sản phẩm' },
  { id: 'listing_prep', label: 'Chuẩn bị listing' },
  { id: 'export', label: 'Xuất file' }
];
