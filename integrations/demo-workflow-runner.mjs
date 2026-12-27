const TERMINAL = new Set(['completed', 'stopped', 'error']);
const STAFF_ACTION_CODES = new Set(['SHOP_MISMATCH', 'SHOP_VERIFICATION_REQUIRED', 'SELLER_CENTER_STAFF_ACTION_REQUIRED', 'SELLER_CENTER_NOTICE_WAITING_STAFF', 'SELLER_CENTER_PAGE_REQUIRED', 'SELLER_CENTER_TAB_AMBIGUOUS', 'SELLER_CENTER_DOMAIN_NOT_CONFIGURED', 'SELLER_CENTER_LAYOUT_CHANGED', 'SELLER_CENTER_PAGINATION_UNCERTAIN', 'SELLER_CENTER_PAGINATION_UNVERIFIED', 'SELLER_CENTER_PAGE_LIMIT', 'PROFILE_CLOSE_FAILED']);

const safeError = error => String(error?.message || error || 'Lỗi không xác định.').replace(/[\r\n\t]/g, ' ').slice(0, 240);
const timestamp = () => new Date().toISOString();
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

export function createDemoWorkflowRunner({ browser, getRuns, persist = async () => {}, stepDelayMs = 180 }) {
  const controls = new Map();
  let pumpPromise = null;
  let activeRunId = '';
  let nextQueueSequence = 0;
  const runs = () => getRuns() || [];
  const byId = id => runs().find(run => run.id === String(id));

  async function save() { await persist(); }
  function updateProgress(run) {
    const total = Math.max(1, run.totalSteps || 1);
    const finished = run.steps.filter(step => step.status === 'completed' || step.status === 'error' || step.status === 'skipped').length;
    run.progress = Math.min(100, Math.round((finished / total) * 100));
  }
  function resolveWaitingError(run) {
    const error = run.errors.findLast(item => item.shopId === run.waitingForStaff?.shopId && item.code === run.waitingForStaff?.code && !item.resolvedAt);
    if (error) error.resolvedAt = timestamp();
  }
  async function checkpoint(control, run) {
    if (control.stopRun) return false;
    while (control.paused && !control.stopRun && !control.stopShop) {
      run.status = 'paused'; run.message = 'Đang tạm dừng an toàn; profile hiện tại vẫn được giữ trong lúc chờ.';
      await save();
      await new Promise(resolve => control.waiters.push(resolve));
    }
    return !control.stopRun && !control.stopShop;
  }
  function wake(control) { for (const resolve of control.waiters.splice(0)) resolve(); }

  async function runJob(run, control, { shopIds, steps, execute, verify = true, browser: runBrowser = browser, profileByShop = {}, shopNames = {} }) {
    for (let shopIndex = 0; shopIndex < shopIds.length; shopIndex++) {
      const shopId = shopIds[shopIndex];
      if (run.results.some(result => result.shopId === shopId) || (run.stoppedShopIds || []).includes(shopId)) continue;
      control.currentShopId = shopId;
      if (control.stopRun) break;
      const profileId = String(profileByShop[shopId] || `demo-profile:${shopId}`);
      let session = null;
      try {
        run.status = 'running'; run.currentShopId = shopId; run.currentProfileId = profileId; run.message = `Đang xử lý shop ${shopId}.`;
        await save();
        const mayContinue = await checkpoint(control, run);
        if (!mayContinue) { if (control.stopRun) break; if (control.stopShop) { run.stoppedShopIds ||= []; run.stoppedShopIds.push(shopId); control.stopShop = false; } continue; }
        session = await runBrowser.connectProfile({ profileId, shopId });
        run.profileOpenedByRun = session.openedByRun;
        if (verify) {
          run.currentStep = 'Xác minh shop đăng nhập';
          await runBrowser.verifyShop({ profileId, expectedShopId: shopId, expectedShopName: shopNames[shopId] || '' });
          run.shopVerification = 'confirmed';
          await save();
        }
        let result;
        for (let stepIndex = 0; stepIndex < steps.length; stepIndex++) {
          const step = { index: run.steps.length + 1, shopId, label: steps[stepIndex], status: 'running', startedAt: timestamp(), error: '' };
          run.steps.push(step); run.currentStep = step.label; run.shopIndex = shopIndex + 1;
          updateProgress(run); await save();
          if (stepDelayMs) await delay(stepDelayMs);
          const proceed = await checkpoint(control, run);
          if (!proceed) {
            step.status = 'skipped'; step.finishedAt = timestamp(); step.note = control.stopRun ? 'Đã hủy tại điểm an toàn.' : 'Đã dừng shop tại điểm an toàn.';
            updateProgress(run); await save();
            if (control.stopRun) break;
            if (control.stopShop) {
              run.stoppedShopIds ||= []; run.stoppedShopIds.push(shopId); control.stopShop = false;
              for (const skippedLabel of steps.slice(stepIndex + 1)) run.steps.push({ index: run.steps.length + 1, shopId, label: skippedLabel, status: 'skipped', startedAt: '', finishedAt: timestamp(), note: 'Dừng profile theo yêu cầu nhân viên.' });
              updateProgress(run); await save(); break;
            }
            continue;
          }
          if (stepIndex === steps.length - 1) result = await execute({ shopId, profileId, session, run });
          step.status = 'completed'; step.finishedAt = timestamp();
          updateProgress(run); await save();
        }
        if (result !== undefined) run.results.push({ shopId, result });
      } catch (error) {
        const waitForStaff = STAFF_ACTION_CODES.has(String(error?.code || ''));
        run.status = waitForStaff ? 'waiting_staff' : 'running';
        run.error = safeError(error);
        run.shopVerification = error?.code === 'SHOP_MISMATCH' ? 'mismatch' : run.shopVerification;
        run.errors.push({ shopId, code: error?.code || 'DEMO_WORKFLOW_ERROR', message: run.error, at: timestamp() });
        if (waitForStaff) {
          run.waitingForStaff = { shopId, profileId, code: error.code, reason: run.error };
          control.waitingStaff = true;
          run.message = 'Đang chờ nhân viên xử lý trang hoặc xác minh shop trong profile; job chưa được coi là hoàn tất.';
        }
        const active = run.steps.findLast(step => step.shopId === shopId && step.status === 'running');
        if (active) { active.status = waitForStaff ? 'waiting_staff' : 'error'; active.error = run.error; active.finishedAt = timestamp(); }
        updateProgress(run); await save();
      } finally {
        if (session && !control.waitingStaff) {
          run.status = 'closing'; run.message = session.openedByRun ? 'Đang đóng profile do lượt chạy mở.' : 'Giữ nguyên profile đã mở trước lượt chạy.';
          await save();
          try { await runBrowser.closeProfile({ profileId, openedByRun: session.openedByRun }); run.profileOpenedByRun = false; }
          catch (error) {
            run.errors.push({ shopId, code: 'PROFILE_CLOSE_FAILED', message: safeError(error), at: timestamp() });
            run.error = `Không đóng được profile do job mở: ${safeError(error)}`;
            run.status = 'waiting_staff';
            run.waitingForStaff = { shopId, profileId, code: 'PROFILE_CLOSE_FAILED', reason: run.error };
            control.waitingStaff = true;
            run.message = 'Chưa xác nhận profile đã đóng; cần nhân viên thử đóng hoặc kiểm tra AdsPower.';
          }
        }
      }
      if (control.waitingStaff && control.resumeRequested) {
        resolveWaitingError(run);
        control.waitingStaff = false; control.resumeRequested = false; run.waitingForStaff = null; run.error = '';
        run.status = 'running'; run.message = 'Nhân viên đã yêu cầu tiếp tục; kiểm tra lại cùng profile từ bước xác minh.';
        shopIndex--;
        await save();
        continue;
      }
      if (control.waitingStaff) break;
      if (control.stopRun) break;
    }
    if (control.waitingStaff) { await save(); return; }
    if (control.stopRun) {
      run.cancelledShopIds = shopIds.slice(run.shopIndex || 0);
      run.status = 'stopped'; run.message = 'Đã dừng lượt sau khi hoàn tất thao tác an toàn.';
    } else if (run.errors.some(error => !error.resolvedAt)) {
      run.status = 'error'; run.message = 'Có profile gặp lỗi; các shop còn lại vẫn được xử lý tuần tự.';
    } else {
      run.status = 'completed'; run.message = run.stoppedShopIds?.length ? `Đã dừng profile ${run.stoppedShopIds.join(', ')} an toàn; các shop còn lại đã được xử lý.` : 'Hoàn tất lượt simulator.'; run.progress = 100;
    }
    run.finishedAt = timestamp(); run.currentStep = ''; run.currentProfileId = ''; run.currentShopId = '';
    await save();
  }

  async function launchNext() {
    if (pumpPromise) return pumpPromise;
    pumpPromise = (async () => {
      while (true) {
        const next = runs().filter(run => run.status === 'queued').sort((a, b) => Number(a.queueSequence || 0) - Number(b.queueSequence || 0))[0];
        if (!next) return;
        const control = controls.get(next.id);
        if (!control) { next.status = 'error'; next.error = 'Workflow không còn bộ điều khiển sau khi khởi động lại.'; next.finishedAt = timestamp(); await save(); continue; }
        activeRunId = next.id;
        next.status = 'running'; next.startedAt = timestamp(); next.message = 'Đang chạy tuần tự trong hàng đợi simulator.';
        await save();
        try { await runJob(next, control, control.job); }
        catch (error) { next.status = 'error'; next.error = safeError(error); next.message = 'Lỗi khi lưu kết quả workflow.'; next.finishedAt = timestamp(); await save(); }
        finally { if (next.status !== 'waiting_staff') controls.delete(next.id); activeRunId = ''; }
        await save();
        if (next.status === 'waiting_staff') return;
      }
    })().finally(() => { pumpPromise = null; });
    return pumpPromise;
  }

  async function start({ type, shopIds, steps, execute, browser: runBrowser = browser, profileByShop = {}, shopNames = {}, mode = 'local-simulator' }) {
    const shops = [...new Set((shopIds || []).map(value => String(value || '').trim()).filter(Boolean))];
    if (!shops.length) throw new Error('Chọn ít nhất một shop trước khi chạy simulator.');
    if (!Array.isArray(steps) || !steps.length || typeof execute !== 'function') throw new Error('Thiếu các bước workflow simulator.');
    const run = { id: `demo-run-${Math.random().toString(36).slice(2, 10)}`, mode: String(mode || 'local-simulator'), type: String(type || 'task'), status: 'queued', queueSequence: ++nextQueueSequence, shopIds: shops, profileIds: shops.map(shopId => String(profileByShop[shopId] || `demo-profile:${shopId}`)), shopIndex: 0, totalSteps: shops.length * steps.length, progress: 0, steps: [], results: [], errors: [], error: '', currentStep: '', currentShopId: '', currentProfileId: '', shopVerification: 'pending', profileOpenedByRun: false, createdAt: timestamp(), startedAt: '', finishedAt: '', message: 'Đang xếp lượt vào hàng đợi tuần tự.' };
    const control = { paused: false, stopRun: false, stopShop: false, waitingStaff: false, currentShopId: '', waiters: [], job: { shopIds: shops, steps, execute, browser: runBrowser, profileByShop: { ...profileByShop }, shopNames: { ...shopNames } } };
    controls.set(run.id, control); runs().unshift(run); await save();
    void launchNext();
    return run;
  }
  async function controlRun(runId, action) {
    const run = byId(runId), control = controls.get(String(runId));
    if (!run) throw new Error('Không tìm thấy lượt simulator.');
    if (!control && !TERMINAL.has(run.status)) throw new Error('Lượt cần khởi chạy lại sau khi app khởi động lại.');
    if (action === 'pause') {
      if (TERMINAL.has(run.status)) throw new Error('Lượt đã kết thúc.');
      control.paused = true;
      if (activeRunId === run.id) { run.status = 'running'; run.message = 'Đang chờ thao tác hiện tại tới điểm an toàn để tạm dừng.'; }
      else { run.status = 'paused'; run.message = 'Đã tạm dừng khi còn trong hàng đợi.'; }
    }
    else if (action === 'resume') {
      if (!control) throw new Error('Không còn workflow đang chờ để tiếp tục.');
      control.paused = false;
      if (run.status === 'waiting_staff' && activeRunId === run.id) {
        control.resumeRequested = true; run.message = 'Đang tiếp tục an toàn sau xác nhận của nhân viên.';
      } else {
        resolveWaitingError(run); control.waitingStaff = false; control.resumeRequested = false; run.waitingForStaff = null; run.error = ''; run.status = activeRunId === run.id ? 'running' : 'queued'; run.message = 'Đã tiếp tục lượt sau xác nhận của nhân viên.';
      }
      wake(control);
    }
    else if (action === 'stop') {
      if (!control) throw new Error('Không còn workflow đang chờ để dừng.');
      if (run.status === 'waiting_staff' && run.waitingForStaff?.profileId) {
        run.status = 'closing'; run.message = 'Đang đóng an toàn phiên profile đang chờ nhân viên.'; await save();
        try { await control.job.browser.closeProfile({ profileId: run.waitingForStaff.profileId, openedByRun: run.profileOpenedByRun }); }
        catch (error) { run.status = 'waiting_staff'; run.error = `Không đóng được profile đang chờ: ${safeError(error)}`; run.waitingForStaff = { ...run.waitingForStaff, code: 'PROFILE_CLOSE_FAILED', reason: run.error }; await save(); return run; }
        run.profileOpenedByRun = false; run.waitingForStaff = null; run.currentProfileId = ''; run.currentShopId = '';
        run.status = 'stopped'; run.message = 'Đã dừng sau khi đóng an toàn phiên profile.'; run.finishedAt = timestamp(); controls.delete(run.id); await save(); void launchNext(); return run;
      }
      control.stopRun = true; control.paused = false; wake(control);
      if (activeRunId === run.id) { run.status = 'stopping'; run.message = 'Đang dừng lượt; chờ bước an toàn và đóng profile nếu lượt đã mở.'; }
      else { run.cancelledShopIds = control.job.shopIds.slice(); run.status = 'stopped'; run.message = 'Đã hủy lượt còn trong hàng đợi; profile chưa được mở.'; run.finishedAt = timestamp(); controls.delete(run.id); }
    }
    else if (action === 'stop-profile') {
      if (!control) throw new Error('Không còn profile đang chạy để dừng.');
      if (run.status === 'waiting_staff' && run.waitingForStaff?.profileId) {
        const pending = run.waitingForStaff;
        run.status = 'closing'; run.message = 'Đang dừng profile đang chờ nhân viên.'; await save();
        try { await control.job.browser.closeProfile({ profileId: pending.profileId, openedByRun: run.profileOpenedByRun }); }
        catch (error) { run.status = 'waiting_staff'; run.error = `Không đóng được profile đang chờ: ${safeError(error)}`; run.waitingForStaff = { ...pending, code: 'PROFILE_CLOSE_FAILED', reason: run.error }; await save(); return run; }
        run.profileOpenedByRun = false; run.waitingForStaff = null; run.stoppedShopIds ||= []; if (!run.stoppedShopIds.includes(pending.shopId)) run.stoppedShopIds.push(pending.shopId);
        control.waitingStaff = false; run.status = 'queued'; run.message = `Đã dừng profile ${pending.profileId}; tiếp tục shop còn lại theo hàng đợi.`;
        await save(); void launchNext(); return run;
      }
      control.stopShop = true; control.paused = false; control.currentShopId ||= control.job.shopIds[0] || ''; wake(control);
      run.message = `Đang dừng profile ${control.currentShopId} tại bước an toàn.`;
      if (activeRunId !== run.id) run.status = 'queued';
    }
    else throw new Error('Lệnh workflow không hợp lệ.');
    await save();
    if (action === 'resume' || (action === 'stop-profile' && activeRunId !== run.id)) void launchNext();
    return run;
  }
  function get(runId) { return byId(runId) || null; }
  return { start, control: controlRun, get };
}
