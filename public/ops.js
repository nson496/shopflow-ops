(() => {
  const labels = {
    order_check: 'Kiểm tra đơn', inbox: 'Inbox', product_research: 'Nghiên cứu sản phẩm',
    listing_prep: 'Chuẩn bị listing', export: 'Xuất file'
  };
  const taskDescriptions = {
    order_check: 'Tạo job chờ nhân viên tự kiểm tra Orders. Không tự đọc Seller Center; RPA đọc/ghi Sheet là luồng riêng khi gate sẵn sàng.',
    inbox: 'Tạo job để nhân viên tự xem hoặc trả lời Inbox. Job này không tự gửi tin nhắn.',
    product_research: 'Tạo job nghiên cứu cho nhân viên. ShopFlow không tự tìm hoặc thu thập dữ liệu.',
    listing_prep: 'Tạo job chuẩn bị listing cho nhân viên. Job này không tự đăng sản phẩm.',
    export: 'Tạo job ghi nhận việc xuất file. Nút “Xuất kết quả job” tải CSV kết quả job ShopFlow.'
  };
  const jobStatus = {
    queued: 'Trong hàng đợi', opening: 'Đang mở profile', waiting_staff: 'Chờ nhân viên',
    syncing: 'Đang đọc đơn và ghi Sheet',
    paused: 'Tạm dừng', closing: 'Đang đóng profile', close_error: 'Cần kiểm tra profile',
    completed: 'Hoàn tất', stopped: 'Đã dừng', error: 'Lỗi',
    needs_attention: 'Cần xử lý', blocked: 'Bị chặn'
  };
  const profileStatus = {
    ready: 'Sẵn sàng', running: 'Đang chạy', unavailable: 'Không khả dụng',
    needs_login: 'Cần đăng nhập thủ công', connection_error: 'Lỗi kết nối'
  };
  const fieldLabels = {
    orderId: 'ID Order', lineItemId: 'Line-item ID', tracking: 'Tracking', product: 'Tên sản phẩm',
    sku: 'SKU nguồn', variant: 'Size / biến thể', quantity: 'Số lượng', unitPrice: 'Đơn giá',
    placedAt: 'Ngày đặt', productUrl: 'Link sản phẩm', note: 'Ghi chú', recipientName: 'Tên người nhận',
    recipientPhone: 'SĐT người nhận', recipientAddress: 'Địa chỉ nhận', recipientAddress2: 'Địa chỉ phụ',
    city: 'Thành phố', state: 'Bang / mã vùng', postalCode: 'Mã bưu điện', country: 'Mã quốc gia', email: 'Email người nhận'
  };
  const detailFields = ['recipientName','recipientPhone','recipientAddress','recipientAddress2','city','state','postalCode','country','email'];
  let profilesSnapshot = null;
  let refreshMessage = '';
  let selectedProfileIds = new Set();
  let profileSearch = '';
  let profileEditorId = '';
  let profileEditorOpen = false;
  let selectedTaskType = 'order_check';
  let inspectedFile = null;
  let mappedPreview = null;
  let automationShopId = '';
  let automationProfileId = '';
  let hostnameInspection = null;
  let automationCount = 20;
  let automationOrderStatus = '';
  let automationInboxFilter = 'all';
  let orderDryRunResult = null;
  let orderDetailTestResult = null;
  let allOrdersTestResult = null;
  let allOrdersTestStatus = '';
  let allOrdersSyncResult = null;
  const reportedRuns = new Set();
  let observedDailyRun;

  const esc = value => String(value ?? '').replace(/[&<>"']/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
  function showReport(title, rows, notice = '') {
    const root=document.querySelector('#modal-root');if(!root)return;
    root.innerHTML=`<div class="modal-scrim" data-action="close-modal"><section class="modal" role="dialog" aria-modal="true" aria-label="${esc(title)}"><header class="modal-head"><div><h2>${esc(title)}</h2><p>ShopFlow đã kết thúc lượt xử lý.</p></div><button class="icon-button" data-action="close-modal" aria-label="Đóng">×</button></header><div class="modal-body"><ul>${rows.map(([label,value])=>`<li><strong>${esc(label)}:</strong> ${esc(value)}</li>`).join('')}</ul>${notice?`<p class="notice-box">${esc(notice)}</p>`:''}</div><footer class="modal-foot"><button class="btn btn-primary" data-action="close-modal">Đã xem báo cáo</button></footer></section></div>`;
  }
  function showDailyReport(run) {
    if(!run||run.status==='running'||reportedRuns.has(run.id))return;
    reportedRuns.add(run.id);
    const done=run.status==='completed';
    const results = run.results || [];
    const hasScan = done || results.some(item => item.scanAvailable || ['completed','partial'].includes(item.status)) || run.orderCount > 0;
    const incomplete = results.some(item => item.scanAvailable && item.scanComplete === false
      || !item.scanAvailable && ['blocked','needs_review'].includes(item.status));
    const newOrdersKnown = done || results.some(item => item.newOrdersKnown || ['completed','partial'].includes(item.status))
      || (run.newOrderCount ?? run.newOrders ?? 0) > 0;
    const scanNote = incomplete ? ' (đến lúc dừng)' : '';
    showReport(done?'Lượt tự động đã hoàn thành':'Lượt tự động cần xem lại',[
      ['Profile đã bắt đầu',`${run.results?.length??1}/${run.targets?.length||1}`],
      ['Đơn đã quét (mọi trạng thái)',run.scannedOrderCount !== undefined && hasScan ? `${run.scannedOrderCount}${scanNote}` : 'Chưa quét được danh sách'],
      ...(run.matchingOrderCount === undefined || !hasScan ? [] : [['Đơn Chờ gửi trong danh sách',`${run.matchingOrderCount}${scanNote}`]]),
      ...(run.awaitingCollectionCount === undefined || !hasScan ? [] : [['Đơn Chờ lấy hàng',`${run.awaitingCollectionCount}${scanNote}`]]),
      ['Đơn Chờ gửi đã đọc chi tiết',hasScan ? `${run.orderCount??run.ordersRead??0}${scanNote}` : 'Chưa xác định'],
      ['Đơn mới',newOrdersKnown ? `${run.newOrderCount??run.newOrders??0}${scanNote}` : 'Chưa xác định'],
      ['Google Sheet',`${run.sheetWritten||0} dòng đã ghi`],
      ['Google Drive',`${run.labelsUploaded||0} Label đã lưu`],
      ['Label còn chờ',run.labelsPending||0],
      ['Trạng thái',done?'Hoàn thành và đã dừng':run.status==='partial'?'Hoàn tất một phần':'Cần xem lại'],
      ...(run.failedStage ? [['Dừng ở bước',run.failedStage]] : []),
      ...results.map(item=>{
        const scanned = item.scanAvailable || ['completed','partial'].includes(item.status) || item.orderCount > 0;
        const summary = scanned
          ? [item.scannedOrderCount === undefined ? '' : `${item.scannedOrderCount} đơn đã quét`,
            item.pagesRead ? `${item.pagesRead} trang` : '',
            `${item.orderCount||0} Chờ gửi đã đọc chi tiết`,
            item.newOrdersKnown || ['completed','partial'].includes(item.status) ? `${item.newOrderCount||0} đơn mới` : 'chưa xác định số đơn mới'].filter(Boolean).join(' · ')
          : 'Chưa xác định số đơn';
        return [`${item.profileName||item.profileId} → ${item.shopName||item.shopId}`,`${summary} · Sheet ${item.sheetWritten||0} dòng · Drive ${item.labelsUploaded||0} Label`];
      })
    ],(run.notifications||[]).map(item=>item.message).filter(Boolean).slice(0,3).join(' ' )||(done?(Number(run.newOrderCount??run.newOrders??0)===0?'Không có đơn mới trong lượt này.':'Đã ghi nhận đơn mới trong lượt này.'):'Có phần chưa xác minh xong; app không báo hoàn thành sai.'));
  }
  function observeDailyRun(run) {
    if(observedDailyRun===undefined){observedDailyRun={id:run?.id||'',status:run?.status||''};return;}
    if(!run)return;
    if(run.id!==observedDailyRun.id||observedDailyRun.status==='running'&&run.status!=='running')showDailyReport(run);
    observedDailyRun={id:run.id,status:run.status};
  }
  const api = async (url, body = {}) => {
    const response = await fetch(url, { method:'POST', headers:{'content-type':'application/json'}, body:JSON.stringify(body) });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) {
      const message = typeof result.error === 'string' ? result.error : result.error?.message;
      throw Object.assign(new Error(message || 'Yêu cầu chưa hoàn thành.'), {body: result});
    }
    return result;
  };
  function renderOrderDryRun(result) {
    if (!result || result.shopId !== automationShopId || result.profileId !== automationProfileId) return '';
    const rows = result.sheetPreview?.rows || [];
    const actionLabel = { append:'Sẵn sàng trong preview', duplicate:'Trùng khóa', 'needs-review':'Cần rà soát' };
    const shown = rows.slice(0, 100);
    const table = shown.length ? `<div class="table-wrap"><table class="data-table automation-preview-table"><thead><tr><th>ID Order</th><th>Line-item ID</th><th>Kết quả</th><th>SKU</th><th>Tracking trong Sheet</th><th>Kiện chung</th></tr></thead><tbody>${shown.map(row => `<tr><td class="${row.packageGroupHighlight ? `order-group-highlight group-${Number(row.groupStyle) || 2}` : ''}">${esc(row.values?.['ID Order'] || row.orderId)}</td><td>${esc(row.lineItemId || 'Thiếu ID')}</td><td>${esc(actionLabel[row.action] || row.action)}</td><td>${esc(row.values?.SKU || '')}</td><td>${esc(row.values?.Tracking || '')}</td><td>${row.packageSuggestionOrderIds?.length ? esc(row.packageSuggestionOrderIds.join(' + ')) : esc(row.packageId || '')}</td></tr>`).join('')}</tbody></table></div>` : '<span>Không có dòng hàng khớp bộ lọc.</span>';
    const packageNotes = (result.packageSuggestions || []).map(item => `<small>Gợi ý kiện ${esc(item.orderIds.join(' + '))}: tracking đề xuất ${esc(item.suggestedTracking || 'chưa có')}${item.trackingIsProposal ? ' · chưa xác nhận, chưa điền vào cột Tracking' : ' · đã xác nhận trong simulator'}</small>`).join('');
    const effects = result.sideEffects || {};
    return `<div class="automation-preview"><strong>Dry-run hoàn tất · ${esc(result.ordersRead)} đơn / ${esc(result.lineItemsRead)} dòng hàng · ${esc(result.pagesRead)} trang</strong><small>${esc(result.sheetPreview?.tab || '#Order_T12')} · ${esc(result.sheetPreview?.counts?.append || 0)} dòng dự kiến · ${esc(result.sheetPreview?.counts?.duplicates || 0)} trùng · ${esc(result.sheetPreview?.counts?.needsReview || 0)} cần rà soát</small><small>Chỉ đọc local simulator và tạo preview theo header Sheet; không ghi ShopFlow, Google Sheet, Drive hoặc Seller Center. Không mở/đóng Profile.</small>${table}${rows.length > shown.length ? `<small>Đang hiển thị ${shown.length}/${rows.length} dòng.</small>` : ''}${packageNotes}<small>Side effects: ShopFlow ${esc(effects.shopFlowWrites ?? 0)} · Sheet ${esc(effects.sheetWrites ?? 0)} · Drive ${esc(effects.driveUploads ?? 0)} · TikTok ${esc(effects.platformWrites ?? 0)} · Profile mở/đóng ${esc(effects.profileStarts ?? 0)}/${esc(effects.profileCloses ?? 0)}.</small></div>`;
  }
  const notify = (message, type = '') => {
    const host = document.querySelector('#toast-root');
    if (!host) return;
    const toast = document.createElement('div');
    toast.className = `toast ${type}`;
    toast.textContent = message;
    host.append(toast);
    setTimeout(() => toast.remove(), 4200);
  };
  function orderReadError(error) {
    const {error:details,readProgress} = error.body || {};
    const location = details?.orderId ? `Đơn ${details.orderId} · ` : details?.stage ? `${details.stage} · ` : '';
    const counts = readProgress?.pagesRead ? ` Đã quét ${readProgress.scannedOrderCount} đơn trên ${readProgress.pagesRead} trang.` : '';
    return location + error.message + counts;
  }
  const refreshApp = () => window.dispatchEvent(new Event('shopflow:refresh'));
  const selected = () => [...selectedProfileIds];
  const currentProfiles = data => {
    const saved = data.adsPower?.profiles || [];
    if (!profilesSnapshot) return saved;
    const byId = new Map(saved.map(profile => [profile.id, profile]));
    return profilesSnapshot.map(profile => ({ ...profile, ...byId.get(profile.id), available: profile.available }));
  };
  const statusBadge = (status, mode) => {
    const type = status === 'running' ? 'teal' : status === 'ready' ? 'green' : status === 'needs_login' ? 'amber' : status === 'connection_error' || status === 'unavailable' ? 'red' : 'neutral';
    return `<span class="ops-status ${type}">${esc(profileStatus[status] || status || (mode === 'manual' ? 'Sẵn sàng' : 'Chưa kiểm tra'))}</span>`;
  };
  const profileJob = (profileId, jobs) => jobs.find(job => job.profileId === profileId && ['queued','opening','waiting_staff','syncing','paused','closing','close_error'].includes(job.status));
  const activeSummary = data => {
    const profiles = currentProfiles(data), jobs = data.adsPower?.jobs || [];
    const targetSuccesses = jobs.reduce((sum, job) => sum + Number(job.targetSuccesses || 0), 0);
    const targetRows = jobs.reduce((sum, job) => sum + Number(job.targetRows || 0), 0);
    const success = jobs.reduce((sum, job) => sum + (job.records || []).filter(item => item.outcome === 'success').length, 0);
    const processed = jobs.reduce((sum, job) => sum + (job.records || []).length, 0);
    const percent = jobs.length ? Math.max(0, Math.min(100, Math.round(Math.min(targetSuccesses ? success / targetSuccesses : 1, targetRows ? processed / targetRows : 1) * 100))) : 0;
    const active = jobs.filter(job => ['queued','opening','waiting_staff','syncing','paused','closing','close_error'].includes(job.status)).length;
    const completed = jobs.filter(job => job.status === 'completed').length;
    const rowsText=targetRows?`${processed}/${targetRows} dòng được ghi nhận`:`${processed} dòng ghi nhận · không đặt mục tiêu dòng`;
    return `<div class="ops-metrics"><div><strong>${percent}%</strong><span>tiến độ xác nhận thủ công · ${success}/${targetSuccesses} lượt · ${rowsText}</span></div><div><strong>${profiles.length}</strong><span>profile trong danh sách</span></div><div><strong>${active}</strong><span>job còn chờ hoặc đang chạy</span></div><div><strong>${completed}</strong><span>job đã hoàn tất</span></div></div><div class="ops-progress" role="progressbar" aria-label="Tiến độ xác nhận thủ công" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${percent}"><i style="width:${percent}%"></i></div>`;
  };
  const renderProfiles = data => {
    const profiles = currentProfiles(data), mode = data.adsPower?.mode || 'manual';
    const shops = data.shops.filter(shop => shop.state !== 'removed');
    const editorProfile = profiles.find(profile => profile.id === profileEditorId);
    const visibleCount = profiles.filter(profile => !profileSearch || `${profile.name || ''} ${profile.id || ''} ${shops.find(shop => shop.id === profile.shopId)?.name || ''}`.toLowerCase().includes(profileSearch.toLowerCase())).length;
    const rows = profiles.map(profile => {
      const job = profileJob(profile.id, data.adsPower?.jobs || []);
      const mapped = Boolean(profile.shopId && profile.platform && profile.region);
      const shopName = shops.find(shop => shop.id === profile.shopId)?.name || '';
      const searchText = `${profile.name || ''} ${profile.id || ''} ${shopName}`.toLowerCase();
      const status = job && ['opening','waiting_staff','syncing','paused','closing','close_error'].includes(job.status) ? 'running' : profile.status || (profile.manualStatus === 'needs_login' ? 'needs_login' : 'ready');
      return `<tr class="ops-profile-row" data-profile-search="${esc(searchText)}" ${profileSearch && !searchText.includes(profileSearch.toLowerCase()) ? 'hidden' : ''}>
        <td><input type="checkbox" class="ops-profile-check" value="${esc(profile.id)}" ${selectedProfileIds.has(profile.id) ? 'checked' : ''} ${profile.available === false ? 'disabled' : ''} aria-label="Chọn profile ${esc(profile.name)}"></td>
        <td><button class="ops-profile-name" data-ops-action="pick-profile" data-id="${esc(profile.id)}">${esc(profile.name || 'Profile chưa đặt tên')}</button><small>${esc(profile.id)}</small></td>
        <td>${mapped ? esc(shopName || 'Shop không còn trong workspace') : '<span class="ops-muted">Chưa liên kết</span>'}</td>
        <td>${mapped ? `${esc(profile.platform)} · ${esc(profile.region)}` : '<span class="ops-muted">Chọn mapping</span>'}</td>
        <td>${job ? `<strong>${esc(labels[job.type] || job.type)}</strong><small>${esc(jobStatus[job.status] || job.status)}</small>` : '<span class="ops-muted">—</span>'}</td>
        <td>${statusBadge(status, mode)}${profile.available === false ? '' : `<button class="ops-link-button" data-ops-action="login-status" data-id="${esc(profile.id)}" data-status="${status === 'needs_login' ? 'ready' : 'needs_login'}">${status === 'needs_login' ? 'Đã đăng nhập' : 'Cần đăng nhập'}</button>`}</td>
      </tr>`;
    }).join('');
    const noProfiles = profiles.length === 0;
    const showApiEmpty = mode === 'adspower_api' && refreshMessage === 'empty';
    return `<section class="panel ops-panel">
      <div class="panel-head"><div><h2 class="panel-title">1. Chọn Profile</h2><p class="panel-caption">Tick một hoặc nhiều Profile đã ghép đúng Shop. Bấm tên Profile để sửa liên kết. Chỉ mở cửa sổ AdsPower, chưa thao tác TikTok.</p></div><span class="ops-mode-tag ${mode === 'manual' ? 'manual' : ''}">${mode === 'manual' ? 'HỖ TRỢ THỦ CÔNG' : 'ADSPOWER LOCAL API'}</span></div>
      <div class="ops-profile-tools"><label class="ops-profile-search"><span>Tìm Profile</span><input id="ops-profile-search" type="search" value="${esc(profileSearch)}" placeholder="Tên, ID hoặc Shop"></label><button class="btn btn-sm" data-ops-action="select-all">Chọn đang hiện</button><button class="btn btn-sm" data-ops-action="clear-all" ${selectedProfileIds.size ? '' : 'disabled'}>Bỏ chọn</button><button class="btn btn-sm" data-ops-action="refresh-profiles">↻ Làm mới danh sách</button><span class="ops-visible-count">Đang hiện ${visibleCount}/${profiles.length} · đã chọn ${selectedProfileIds.size}</span></div>
      <details class="ops-advanced-settings"><summary>Cấu hình AdsPower (nâng cao)</summary><div class="ops-connection-bar">
        <label class="ops-field"><span>Chế độ profile</span><select id="ops-mode"><option value="manual" ${mode === 'manual' ? 'selected' : ''}>Hỗ trợ thủ công · không gọi Local API</option><option value="adspower_api" ${mode === 'adspower_api' ? 'selected' : ''}>AdsPower Local API · danh sách/mở/đóng</option></select></label>
        <label class="ops-field ops-api-url"><span>AdsPower Local API base URL / port</span><input id="ops-api-base" type="url" value="${esc(data.adsPower?.apiBase || 'http://local.adspower.net:50325')}" placeholder="http://local.adspower.net:50325"></label>
        <button class="btn" data-ops-action="save-mode">Lưu chế độ</button>
      </div></details>
      ${showApiEmpty ? '<div class="ops-empty"><strong>Không có profile trong AdsPower</strong><p>Kiểm tra AdsPower đang mở, Local API đã bật, quyền truy cập và port/cấu hình.</p></div>' : noProfiles ? `<div class="ops-empty"><strong>${mode === 'manual' ? 'Chưa có profile liên kết' : 'Chưa tải danh sách profile'}</strong><p>${mode === 'manual' ? 'Nhập ID và tên profile bên dưới hoặc chuyển sang AdsPower Local API.' : 'Chọn Refresh để đọc danh sách qua AdsPower Local API.'}</p></div>` : `<div class="table-wrap ops-table-wrap"><table class="data-table ops-table"><thead><tr><th>Chọn</th><th>Tên profile / ID</th><th>Shop liên kết</th><th>Marketplace / Region</th><th>Job đang chạy</th><th>Trạng thái</th></tr></thead><tbody>${rows}</tbody></table></div>`}
      ${refreshMessage && refreshMessage !== 'empty' ? `<p class="ops-inline-note">${esc(refreshMessage)}</p>` : ''}
      <details id="ops-link-details" class="ops-link-details" ${profileEditorOpen ? 'open' : ''}><summary>${editorProfile ? `Sửa liên kết: ${esc(editorProfile.name || editorProfile.id)}` : 'Thêm hoặc sửa liên kết Shop (làm một lần)'}</summary><div class="ops-link-form"><div class="ops-form-grid">
        <label class="ops-field"><span>Profile ID</span><input id="ops-profile-id" maxlength="120" value="${esc(editorProfile?.id || '')}" placeholder="ID AdsPower"></label><label class="ops-field"><span>Tên profile</span><input id="ops-profile-name" maxlength="120" value="${esc(editorProfile?.name || '')}" placeholder="Tên hiển thị"></label>
        <label class="ops-field"><span>Shop</span><select id="ops-profile-shop"><option value="">Chọn Shop</option>${shops.map(shop => `<option value="${esc(shop.id)}" ${editorProfile?.shopId === shop.id ? 'selected' : ''}>${esc(shop.name)} · ${esc(shop.market)}</option>`).join('')}</select></label>
        <label class="ops-field"><span>Marketplace</span><select id="ops-profile-platform"><option value="">Chọn Marketplace</option>${['TikTok Shop','Etsy','Pinterest','Khác'].map(value => `<option ${editorProfile?.platform === value ? 'selected' : ''}>${value}</option>`).join('')}</select></label>
        <label class="ops-field"><span>Region</span><input id="ops-profile-region" maxlength="24" value="${esc(editorProfile?.region || '')}" placeholder="US, UK, TH…"></label><button class="btn btn-primary" data-ops-action="link-profile">Lưu liên kết</button>
      </div><p class="ops-help">Tên profile chỉ để nhận diện; ShopFlow không suy ra Shop từ tên. Không đọc hay sửa proxy, fingerprint, tài khoản hoặc session.</p></div></details><button class="btn btn-sm ops-add-profile" data-ops-action="new-profile-link">+ Thêm Profile thủ công</button>
    </section>`;
  };
  const jobProgress = job => {
    const progress = job.progress || {processed:(job.records||[]).length,success:(job.records||[]).filter(item => item.outcome === 'success').length,errors:(job.records||[]).filter(item => item.outcome === 'error').length};
    const rowRatio = job.targetRows ? progress.processed / job.targetRows : 1;
    const successRatio = job.targetSuccesses ? progress.success / job.targetSuccesses : 1;
    return { progress, percent:Math.max(0,Math.min(100,Math.round(Math.min(rowRatio,successRatio)*100))) };
  };
  const renderRunControls = data => {
    const activeStatuses = ['queued','opening','waiting_staff','syncing','paused','closing','close_error'];
    const jobs = data.adsPower?.jobs || [];
    const runIds = [...new Set(jobs.filter(job => activeStatuses.includes(job.status)).map(job => job.runId))];
    return runIds.length ? `<div class="ops-run-controls">${runIds.map(runId => {
      const count = jobs.filter(job => job.runId === runId && activeStatuses.includes(job.status)).length;
      return `<div><span>Lượt chạy · ${count} profile còn hoạt động</span><button class="btn btn-sm danger" data-ops-action="stop-run" data-run-id="${esc(runId)}">Dừng cả lượt chạy</button></div>`;
    }).join('')}</div>` : '';
  };
  const renderJobs = data => {
    const jobs = data.adsPower?.jobs || [], profiles = currentProfiles(data);
    const mode = data.adsPower?.mode || 'manual';
    const selectedRows = profiles.filter(profile => selectedProfileIds.has(profile.id));
    const readyForStart = selectedRows.length > 0 && selectedRows.every(profile => profile.available !== false && profile.shopId && profile.platform && profile.region && profile.status !== 'needs_login');
    const localReadTest = data.integrations?.sellerCenterLocalReadTest;
    const mappedProfiles=profiles.filter(profile=>profile.platform==='TikTok Shop'&&data.shops.some(shop=>shop.id===profile.shopId&&shop.state!=='removed'&&String(shop.market).toUpperCase()===String(profile.region).toUpperCase()));
    const localReadTestProfile = localReadTest?.enabled ? mappedProfiles.find(profile=>selectedProfileIds.has(profile.id))||mappedProfiles.find(profile=>profile.id===localReadTest.profileId)||mappedProfiles[0] : null;
    const localReadTestShop = localReadTestProfile ? data.shops.find(shop => shop.id === localReadTestProfile.shopId) : null;
    const orderSyncGateNote = [
      !localReadTest?.enabled && 'Chưa chọn profile/shop để chạy RPA',
      !localReadTest?.googleOrderWritesEnabled && 'Cần kiểm tra cấu hình Google Sheet',
      !localReadTest?.googleConnected && 'Google OAuth chưa kết nối'
    ].filter(Boolean).join(' · ');
    const detailMatchesCurrentSelection = Boolean(orderDetailTestResult && localReadTestProfile && localReadTestShop && orderDetailTestResult.profileId === localReadTestProfile.id && orderDetailTestResult.shopId === localReadTestShop.id);
    const detailPreview = detailMatchesCurrentSelection ? orderDetailTestResult.preview : null;
    const detailSheetPreview = detailMatchesCurrentSelection ? orderDetailTestResult.sheetPreview : null;
    const detailRows = (detailPreview?.items || []).map(item => `<tr><td>${esc(item.lineId || 'Thiếu line-item ID · cần rà soát')}</td><td>${esc(item.product || '')}</td><td>${esc(item.variant || '')}</td><td>${esc(item.sku || '')}</td><td>${esc(item.quantity)}</td></tr>`).join('');
    const detailSheetRows = (detailSheetPreview?.rows || []).map(row => `<tr><td>${esc(row.orderId)}</td><td>${esc(row.lineItemId || 'Cần rà soát')}</td><td>${esc(row.action)}</td><td>${esc(row.values?.SKU || 'Chờ tra Sheet SKU')}</td><td>${esc(row.values?.Tracking || '')}</td></tr>`).join('');
    const bulkPreview = allOrdersTestResult && localReadTestProfile && localReadTestShop && allOrdersTestResult.profileId === localReadTestProfile.id && allOrdersTestResult.shopId === localReadTestShop.id ? allOrdersTestResult : null;
    const bulkSync = allOrdersSyncResult && localReadTestProfile && localReadTestShop && allOrdersSyncResult.profile?.id === localReadTestProfile.id && allOrdersSyncResult.shop?.id === localReadTestShop.id ? allOrdersSyncResult : null;
    const bulkRows = (bulkPreview?.sheetPreview?.rows || []).slice(0, 100).map(row => `<tr><td>${esc(row.orderId)}</td><td>${esc(row.lineItemId || 'Thiếu ID · rà soát')}</td><td>${esc(row.values?.['Tên'] || row.values?.Product || row.values?.['Tên sản phẩm'] || '')}</td><td>${esc(row.values?.['SL'] || row.values?.Quantity || row.values?.['Số lượng'] || '')}</td><td>${esc(row.action)}</td><td>${esc(row.values?.SKU || 'Chờ tra Sheet SKU')}</td><td>${esc(row.values?.Tracking || '')}</td></tr>`).join('');
    const detailIssues = bulkPreview?.preview?.detailIssues || [];
    const detailIssueMarkup = detailIssues.length ? `<details><summary>${detailIssues.length} đơn chưa đọc được chi tiết</summary><ul>${detailIssues.map(item=>`<li>${esc(item.orderId)} · ${esc(item.message)}</li>`).join('')}</ul></details>` : '';
    const sheetSyncLabel = !bulkSync ? '' : bulkSync.sheetSync?.status === 'written' ? `Google Sheet đã ghi ${bulkSync.sheetSync.written || 0} dòng · ${bulkSync.sheetSync.duplicates || 0} trùng.` : `Google Sheet chưa ghi · ${bulkSync.sheetSync?.message || bulkSync.sheetSync?.code || 'gate đang tắt'}`;
    const bulkSyncMarkup = bulkSync ? `<div class="ops-inline-note">ShopFlow: ${esc(bulkSync.appSync?.added || 0)} đơn mới · ${esc(bulkSync.appSync?.updated || 0)} đã cập nhật · ${esc(bulkSync.appSync?.ambiguous || 0)} cần rà soát. ${esc(sheetSyncLabel)}<br>Nguồn: ${esc(bulkSync.shop?.name || '')} · Profile ${esc(bulkSync.profile?.name || bulkSync.profile?.id || '')}.</div>` : '';
    const bulkPreviewMarkup = bulkPreview ? `<div class="ops-bulk-order-preview"><strong>Đọc ${esc(bulkPreview.preview?.orderCount || 0)} đơn · ${esc(bulkPreview.preview?.lineItemCount || 0)} dòng · ${esc(bulkPreview.preview?.pagesRead || 0)} trang</strong><small>${bulkPreview.preview?.paginationComplete ? 'Đã xác nhận hết trang' : 'Chưa xác nhận hết trang'} · ${esc(bulkPreview.preview?.reviewLineCount || 0)} dòng cần rà soát · Preview ${esc(bulkPreview.sheetPreview?.counts?.append || 0)} dòng · ${esc(bulkPreview.sheetPreview?.counts?.duplicates || 0)} trùng · ${bulkSync ? 'đã chạy đồng bộ app' : 'chưa ghi Sheet'}</small>${bulkSyncMarkup}${detailIssueMarkup}${bulkRows ? `<div class="table-wrap"><table class="data-table"><thead><tr><th>ID Order</th><th>Line item</th><th>Sản phẩm</th><th>SL</th><th>Kết quả</th><th>SKU</th><th>Tracking</th></tr></thead><tbody>${bulkRows}</tbody></table></div>` : '<small>Chưa có dòng đủ dữ liệu để preview.</small>'}${(bulkPreview.sheetPreview?.rows?.length || 0) > 100 ? `<small>Đang hiển thị 100/${bulkPreview.sheetPreview.rows.length} dòng.</small>` : ''}</div>` : '';
    const bulkProgressMarkup = allOrdersTestStatus ? `<div class="ops-inline-note" id="ops-local-all-orders-status" role="status" aria-live="polite">${esc(allOrdersTestStatus)}</div>` : '<div id="ops-local-all-orders-status" role="status" aria-live="polite" hidden></div>';
    const localReadTestPanel = localReadTestProfile ? `<div class="ops-local-rpa-test"><div><strong>Đọc đơn tự động từ Seller Center</strong><p>Profile ${esc(localReadTestProfile.name || localReadTestProfile.id)} · ${esc(localReadTestShop?.name || 'Shop')} · ${esc(localReadTestProfile.region)}. Xem trước không lưu đơn. ${localReadTest.googleOrderWritesEnabled?"Đồng bộ chỉ xử lý đơn Chờ gửi.":"Cập nhật chỉ lưu đơn vào ShopFlow."}</p>${bulkProgressMarkup}<div class="ops-rpa-actions"><button class="btn btn-primary" data-ops-action="run-local-rpa-test" data-profile-id="${esc(localReadTestProfile.id)}">Đọc thử trang Orders</button><button class="btn" data-ops-action="run-local-all-orders" data-profile-id="${esc(localReadTestProfile.id)}">Quét hết · chỉ preview</button><button class="btn" data-ops-action="run-local-orders-sync" data-profile-id="${esc(localReadTestProfile.id)}">${localReadTest.googleOrderWritesEnabled?"Đồng bộ đơn Chờ gửi → Sheet":"Cập nhật ShopFlow"}</button></div><small class="ops-action-note">Điều kiện đồng bộ: ${esc(orderSyncGateNote || 'đã qua gate cấu hình')}.</small></div><div class="ops-order-detail-test"><strong>Đọc chi tiết một đơn · chỉ đọc</strong><p>Nhập ID đơn. ShopFlow tìm đơn trong danh sách của Profile đã liên kết.</p><div class="ops-order-detail-controls"><input id="ops-local-order-detail-id" inputmode="numeric" autocomplete="off" placeholder="ID Order cần đọc"><button class="btn" data-ops-action="run-local-order-detail-test" data-profile-id="${esc(localReadTestProfile.id)}">Mở đơn & preview</button></div>${detailPreview ? `<small>${esc(detailPreview.lineItemCount)} line item · ${detailPreview.truncated ? 'đã giới hạn preview' : 'đã đọc hết phần đang hiển thị'} · chỉ đọc</small><div class="table-wrap"><table class="data-table"><thead><tr><th>Line item</th><th>Sản phẩm</th><th>Biến thể</th><th>SKU</th><th>Số lượng</th></tr></thead><tbody>${detailRows}</tbody></table></div>` : ''}${detailSheetPreview ? `<small>Preview theo header Sheet đã cấu hình · không ghi Sheet</small><div class="table-wrap"><table class="data-table"><thead><tr><th>ID Order</th><th>Line item</th><th>Trạng thái preview</th><th>SKU</th><th>Tracking</th></tr></thead><tbody>${detailSheetRows}</tbody></table></div>` : ''}</div>${bulkPreviewMarkup}</div>` : `<div class="ops-rpa-locked"><div><strong>Đọc đơn tự động từ Seller Center</strong><span class="ops-lock-pill">RPA luôn bật</span></div><p>${esc(orderSyncGateNote || 'Chọn profile đã liên kết shop tại Cài đặt → RPA.')}</p><small>“Kiểm tra đơn” phía trên chỉ tạo việc chờ nhân viên. Khi RPA được cấu hình riêng, nút đọc/đồng bộ sẽ xuất hiện tại đây.</small></div>`;
    const cards = jobs.slice(0,40).map(job => {
      const {progress,percent}=jobProgress(job);
      const shopName=data.shops.find(shop=>shop.id===job.shopId)?.name||'Shop đã liên kết';
      const shopVerified=job.shopVerification==='confirmed';
      const jobItems=(job.records||[]).slice(-5).map(item=>`<li><span>${esc(item.outcome==='success'?'Xác minh thành công':item.outcome==='skipped'?'Bỏ qua mục đã xử lý':'Ghi nhận lỗi')}</span><time>${esc(new Date(item.at).toLocaleTimeString('vi-VN',{hour:'2-digit',minute:'2-digit'}))}</time></li>`).join('');
      const syncTarget=job.type==='order_check'&&localReadTest?.enabled&&mappedProfiles.some(profile=>profile.id===job.profileId&&profile.shopId===job.shopId);
      const syncAction=syncTarget&&job.status==='waiting_staff'?(localReadTest?.autoOrderSyncReady===true?`<div class="ops-job-actions"><button class="btn btn-sm btn-primary" data-ops-action="sync-order-job" data-id="${esc(job.id)}" data-profile-id="${esc(job.profileId)}" data-shop-id="${esc(job.shopId)}">Đọc đơn → ghi Sheet → dừng job</button></div><small class="ops-action-note">Job chỉ ghi đơn Chờ gửi chưa có trên Sheet.</small>`:`<small class="ops-action-note">Tự đồng bộ chưa sẵn sàng: ${esc(orderSyncGateNote||'cần kiểm tra cấu hình Seller Center và Sheet')}.</small>`):'';
      const manualStep=job.status==='waiting_staff'?`<div class="ops-manual-step"><p>${job.profileOpenedByJob?'ShopFlow đã mở Profile AdsPower.':'Mở Profile trong AdsPower.'} <strong>Job chưa xong:</strong> đang chờ người thao tác tại shop <strong>${esc(shopName)}</strong>. ${syncTarget?'Có thể dùng luồng đọc đơn riêng bên dưới nếu các gate đều sẵn sàng.':'Thực hiện việc đã chọn trong Profile, rồi xác nhận bên dưới.'}</p>${syncAction}${shopVerified?'<p class="ops-inline-note">Shop đã được nhân viên xác nhận.</p>':`<label class="ops-verified"><input id="ops-shop-verified-${esc(job.id)}" type="checkbox"> Tôi đã kiểm tra đúng shop: ${esc(shopName)}</label><button class="btn btn-sm danger" data-ops-action="shop-mismatch" data-id="${esc(job.id)}">Shop không đúng · dừng job</button>`}<label class="ops-verified"><input id="ops-verified-${esc(job.id)}" type="checkbox"> Tôi đã hoàn tất bước đã chọn</label><div class="ops-job-actions"><button class="btn btn-sm btn-primary" data-ops-action="record" data-id="${esc(job.id)}" data-outcome="success">Xác nhận xong</button><button class="btn btn-sm" data-ops-action="record" data-id="${esc(job.id)}" data-outcome="error">Ghi nhận chưa xong</button>${job.skipProcessed?`<button class="btn btn-sm" data-ops-action="record-skip" data-id="${esc(job.id)}">Bỏ qua mục đã xử lý</button>`:''}<button class="btn btn-sm" data-ops-action="pause" data-id="${esc(job.id)}">Tạm dừng</button><button class="btn btn-sm danger" data-ops-action="stop" data-id="${esc(job.id)}">Dừng job</button></div><small class="ops-action-note">Job chỉ hiện “Hoàn tất” sau khi bạn xác nhận. “Dừng” không đồng nghĩa với hoàn tất.</small></div>`:job.status==='syncing'?`<div class="ops-manual-step"><p role="status" aria-live="polite">${esc(allOrdersTestStatus||'Đang đọc Seller Center và đồng bộ Sheet…')}</p><button class="btn btn-sm danger" data-ops-action="stop-now" data-id="${esc(job.id)}">Dừng ngay</button></div>`:job.status==='completed'?'<p class="ops-job-finished">✓ Hoàn tất: thao tác đã được xác nhận và job đã kết thúc.</p>':job.status==='stopped'?'<p class="ops-job-stopped">Job đã dừng; trạng thái này không xác nhận thao tác hoàn tất.</p>':'';
      const otherActions=job.status==='paused'?`<div class="ops-job-actions"><button class="btn btn-sm btn-primary" data-ops-action="pause" data-id="${esc(job.id)}">Tiếp tục</button><button class="btn btn-sm danger" data-ops-action="stop" data-id="${esc(job.id)}">Dừng profile này</button></div>`:job.status==='closing'?'<p class="ops-inline-note">Đang chờ AdsPower đóng profile; chưa xác nhận dừng hoàn tất.</p>':job.status==='close_error'?`<div class="ops-job-actions"><button class="btn btn-sm danger" data-ops-action="stop" data-id="${esc(job.id)}">Thử đóng profile lại</button></div>`:['error','needs_attention'].includes(job.status)?`<div class="ops-job-actions"><button class="btn btn-sm" data-ops-action="retry" data-id="${esc(job.id)}">Thử lại job</button></div>`:'';
      const rowTargetText=job.targetRows?`${progress.processed}/${job.targetRows} dòng`:`${progress.processed} dòng · không đặt mục tiêu dòng`;
      return `<article class="ops-job-card"><div class="ops-job-top"><div><div class="ops-job-title">${esc(labels[job.type]||job.type)} <span>· ${esc(job.profileName)}</span></div><p>${esc(shopName)} · ${esc(job.platform)} / ${esc(job.region)} · ${esc(jobStatus[job.status]||job.status)}</p></div><span class="ops-job-state ${job.status==='completed'?'complete':job.status==='error'||job.status==='needs_attention'||job.status==='close_error'?'failed':''}">${esc(jobStatus[job.status]||job.status)}</span></div>
        <div class="ops-progress-head"><span>Tiến độ xác nhận của profile</span><strong>${progress.success}/${job.targetSuccesses} lượt xác nhận · ${rowTargetText}</strong></div><div class="ops-progress"><i style="width:${percent}%"></i></div>${['queued','opening'].includes(job.status)?`<div class="ops-job-actions"><button class="btn btn-sm danger" data-ops-action="stop" data-id="${esc(job.id)}">Dừng profile này</button></div>`:''}${manualStep}${otherActions}
         ${job.orderSync?.status==='completed'?`<div class="ops-inline-note">Đã đọc ${esc(job.orderSync.orderCount)} đơn · ${esc(job.orderSync.lineItemCount)} dòng · Sheet ghi ${esc(job.orderSync.sheetWritten)} dòng, trùng ${esc(job.orderSync.sheetDuplicates)} · job đã dừng.</div>`:''}${job.error?`<div class="ops-inline-note danger-text">${esc(job.error)}</div>`:''}${job.closeError?`<div class="ops-inline-note danger-text">Không đóng được profile do job mở: ${esc(job.closeError)}</div>`:''}${job.preExistingProfile?'<p class="ops-help">Profile đã mở sẵn trước job; app không tự đóng profile đó.</p>':''}${jobItems?`<ul class="ops-item-log">${jobItems}</ul>`:''}</article>`;
    }).join('');
    const startGuidance = !selectedRows.length ? 'Chọn Profile ở bước 1 trước.' : readyForStart ? mode === 'manual' ? `${selectedRows.length} Profile đã chọn. Chế độ thủ công không gọi AdsPower; job sẽ chờ nhân viên.` : `${selectedRows.length} Profile sẵn sàng. Nút sẽ mở Profile và tạo việc chờ nhân viên.` : 'Profile đang chọn còn thiếu liên kết Shop/Marketplace/Region, đang offline hoặc cần đăng nhập.';
    const startButtonText = mode === 'manual' ? 'Tạo việc chờ nhân viên' : 'Mở Profile và tạo việc chờ nhân viên';
    return `<section class="panel ops-panel"><div class="panel-head"><div><h2 class="panel-title">2. Chọn việc cần làm và theo dõi</h2><p class="panel-caption">Tên việc bên dưới là nhãn giao việc. Nút xanh không tự làm việc trong Seller Center; chế độ thủ công chỉ tạo job, AdsPower API mới mở Profile.</p></div><button class="btn btn-sm" data-ops-action="export-pending">⇩ Xuất kết quả job</button></div>
      <div class="ops-job-form"><label class="ops-field"><span>Việc nhân viên sẽ làm</span><select id="ops-job-type">${Object.entries(labels).map(([value,label])=>`<option value="${value}" ${value===selectedTaskType?'selected':''}>${label}</option>`).join('')}</select></label><div class="ops-task-explainer" id="ops-task-explainer" aria-live="polite"><strong>Việc này làm gì?</strong><span>${esc(taskDescriptions[selectedTaskType] || taskDescriptions.order_check)}</span></div>
        <details class="ops-job-options"><summary>Mục tiêu và cách xử lý lỗi (tùy chọn)</summary><div class="ops-options"><label class="ops-field"><span>Lượt xác nhận mục tiêu</span><input id="ops-target-success" type="number" min="0" max="100000" value="1"></label><label class="ops-field"><span>Số dòng mục tiêu · 0 = bỏ qua</span><input id="ops-target-rows" type="number" min="0" max="100000" value="0"></label><label><input id="ops-skip-processed" type="checkbox"> Bỏ qua mục đã xử lý</label><label><input id="ops-continue-item-error" type="checkbox" checked> Tiếp tục profile sau khi ghi nhận lỗi mục</label><label><input id="ops-continue-profile-error" type="checkbox"> Tiếp tục Profile kế tiếp nếu job lỗi</label></div></details>
        <button class="btn btn-primary ops-start-button" data-ops-action="start-jobs" ${readyForStart?'':'disabled'}>▶ ${startButtonText}</button><small class="ops-start-guidance">${esc(startGuidance)}</small></div>
      ${localReadTestPanel}<div class="ops-status-guide"><strong>Khi nào job xong?</strong><span><b>Chờ nhân viên</b> = chưa xong, cần thao tác/xác nhận.</span><span><b>Đang chạy</b> = app đang mở Profile hoặc đồng bộ luồng riêng.</span><span><b>Hoàn tất</b> = đã xác nhận xong; <b>Đã dừng</b> = chỉ dừng, chưa chứng minh xong.</span></div>${renderRunControls(data)}<div class="ops-run-summary">${activeSummary(data)}</div>
      ${jobs.length?`<div class="ops-job-list">${cards}</div>`:'<div class="ops-empty"><strong>Chưa có job</strong><p>Tick Profile đã liên kết, chọn việc rồi bấm nút xanh. Job mới sẽ hiện trạng thái “Chờ nhân viên”.</p></div>'}</section>`;
  };
  const mappingSelect = (field, headers, required = false) => `<label class="ops-field"><span>${esc(fieldLabels[field])}${required?' · bắt buộc':''}</span><select data-import-field="${field}"><option value="">${required?'Chọn header':'Không map'}</option>${headers.map(header=>`<option value="${esc(header)}">${esc(header)}</option>`).join('')}</select></label>`;
  const renderImport = data => {
    const shops=data.shops.filter(shop=>shop.state!=='removed');
    const orders=data.orders.filter(order=>order.shopId&&String(order.orderId||'').trim());
    const labels=data.labelFiles||[];
    const headerForm=inspectedFile?`<div class="ops-import-map"><div class="ops-import-summary"><strong>${esc(inspectedFile.filename)}</strong><span>${inspectedFile.rowCount} dòng · ${inspectedFile.headers.length} header</span></div><label class="ops-field"><span>Shop của file</span><select id="ops-import-shop"><option value="">Chọn Shop</option>${shops.map(shop=>`<option value="${esc(shop.id)}">${esc(shop.name)} · ${esc(shop.market)}</option>`).join('')}</select></label><div class="ops-map-grid">${['orderId','lineItemId','tracking','product','sku','variant','quantity','unitPrice','placedAt','productUrl','note'].map(field=>mappingSelect(field,inspectedFile.headers,field==='orderId')).join('')}</div><details class="ops-optional-map"><summary>Trường nhận hàng (chỉ giữ tạm)</summary><div class="ops-map-grid">${detailFields.map(field=>mappingSelect(field,inspectedFile.headers)).join('')}</div></details><label class="ops-checkbox-line"><input id="ops-fallback-key" type="checkbox"> Không có Line-item ID: dùng khóa thay thế từ Order ID + SKU/tên + biến thể/số lượng.</label><button class="btn btn-primary" data-ops-action="preview-import">Xem trước</button></div>`:'';
    const preview=mappedPreview?`<div class="ops-preview-confirm"><div class="ops-metrics"><div><strong>${mappedPreview.newRows}</strong><span>dòng mới</span></div><div><strong>${mappedPreview.duplicateRows}</strong><span>dòng trùng · bỏ qua</span></div><div><strong>${mappedPreview.totalRows}</strong><span>tổng dòng</span></div></div><p>Khóa: <strong>${mappedPreview.mappingMode==='source_line_id'?'Line-item ID':'khóa thay thế đã xác nhận'}</strong>. Dữ liệu người mua không ghi vào log.</p><div class="table-wrap ops-table-wrap"><table class="data-table ops-table"><thead><tr><th>Order ID</th><th>Line-item ID</th><th>Tracking</th><th>Sản phẩm</th><th>SKU</th><th>SL</th><th>Trùng</th></tr></thead><tbody>${mappedPreview.rows.map(row=>`<tr><td>${esc(row.orderId)}</td><td>${esc(row.lineItemId)}</td><td>${esc(row.tracking)}</td><td>${esc(row.product)}</td><td>${esc(row.sku)}</td><td>${esc(row.quantity)}</td><td>${row.duplicate?'Bỏ qua':'Mới'}</td></tr>`).join('')}</tbody></table></div><label class="ops-checkbox-line"><input id="ops-confirm-import" type="checkbox"> Xác nhận mapping và ${mappedPreview.newRows} dòng mới; dữ liệu buyer chỉ giữ tạm.</label><button class="btn btn-primary" data-ops-action="confirm-import">Xác nhận import</button></div>`:'';
    const labelRows=labels.length?`<details class="ops-history"><summary>Label trong ShopFlow (${labels.length})</summary>${labels.map(label=>`<p>${esc(label.orderId||'Chưa gắn Order ID')}${label.tracking?` · ${esc(label.tracking)}`:''} · ${esc(label.filename)} · Drive ${esc(label.driveStatus||'chờ upload')} · <a href="/api/labels/${encodeURIComponent(label.id)}">Tải file</a></p>`).join('')}</details>`:'<p class="ops-label-empty">Chưa có Label đã gắn.</p>';
    const importRows=(data.orderImports||[]).length?`<details class="ops-history"><summary>Lịch sử nhập đơn (${data.orderImports.length})</summary>${data.orderImports.slice(0,8).map(item=>`<p>${esc(item.at?new Date(item.at).toLocaleString('vi-VN'):'')} · ${esc(item.importedRows)} dòng mới · ${esc(item.duplicateRows)} dòng trùng bỏ qua</p>`).join('')}</details>`:'';
    return `<section class="panel ops-panel"><div class="panel-head"><div><h2 class="panel-title">Đơn hàng & Label</h2><p class="panel-caption">Gắn Label đã xuất vào đúng Order ID rồi tải lên Drive. Nhập đơn từ file nằm trong mục mở rộng bên dưới.</p></div><span class="ops-mode-tag manual">SHOPFLOW</span></div>
      <div class="ops-label-box"><div class="ops-label-head"><span class="ops-label-step">LABEL</span><h3>Gắn Label theo Order ID</h3><p>Chọn đơn và file đã xuất. Nhấn nút để app kiểm tra trùng rồi tự tải lên thư mục Drive đã cấu hình.</p></div><div class="ops-label-controls"><label class="ops-field"><span>Đơn hàng · Order ID và Shop</span><select id="ops-label-order"><option value="">Chọn đơn</option>${orders.map(order=>`<option value="${esc(order.id)}" data-order-id="${esc(order.orderId)}" data-shop-id="${esc(order.shopId)}">${esc(order.orderId)} · ${esc(data.shops.find(shop=>shop.id===order.shopId)?.name||'Shop')}</option>`).join('')}</select></label><label class="ops-field"><span>File Label đã xuất</span><input id="ops-label-file" type="file" accept=".pdf,.png,.jpg,.jpeg"></label><details class="ops-label-extra"><summary>Tracking (không bắt buộc)</summary><div class="ops-label-extra-fields"><label class="ops-field"><span>Mã tracking</span><input id="ops-label-tracking" maxlength="160" placeholder="Nhập nếu đã xác minh"></label><label class="ops-checkbox-line"><input id="ops-confirm-tracking" type="checkbox"> Tracking khớp đơn</label></div></details><button class="btn btn-primary" data-ops-action="save-label">Gắn & tải lên Drive</button></div><p class="ops-label-hint">PDF, PNG hoặc JPEG · tối đa 20 MB · file theo Order ID. Xong khi lịch sử bên dưới hiện trạng thái Drive đã tải lên; nếu trùng hoặc thiếu quyền, app dừng và báo lý do.</p></div>
      ${labelRows}
      <details class="ops-import-collapsible" ${inspectedFile||mappedPreview?'open':''}><summary>Nhập đơn từ CSV, TSV hoặc XLSX</summary><div class="ops-import-layout"><div class="ops-upload-box"><label class="ops-field"><span>File đơn</span><input id="ops-order-file" type="file" accept=".csv,.tsv,.xlsx"></label><p class="ops-help">Tối đa 10 MB. Dữ liệu người mua chỉ giữ tạm để preview/xuất.</p><button class="btn" data-ops-action="inspect-order-file">Đọc header</button></div>${headerForm}</div>${preview}</details>
      ${importRows}
    </section>`;
  };  const automationStatusLabels = {
    not_configured:'Chưa cấu hình', ready:'Sẵn sàng', running:'Đang chạy',
    waiting_staff:'Chờ nhân viên', completed:'Hoàn tất', error:'Lỗi', needs_reconciliation:'Cần đối chiếu'
  };
  function lastWorkflowRun(data, types) {
    return (data.demoRuns || []).find(run => types.includes(run.type)) || null;
  }
  function workflowStatus(data, types, configured = true, needsReconciliation = false) {
    if (needsReconciliation) return 'needs_reconciliation';
    const run = lastWorkflowRun(data, types);
    if (!run) return configured ? 'ready' : 'not_configured';
    if (run.status === 'waiting_staff') return 'waiting_staff';
    if (['queued','running','paused','stopping','closing'].includes(run.status)) return 'running';
    if (run.status === 'error') return 'error';
    if (run.status === 'completed') return 'completed';
    return configured ? 'ready' : 'not_configured';
  }
  function automationRunDetails(run) {
    if (!run) return 'Chưa có lượt chạy.';
    if (run.workflow === 'seller_center_read_preview') return `${new Date(run.at).toLocaleString('vi-VN')} · Seller Center · ${run.status === 'waiting_staff' ? 'Chờ nhân viên' : 'Hoàn tất'} · ${run.category || ''} · ${run.jobId || ''}`;
    const result = run.results?.at(-1)?.result || {};
    const progress = Number(run.progress || 0);
    const count = Number(result.read ?? result.added ?? result.processed ?? 0);
    const total = Number(run.targetCount || result.targetCount || 0);
    const error = run.error ? ` · ${run.error}` : '';
    return `${new Date(run.startedAt || run.createdAt).toLocaleString('vi-VN')} · ${progress}% · ${count}${total ? `/${total}` : ''} mục${error}`;
  }
  function automationPreviewState(run, data) {
    const result=run?.results?.at(-1)?.result;
    if(!result?.requiresEmployeeConfirmation)return 'none';
    const confirmation=(data.automationConfirmations||[]).find(item=>item.idempotencyKey===result.idempotencyKey);
    return confirmation?.status==='confirmed'&&(Number(confirmation.result?.ambiguous||0)>0||Number(confirmation.result?.conflicts||0)>0)?'needs_reconciliation':confirmation?.status==='confirmed'?'confirmed':confirmation?.status==='needs_reconciliation'?'needs_reconciliation':'pending';
  }
  function automationPreviewPanel(run, data) {
    const result=run?.results?.at(-1)?.result;
    if(!result?.requiresEmployeeConfirmation)return '';
    const previewRows=result.previewRows||[];
    const confirmation=(data.automationConfirmations||[]).find(item=>item.idempotencyKey===result.idempotencyKey);
    if(confirmation?.status==='confirmed'){
      const counts=confirmation.result||{};
      return `<div class="automation-preview"><strong>Đã lưu sau khi nhân viên xác nhận</strong><span>${esc(counts.added||0)} thêm · ${esc(counts.updated||0)} cập nhật · ${esc(counts.ambiguous||0)} cần đối chiếu</span><small>Idempotency: ${esc(result.idempotencyKey)}</small></div>`;
    }
    if(confirmation?.status==='needs_reconciliation')return '<div class="automation-preview needs-review"><strong>Cần đối chiếu</strong><span>Lần lưu trước có kết quả chưa rõ; không thử lại tự động.</span></div>';
    const rows=result.workflow==='orders'
      ? previewRows.map(row=>`<tr><td>${esc(row.orderId)}</td><td>${esc(row.status)}</td><td>${esc(row.tracking||'—')}</td><td>${row.packageId?`${esc(row.packageId)} · ${row.packageOrderIds.map(esc).join(', ')}`:'—'}</td><td>${row.lineItems.map(item=>`${esc(item.lineItemId||'cần rà')} · ${esc(item.product)} · ${esc(item.variant)} ×${esc(item.quantity)}`).join('<br>')}</td></tr>`).join('')
      : previewRows.map(row=>`<tr><td>${esc(row.conversationId)}</td><td>${esc(row.orderId||'—')}</td><td>${esc(row.updatedAt||'—')}</td><td>${row.unread?'Chưa đọc':'Đã đọc'} · ${row.needsReply?'Cần trả lời':'Chưa cần trả lời'} · ${esc(row.messageCount)} tin</td></tr>`).join('');
    const headers=result.workflow==='orders'?'<th>Order ID</th><th>Trạng thái</th><th>Tracking</th><th>Kiện chung</th><th>Dòng hàng · line-item</th>':'<th>Hội thoại</th><th>Order ID</th><th>Thời gian</th><th>Trạng thái</th>';
    return `<div class="automation-preview"><strong>Preview · ${esc(result.read)} mục · chưa lưu ShopFlow</strong>${previewRows.length?`<div class="table-wrap"><table class="data-table automation-preview-table"><thead><tr>${headers}</tr></thead><tbody>${rows}</tbody></table></div>`:'<span>Không có mục phù hợp bộ lọc.</span>'}${previewRows.length?`<button class="btn btn-primary" data-ops-action="automation-confirm" data-preview-id="${esc(result.previewId)}" data-idempotency="${esc(result.idempotencyKey)}" data-shop-id="${esc(result.shopId)}" data-profile-id="${esc(run.requestedProfileId||'')}">Xác nhận lưu preview vào ShopFlow</button>`:''}<small>Chống trùng key · ${esc(result.idempotencyKey)}. Preview local hết hạn sau 30 phút/app restart.</small></div>`;
  }
  function renderAutomationCenter(data) {
    window.__shopflowData=data;
    const daily=data.dailyOps||{};
    const dailyReadiness=data.integrations?.dailyOps?.readiness||{ready:false,reasons:['Chưa có trạng thái sẵn sàng từ server.']};
    const dailyLatest=daily.latestRun||null;
    const dailyStatusLabels={running:'Đang chạy',completed:'Hoàn tất',partial:'Hoàn tất một phần',needs_review:'Cần đối chiếu',blocked:'Bị chặn',failed:'Lỗi'};
    const dailyNeedsAck=dailyLatest?.status==='needs_review'&&!dailyLatest.reviewAcknowledgedAt;
    const dailyRunDisabled=!dailyReadiness.ready||dailyNeedsAck||dailyLatest?.status==='running';
    const sellerCenterNotices=(data.audit||[]).filter(item=>item.workflow==='seller_center_read_preview').map(item=>({id:item.id,at:item.at,runId:item.jobId||'',message:item.status==='waiting_staff'?'Seller Center cần nhân viên kiểm tra.':`Seller Center · ${item.category||'thông báo'} · ${item.notificationAction||''}`}));
    const seenDailyNotices=new Set();
    const dailyNotifications=[...(daily.notifications||[]),...(dailyLatest?.notifications||[]),...sellerCenterNotices].filter(item=>item?.message).sort((a,b)=>String(b.at||'').localeCompare(String(a.at||''))).filter(item=>{const key=String(item.key||item.id||`${item.runId||''}|${item.message}|${item.at||''}`);if(seenDailyNotices.has(key))return false;seenDailyNotices.add(key);return true;}).slice(0,8);
    const dailyProfiles=(data.adsPower?.profiles||[]).filter(profile=>profile.platform==='TikTok Shop'&&data.shops.some(shop=>shop.id===profile.shopId&&shop.state!=='removed'&&String(shop.market).toUpperCase()===String(profile.region).toUpperCase()));
    const dailySelected=new Set(dailyReadiness.selectedProfileIds||[]);
    const dailyProfilePicker=`<details class="daily-profile-picker"><summary>Chọn Profile chạy hằng ngày · ${dailySelected.size} đã chọn</summary><p>Chọn nhiều Profile; app chạy lần lượt từng shop và báo cáo chung sau khi xong.</p><div class="daily-profile-list">${dailyProfiles.map(profile=>{const shop=data.shops.find(item=>item.id===profile.shopId);return `<label><input type="checkbox" data-daily-profile value="${esc(profile.id)}" ${dailySelected.has(profile.id)?'checked':''} ${dailyLatest?.status==='running'?'disabled':''}><span><strong>${esc(profile.name||profile.id)}</strong> · ${esc(shop?.name||'')} · ${esc(shop?.market||'')}</span></label>`;}).join('')||'<p>Chưa có Profile liên kết đúng Shop. Vào Profile & hàng đợi để liên kết.</p>'}</div><button class="btn btn-sm" data-ops-action="daily-save-targets" ${dailyLatest?.status==='running'?'disabled':''}>Lưu Profile đã chọn</button></details>`;
    const dailyPanel=`<section class="panel daily-ops-panel"><div class="daily-ops-head"><div><span class="eyebrow">LUỒNG HẰNG NGÀY</span><h2>Kiểm tra đơn mới → Sheet → Label lên Drive</h2><p>Quét đơn chờ gửi, ghi Sheet và lưu PDF đã in từ TikTok vào Drive. Đơn chưa có nhãn sẽ được kiểm tra lại ở lượt sau.</p></div><span class="automation-state ${dailyLatest?.status|| (dailyReadiness.ready?'ready':'waiting_staff')}">${esc(dailyLatest?dailyStatusLabels[dailyLatest.status]||dailyLatest.status:(dailyReadiness.ready?'Sẵn sàng':'Cần cấu hình'))}</span></div><div class="daily-ops-target"><strong>${esc(dailyReadiness.targets?.length||0)} Profile đã chọn</strong><span>${esc((dailyReadiness.targets||[]).map(item=>item.profileName+' → '+item.shopName).join(' · ')||'Chọn Profile bên dưới')}</span></div>${dailyProfilePicker}<details class="existing-label"><summary>Lưu lại Label đã in · không ghi Sheet</summary>
      <p>Mở đơn trong To ship → Awaiting collection. Chọn PDF đã tải từ Shipping labels → Print history và nhập mã USPS in trên nhãn.</p>
      <input name="order" placeholder="Mã đơn TikTok" aria-label="Mã đơn TikTok">
      <input name="tracking" placeholder="22 số USPS" aria-label="Mã USPS trên nhãn">
      <input type="file" accept="application/pdf" aria-label="PDF Label đã in">
      <button class="btn" data-profile="${esc(dailyReadiness.profileId||'')}" data-shop="${esc(dailyReadiness.shopId||'')}" data-ops-action="archive-label" ${dailyRunDisabled?'disabled':''}>Đối chiếu và lưu lên Drive</button>
      <span role="status"></span></details><div class="daily-ops-actions"><button class="btn btn-primary" data-ops-action="daily-run" ${dailyRunDisabled?'disabled':''}>▶ Chạy lượt ngay</button><label><input id="daily-schedule-enabled" type="checkbox" ${daily.schedule?.enabled?'checked':''} ${dailyReadiness.ready||daily.schedule?.enabled?'':'disabled'}> Chạy mỗi ngày lúc</label><input id="daily-schedule-time" type="time" value="${esc(daily.schedule?.time||'09:00')}" ${dailyReadiness.ready||daily.schedule?.enabled?'':'disabled'}><button class="btn" data-ops-action="daily-save-schedule" ${dailyReadiness.ready||daily.schedule?.enabled?'':'disabled'}>Lưu lịch</button></div>${dailyLatest?`<div class="daily-ops-progress" role="status" aria-live="polite"><strong class="daily-ops-live-status">${esc(dailyLatest.stage||dailyStatusLabels[dailyLatest.status]||dailyLatest.status)}</strong><span>${esc(dailyLatest.scannedOrderCount===undefined ? "Chưa có tổng đơn đã quét" : dailyLatest.scannedOrderCount+" đơn đã quét")} · ${esc(dailyLatest.orderCount??dailyLatest.ordersRead??0)} đơn Chờ gửi · ${esc(dailyLatest.newOrderCount??dailyLatest.newOrders??0)} đơn mới · ${esc(dailyLatest.sheetWritten||0)} dòng Sheet · ${esc(dailyLatest.labelsUploaded||0)} Label lên Drive · ${esc(dailyLatest.labelsPending||0)} chờ nhãn</span></div>`:`<div class="daily-ops-progress" role="status" aria-live="polite"><strong class="daily-ops-live-status">Chưa chạy lượt nào</strong><span>Khi chạy, trạng thái sẽ cập nhật tại đây.</span></div>`}${dailyNeedsAck?`<div class="daily-ops-review"><strong>Cần đối chiếu trước khi chạy tiếp</strong><p>${esc(dailyLatest.notifications?.[0]?.message||'Lượt trước chưa xác định chắc chắn kết quả.')}</p><button class="btn" data-ops-action="daily-acknowledge">Đã đối chiếu Sheet, Drive và ShopFlow</button></div>`:''}${dailyNotifications.length?`<ul class="daily-ops-notices">${dailyNotifications.map(item=>`<li>${esc(item.message)}</li>`).join('')}</ul>`:''}${!dailyReadiness.ready?`<div class="daily-ops-blocked"><strong>Chưa thể chạy</strong><ul>${(dailyReadiness.reasons||[]).map(reason=>`<li>${esc(reason)}</li>`).join('')}</ul></div>`:''}<small class="daily-ops-safety">Nếu không có Label, app báo trong lượt chạy và dừng ở phần đó. Không mua hoặc tạo Label. Kết quả upload không chắc chắn sẽ dừng và không tự thử lại. Lịch chỉ chạy khi ShopFlow server đang mở; mặc định tắt. Lượt chạy chỉ được bảo đảm trong một tiến trình ShopFlow tại một thời điểm.</small></section>`;
    if(!data.demoMode){
      const preview=data.integrations?.sellerCenterPreview||{};
      const google=data.integrations?.google||{};
      const profileCount=(data.adsPower?.profiles||[]).length;
      const mappedCount=(data.adsPower?.profiles||[]).filter(profile=>profile.shopId).length;
      const local=data.integrations?.sellerCenterLocalReadTest;
      const previewStatus=local?.enabled?'RPA đọc đơn đã bật cho các Profile liên kết Shop':preview.ready?'Cần kiểm tra browser/profile':'Chưa sẵn sàng · xem cấu hình ở Cài đặt';
      const googleStatus=!google.connected?'Chưa kết nối Google OAuth':!google.lastCheck?'Đã kết nối · cần kiểm tra Sheet và Drive':
        [google.lastCheck.sheets?.ok?'Đã đọc Sheet':'Cần kiểm tra Sheet',google.lastCheck.drive?.ok?'Đã thấy thư mục Drive':'Chưa truy cập được thư mục Drive'].join(' · ');
      return `${dailyPanel}<section class="panel ops-panel"><div class="panel-head"><div><span class="eyebrow">CHẾ ĐỘ CÀI ĐẶT</span><h2 class="panel-title">Các kết nối còn cần cấu hình</h2><p class="panel-caption">RPA luôn bật. Kết nối Google và chọn Profile/Shop để chạy lượt.</p></div><span class="ops-mode-tag manual">${local?.enabled?"RPA ĐỌC ĐƠN ĐÃ BẬT":"RPA LUÔN BẬT"}</span></div><div class="ops-settings-grid"><article class="ops-settings-card"><strong>AdsPower</strong><span>${profileCount} profile đã lưu · ${mappedCount} mapping Shop</span><a class="btn" href="#ops">Mở Profile & hàng đợi</a></article><article class="ops-settings-card"><strong>Seller Center · chỉ đọc</strong><span>${esc(previewStatus)}</span>${local?.enabled&&(dailyReadiness.targets?.[0]?.profileId||local.profileId)?`<button class="btn" data-ops-action="run-local-rpa-test" data-profile-id="${esc(dailyReadiness.targets?.[0]?.profileId||local.profileId)}">Đọc thử trang Orders</button>`:""}</article><article class="ops-settings-card"><strong>Google Sheets / Drive</strong><span>${esc(googleStatus)}</span><a class="btn" href="#settings">Mở Cài đặt kết nối</a></article></div></section>`;
    }
    const shops = (data.shops || []).filter(shop => shop.state !== 'removed');
    if (!shops.some(shop => shop.id === automationShopId)) automationShopId = '';
    const shop = shops.find(item => item.id === automationShopId);
    const profiles = (data.adsPower?.profiles || []).filter(profile => profile.shopId === shop?.id && profile.platform === 'TikTok Shop' && String(profile.region || '').toUpperCase() === String(shop?.market || '').toUpperCase());
    if (!profiles.some(profile => profile.id === automationProfileId)) automationProfileId = '';
    const selectedProfile = profiles.find(profile => profile.id === automationProfileId);
    const reviewActions = data.demoActionRequests || [];
    const noticeAudit = (data.audit || []).filter(item => item.workflow === 'seller_center_read_preview').slice(0, 8);
    const sellerCenterWaiting = noticeAudit.some(item => item.status === 'waiting_staff' && !item.resolvedAt);
    const labelReview = (data.labelFiles || []).some(label => ['recovery_pending','uncertain','needs_review'].includes(label.driveUploadState) || label.driveStatus === 'recovery_pending');
    const livePreviewReady=data.integrations?.sellerCenterPreview?.ready===true;
    const orderTypes = ['automation_order_sync_demo','order_sync'];
    const shippingTypes = ['label_create_demo','package_confirm_demo'];
    const inboxTypes = ['automation_inbox_sync_demo','inbox_sync','inbox_reply_demo'];
    const listingTypes = ['listing_publish_demo'];
    const orderRun = lastWorkflowRun(data, orderTypes) || noticeAudit[0], shippingRun = lastWorkflowRun(data, shippingTypes), inboxRun = lastWorkflowRun(data, inboxTypes), listingRun = lastWorkflowRun(data, listingTypes);
    const orderPreviewState=automationPreviewState(orderRun,data),inboxPreviewState=automationPreviewState(inboxRun,data);
    const ordersStatus = sellerCenterWaiting || orderPreviewState==='pending' ? 'waiting_staff' : orderPreviewState==='needs_reconciliation' ? 'needs_reconciliation' : workflowStatus(data, orderTypes, shops.length > 0, reviewActions.some(action => ['order-import','label-upload'].includes(action.type) && ['uncertain','needs_review'].includes(action.status)));
    const shippingStatus = workflowStatus(data, shippingTypes, shops.length > 0, labelReview || reviewActions.some(action => ['label-create','package-confirm'].includes(action.type) && ['uncertain','needs_review'].includes(action.status)));
    const inboxStatus = inboxPreviewState==='pending' ? 'waiting_staff' : inboxPreviewState==='needs_reconciliation' ? 'needs_reconciliation' : workflowStatus(data, inboxTypes, shops.length > 0, reviewActions.some(action => action.type === 'reply' && ['uncertain','needs_review'].includes(action.status)));
    const listingStatus = workflowStatus(data, listingTypes, (data.products || []).length > 0, reviewActions.some(action => action.type === 'listing-publish' && ['uncertain','needs_review'].includes(action.status)));
    const statusPill = status => `<span class="automation-state ${status}">${esc(automationStatusLabels[status] || status)}</span>`;
    const profileOptions = profiles.map(profile => `<option value="${esc(profile.id)}" ${profile.id === automationProfileId ? 'selected' : ''}>${esc(profile.name || profile.id)} · ${esc(profile.id)}</option>`).join('');
    const selectedMapText = selectedProfile ? `${selectedProfile.name || selectedProfile.id} → ${shop?.name} · ${shop?.market}` : 'Chưa có Profile AdsPower được map đúng shop/market.';
    const card = ({title,description,status,run,body,footer=''}) => `<article class="automation-card"><div class="automation-card-head"><div><span class="eyebrow">LOCAL SIMULATOR</span><h3>${title}</h3></div>${statusPill(status)}</div><p>${description}</p>${body}${automationPreviewPanel(run,data)}<div class="automation-last-run"><strong>Lần chạy gần nhất</strong><span>${esc(automationRunDetails(run))}</span></div>${footer}</article>`;
    const shopSelect = `<label class="ops-field"><span>Shop đích</span><select id="automation-shop"><option value="">Chọn shop</option>${shops.map(item => `<option value="${esc(item.id)}" ${item.id === automationShopId ? 'selected' : ''}>${esc(item.name)} · ${esc(item.market)}</option>`).join('')}</select></label>`;
    const profileSelect = `<label class="ops-field"><span>Profile đã map</span><select id="automation-profile"><option value="">Chọn Profile AdsPower</option>${profileOptions}</select></label>`;
    const ready = Boolean(shop && selectedProfile);
    const capabilityRows = (data.integrations?.sellerCenterCapabilities || []).map(item => `<tr><td>${esc(item.label)}</td><td>${esc(item.scope)}</td><td>${item.scopeDeclared?'Đã khai báo trong ShopFlow':'Chưa khai báo trong ShopFlow'}</td><td>${esc(item.statusLabel)}</td></tr>`).join('');
    const googleState=data.integrations?.google||{};
    const googleMissing=(googleState.missingConfiguration||[]).join(', ');
    return `<div class="automation-workspace">${dailyPanel}
      <section class="automation-banner"><div><p class="eyebrow">TRUNG TÂM WORKFLOW</p><h2>Automation Center · TikTok Shop</h2><p>Đơn, Inbox, Label/kiện và listing hiện chạy ở simulator/local. Profile được chọn chỉ xác nhận mapping tại đây; simulator dùng phiên giả lập, không mở Profile AdsPower thật.</p></div><div class="ops-locked ${livePreviewReady?'automation-live-enabled':''}"><span>LIVE READ PREVIEW</span><strong>${livePreviewReady?'Chỉ đọc đã bật':'Đang khóa'}</strong><small>${livePreviewReady?'Phạm vi được cấu hình: đọc preview đơn và đóng thông báo thông tin allowlist. Ghi vẫn bị khóa.':(data.integrations?.sellerCenterPreview?.reasons||['Chưa khai báo tham chiếu, phạm vi và hostname cho live preview.']).join(' ')}</small></div></section>
      <details class="automation-advanced"><summary>Cấu hình và công cụ riêng · mở khi cần</summary><div class="automation-advanced-content"><section class="panel automation-target"><div class="automation-target-head"><div><h3>Đích workflow</h3><p>Chạy từng shop trong hàng đợi tuần tự. Nhiều Profile không chạy đồng thời.</p></div><span class="pill ${ready ? 'green' : 'amber'}">${ready ? 'Mapping khớp' : 'Cần cấu hình mapping'}</span></div><div class="automation-target-grid">${shopSelect}${profileSelect}<div class="automation-map-note">${esc(selectedMapText)}</div></div><p class="automation-approval-note">Chủ shop cho biết đã có chấp thuận rộng, nhưng ShopFlow chưa thấy tài liệu hoặc mã tham chiếu để kiểm tra phạm vi từng thao tác. Chưa coi đây là bằng chứng cho mọi hành động live. Hostname/trang Seller Center thật cũng chưa xác minh; chỉ bật workflow khi có phạm vi bằng văn bản phù hợp và kiểm tra kỹ thuật đạt.</p></section>
      <section class="panel"><div class="automation-controls"><button class="btn" data-ops-action="inspect-hostnames" ${ready?'':'disabled'}>Đọc hostname Profile đã mở</button><a class="btn" href="#ops">Mở kiểm tra AdsPower API / Refresh Profile</a><a class="btn" href="#orders">Mở chẩn đoán CDP / Seller Center chỉ đọc</a><a class="btn" href="#settings">Mở kiểm tra Google Sheets / Drive chỉ đọc</a></div><p class="automation-map-note">${hostnameInspection&&hostnameInspection.profileId===automationProfileId&&hostnameInspection.shopId===automationShopId?`AdsPower API: ${esc(hostnameInspection.adsPowerApi)} · Profile: ${esc(hostnameInspection.profileOpen)} · CDP endpoint: ${esc(hostnameInspection.cdpEndpoint)} · Browser: ${esc(hostnameInspection.browserConnection)} · Hostname HTTPS: ${hostnameInspection.hostnames?.length?hostnameInspection.hostnames.map(esc).join(', '):'chưa đọc được'}${hostnameInspection.errorCode?` · Lỗi: ${esc(hostnameInspection.errorCode)}`:''}. Tab Seller Center và shop trên trang chưa xác minh; không tự thêm hostname vào allowlist.`:'Chọn Shop và Profile đã map để đọc hostname từ tab qua CDP. Kết quả không tự bật live gate.'}</p></section>
      <section class="panel"><div class="panel-head"><div><h2 class="panel-title">Kết nối Google backend</h2><p class="panel-caption">${googleState.connected?'OAuth đã kết nối; chạy kiểm tra chỉ đọc để xác minh từng tab và folder.':'OAuth chưa kết nối. Điền cấu hình trên máy local, rồi kết nối tài khoản Google trong Cài đặt.'}</p></div></div><p>${googleMissing?`Thiếu cấu hình: ${esc(googleMissing)}`:'Không thiếu biến cấu hình bắt buộc đã biết; vẫn cần kiểm tra quyền đọc thực tế.'}</p></section>
      <section class="automation-grid">
        ${card({title:'Đơn hàng',description:'Đọc tất cả trang đơn trong simulator, ghép line item, kiểm tra chống trùng và dựng preview theo cột Sheet. Không gọi Seller Center thật.',status:ordersStatus,run:orderRun,body:`<div class="automation-controls"><label class="ops-field"><span>Lọc trạng thái</span><select id="automation-order-status"><option value="" ${automationOrderStatus===''?'selected':''}>Tất cả</option><option value="awaiting_shipment" ${automationOrderStatus==='awaiting_shipment'?'selected':''}>Chờ giao</option><option value="in_transit" ${automationOrderStatus==='in_transit'?'selected':''}>Đang vận chuyển</option><option value="delivered" ${automationOrderStatus==='delivered'?'selected':''}>Đã giao</option><option value="cancelled" ${automationOrderStatus==='cancelled'?'selected':''}>Đã hủy</option></select></label><label class="ops-field"><span>Số dòng mỗi trang</span><input id="automation-count" type="number" min="1" max="50" value="${Math.min(50,automationCount)}"></label><button class="btn btn-primary" data-ops-action="orders-dry-run" ${ready?'':'disabled'}>Dry-run đồng bộ → Sheet</button><button class="btn" data-ops-action="automation-run" data-workflow="orders" ${ready?'':'disabled'}>Preview workflow demo</button><a class="btn" href="#orders">Mở Đơn hàng / import file</a></div>${renderOrderDryRun(orderDryRunResult)}`,footer:'<small>Dry-run đọc mọi trang của simulator; page size chỉ ảnh hưởng số đơn mỗi lượt đọc. Không lưu, không ghi Sheet, không mở Profile AdsPower.</small>'})}
        ${card({title:'Giao hàng và Label',description:'Quan hệ nhiều Order ID trong một kiện, tracking và Label hỗ trợ trong simulator/local. Label thật chỉ nhân viên tải lên; Drive cần preview và xác nhận riêng.',status:shippingStatus,run:shippingRun,body:'<div class="automation-controls"><a class="btn btn-primary" href="#orders">Mở kiện, tracking và Label</a><span class="ops-help">Mua Label và xác nhận giao hàng thật đang khóa.</span></div>',footer:'<small>Trạng thái cần đối chiếu được giữ lại; không tự tạo bản Label thứ hai.</small>'})}
        ${card({title:'Tin nhắn',description:'Đọc/soạn trong simulator, đánh dấu hội thoại cần trả lời. Chỉ gửi phản hồi demo sau khi nhân viên duyệt nội dung và xác nhận shop.',status:inboxStatus,run:inboxRun,body:`<div class="automation-controls"><label class="ops-field"><span>Phạm vi Inbox</span><select id="automation-inbox-filter"><option value="all" ${automationInboxFilter==='all'?'selected':''}>Tất cả</option><option value="unread" ${automationInboxFilter==='unread'?'selected':''}>Chưa đọc</option><option value="needs_reply" ${automationInboxFilter==='needs_reply'?'selected':''}>Cần trả lời</option></select></label><label class="ops-field"><span>Số hội thoại tối đa</span><input id="automation-inbox-count" type="number" min="1" max="100" value="${automationCount}"></label><button class="btn btn-primary" data-ops-action="automation-run" data-workflow="inbox" ${ready?'':'disabled'}>Chạy đọc simulator</button><a class="btn" href="#messages">Mở Inbox</a></div>`,footer:'<small>Không đọc hoặc gửi tin nhắn Seller Center thật.</small>'})}
        ${card({title:'Sản phẩm / listing',description:'Chuẩn bị listing trong ShopFlow và dùng simulator sau khi nhân viên duyệt title, ảnh, biến thể, SKU và shop đích.',status:listingStatus,run:listingRun,body:'<div class="automation-controls"><a class="btn btn-primary" href="#products">Mở chuẩn bị và duyệt listing</a></div>',footer:'<small>Đăng listing thật, giá và tồn kho đang khóa.</small>'})}
        ${card({title:'Mục khác của Seller Center',description:'Chưa khảo sát menu trên Profile Seller Center thật nên chưa có selector và worker RPA cho các mục này.',status:'not_configured',run:null,body:'<div class="automation-controls"><button class="btn" disabled>Chưa có worker RPA</button></div>',footer:'<small>Không suy đoán menu hay bấm thao tác chưa được triển khai.</small>'})}
      </section>
      <section class="panel"><div class="panel-head"><div><h2 class="panel-title">RPA Seller Center qua AdsPower</h2><p class="panel-caption">Bảng này mô tả phần RPA trong ShopFlow, không phải trạng thái TikTok API hay trang cấp quyền của TikTok. Scope bên dưới là cấu hình nội bộ; quyền đã cấp không tự tạo selector hoặc worker cho từng thao tác.</p></div></div><div class="table-wrap"><table class="data-table"><thead><tr><th>Thao tác trên giao diện</th><th>Scope RPA nội bộ</th><th>Khai báo trong ShopFlow</th><th>Trạng thái RPA</th></tr></thead><tbody>${capabilityRows}</tbody></table></div></section>
      <section class="automation-footer"><strong>Giới hạn an toàn</strong><span>Thông báo CAPTCHA, đăng nhập, xác minh người, chính sách hoặc hành động có tác động sẽ dừng ở <b>Chờ nhân viên</b>. Chỉ thông báo thông tin đã allowlist với nút đóng chính xác mới được bỏ qua. Không có stealth, né phát hiện hoặc tự gửi/đăng/mua/xác nhận thật.</span></section>
      <section class="panel automation-log"><div class="panel-head"><div><h2 class="panel-title">Nhật ký thông báo Seller Center</h2><p class="panel-caption">Chỉ lưu loại thông báo, hành động, Profile/shop, thời gian và mã job; không lưu nội dung thông báo hay dữ liệu khách hàng.</p></div></div>${noticeAudit.length?`<div class="automation-log-list">${noticeAudit.map(item=>`<div><time>${esc(new Date(item.at).toLocaleString('vi-VN'))}</time><strong>${esc(item.category || 'Thông tin')}</strong><span>${esc(item.notificationAction || '')}</span><small>${esc(item.shopId || '')} · ${esc(item.profileId || '')} · ${esc(item.idempotencyKey || '')}</small></div>`).join('')}</div>`:'<p class="automation-log-empty">Chưa có thông báo live được xử lý; live gate hiện đang khóa.</p>'}</section></div></details>
    </div>`;
  }
  function render(data) {
    if (!data?.adsPower) return '<section class="panel ops-panel"><p>Đang tải...</p></section>';
    window.__shopflowData=data;
    if (profilesSnapshot && profilesSnapshot._mode !== data.adsPower.mode) { profilesSnapshot=null; selectedProfileIds.clear(); }
    const mode=data.adsPower.mode||'manual';
    const local=data.integrations?.sellerCenterLocalReadTest;
    const target=local?.enabled && currentProfiles(data).find(item=>selectedProfileIds.has(item.id)&&item.platform==='TikTok Shop'&&data.shops.some(shop=>shop.id===item.shopId&&shop.state!=='removed'&&String(shop.market).toUpperCase()===String(item.region).toUpperCase())) || local?.enabled && currentProfiles(data).find(item=>item.id===local.profileId && item.shopId===local.shopId);
    return `<div class="ops-workspace"><div class="ops-hero"><div><p class="eyebrow">PROFILE ADSPOWER</p><h2>Chọn Profile, giao việc, theo dõi kết quả</h2><p>${mode==='manual'?'Chế độ thủ công chỉ tạo job chờ người; bạn tự mở Profile.':'Chế độ AdsPower API có thể mở cửa sổ Profile.'} Chọn loại việc để giao; app chỉ tự đọc/đồng bộ đơn khi luồng RPA riêng sẵn sàng.</p></div><div class="ops-locked"><span>RPA SELLER CENTER</span>${target?`<strong>Đã bật đọc đơn · ${esc(target.name||target.id)}</strong><small>${local.googleOrderWritesEnabled?"Kiểm tra điều kiện ghi Sheet trước khi đồng bộ.":"Ghi Sheet đang khóa."}</small><button class="btn" data-ops-action="run-local-rpa-test" data-profile-id="${esc(target.id)}">Đọc thử trang Orders</button>`:"<strong>Chưa sẵn sàng</strong><small>Kiểm tra cấu hình đọc đơn và liên kết shop.</small>"}</div></div><div class="ops-flow-guide"><div><b>1</b><span><strong>Chọn Profile</strong><small>Tick Profile và kiểm tra đúng Shop.</small></span></div><div><b>2</b><span><strong>Chọn việc</strong><small>${mode==='manual'?'Tạo job chờ người; tự mở Profile.':'Mở Profile; job chờ người.'}</small></span></div><div><b>3</b><span><strong>Xác nhận kết thúc</strong><small>Chờ nhân viên chưa xong; Hoàn tất mới là xong.</small></span></div></div>${renderProfiles(data)}${renderJobs(data)}${renderImport(data)}
      <section class="ops-footnote"><strong>Trạng thái kết nối:</strong> ${mode==='manual'?'Chế độ thủ công · AdsPower Local API không được gọi.':'AdsPower Local API được chọn để liệt kê/mở/đóng profile.'} <span>Đọc thử trang Orders không ghi dữ liệu vào Sheet.</span></section></div>`;
  }
  const readFileBase64 = file => new Promise((resolve,reject) => {
    const reader=new FileReader();
    reader.onerror=()=>reject(new Error('Không đọc được file.'));
    reader.onload=()=>{const bytes=new Uint8Array(reader.result);let binary='';for(let start=0;start<bytes.length;start+=0x8000)binary+=String.fromCharCode(...bytes.subarray(start,start+0x8000));resolve(btoa(binary));};
    reader.readAsArrayBuffer(file);
  });
  const getMapping = () => Object.fromEntries([...document.querySelectorAll('[data-import-field]')].map(select=>[select.dataset.importField,select.value]).filter(([,value])=>value));
  const downloadCsv = async () => {
    const response=await fetch('/api/jobs/export-pending',{method:'POST',headers:{'content-type':'application/json'},body:'{}'});
    if(!response.ok)throw new Error('Không xuất được hàng đợi.');
    const blob=await response.blob(),link=document.createElement('a');link.href=URL.createObjectURL(blob);link.download='shopflow-pending.csv';document.body.append(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(link.href),5000);
  };
  document.addEventListener('click', async event => {
    const button=event.target.closest('[data-ops-action]');if(!button)return;
    const action=button.dataset.opsAction;
    try {
      if(action==='archive-label'){
        const box=button.closest('details'),file=box.querySelector('[type=file]').files[0],status=box.querySelector('[role=status]');
        const orderId=box.querySelector('[name=order]').value.trim(),tracking=box.querySelector('[name=tracking]').value.replace(/\s/g,'');
        if(!file||file.size>5000000||!/^\d{15,24}$/.test(orderId)||!/^\d{22}$/.test(tracking)){status.textContent='Cần mã đơn, 22 số USPS và một PDF dưới 5 MB.';return;}
        button.disabled=true;status.textContent='Đang đối chiếu với TikTok…';
        try{
          const pdf=await new Promise((resolve,reject)=>{const r=new FileReader();r.onload=()=>resolve(r.result.split(',')[1]);r.onerror=reject;r.readAsDataURL(file);});
          await api('/api/automation/existing-label',{profileId:button.dataset.profile,shopId:button.dataset.shop,orderId,tracking,pdf});
          status.textContent='Đã có '+orderId+'.pdf trên Drive. Không ghi Sheet.';
        }catch(e){status.textContent=e.message||'Chưa xác nhận lưu nhãn.';}
        finally{button.disabled=false;}
        return;
      }
      if(action==='daily-save-targets'){
        const profileIds=[...document.querySelectorAll('[data-daily-profile]:checked')].map(input=>input.value);
        if(!profileIds.length)return notify('Chọn ít nhất một Profile đã liên kết Shop.','warning');
        await api('/api/automation/daily/targets',{profileIds});refreshApp();notify(`Đã lưu ${profileIds.length} Profile cho luồng hằng ngày.`,'success');return;
      }
      if(action==='daily-run'){
        const profileIds=[...document.querySelectorAll('[data-daily-profile]:checked')].map(input=>input.value);
        if(!profileIds.length)return notify('Chọn ít nhất một Profile đã liên kết Shop.','warning');
        button.disabled=true;button.textContent='Đang chạy lượt…';
        const live=document.querySelector('.daily-ops-live-status');let pollDone=false,pollStarted=false;
        if(live)live.textContent='Đang xếp lượt vào hàng đợi…';
        const poll=(async()=>{while(!pollDone){try{const response=await fetch('/api/automation/daily/status',{headers:{accept:'application/json'}});const payload=await response.json();const latest=payload.dailyOps?.latestRun;if(latest?.status==='running'){pollStarted=true;if(live)live.textContent=latest.stage||'Đang xử lý…';}else if(pollStarted&&latest&&live){live.textContent=latest.stage||'Đang hoàn tất…';}}catch{}await new Promise(resolve=>setTimeout(resolve,650));}})();
        try{
          await api('/api/automation/daily/targets',{profileIds});
          const result=await api('/api/automation/daily/run');const run=result.run||{};
          if(live)live.textContent=run.stage||'Đã nhận kết quả.';
          refreshApp();
          showDailyReport(run);
          if(run.status==='completed')notify(`Xong: ${run.newOrderCount||0} đơn mới · Sheet ${run.sheetWritten||0} dòng · Drive ${run.labelsUploaded||0} Label.`,'success');
          else if(run.status==='partial')notify(`Đã dừng · Sheet ${run.sheetWritten||0} dòng · Drive ${run.labelsUploaded||0} nhãn · ${run.labelsPending||0} đang chờ nhãn.`,'warning');
          else notify(run.notifications?.[0]?.message||run.errorCode||'Lượt dừng, cần đối chiếu.','warning');
        }finally{pollDone=true;await poll;button.disabled=false;button.textContent='▶ Chạy lượt ngay';}
        return;
      }
      if(action==='daily-save-schedule'){
        const profileIds=[...document.querySelectorAll('[data-daily-profile]:checked')].map(input=>input.value);
        if(!profileIds.length)return notify('Chọn ít nhất một Profile trước khi lưu lịch.','warning');
        await api('/api/automation/daily/targets',{profileIds});
        const result=await api('/api/automation/daily/schedule',{enabled:document.querySelector('#daily-schedule-enabled')?.checked===true,time:document.querySelector('#daily-schedule-time')?.value||'09:00'});
        refreshApp();notify(result.schedule.enabled?`Đã lưu lịch chạy hằng ngày lúc ${result.schedule.time} (giờ Việt Nam).`:'Đã tắt lịch chạy hằng ngày.');return;
      }
      if(action==='daily-acknowledge'){
        if(!confirm('Anh đã đối chiếu kết quả trên ShopFlow, Google Sheet và Drive chưa? Xác nhận này chỉ mở khóa lượt sau; app không tự thử lại lượt cũ.'))return;
        await api('/api/automation/daily/acknowledge',{checked:true});refreshApp();notify('Đã ghi nhận đối chiếu. Anh có thể chạy lượt mới.');return;
      }
      if(action==='save-mode'){
        const result=await api('/api/adspower/config',{mode:document.querySelector('#ops-mode').value,apiBase:document.querySelector('#ops-api-base').value});
        profilesSnapshot=null;selectedProfileIds.clear();refreshMessage=result.mode==='manual'?'Đã lưu hỗ trợ thủ công; không gọi AdsPower Local API.':'Đã lưu chế độ AdsPower Local API; nhấn Refresh để kiểm tra.';refreshApp();notify(refreshMessage);return;
      }
      if(action==='refresh-profiles'){
        button.disabled=true;button.textContent='Đang làm mới…';
        try{
          const result=await api('/api/profiles/refresh');profilesSnapshot=result.profiles;profilesSnapshot._mode=window.__shopflowData?.adsPower?.mode||result.mode;refreshMessage=result.empty&&!result.profiles.length?'empty':result.error||result.message||`Đã tải ${result.profiles.length} profile${result.apiCalled?' từ AdsPower Local API':''}.`;
          selectedProfileIds=new Set([...selectedProfileIds].filter(id=>result.profiles.some(profile=>profile.id===id&&profile.available!==false)));
          refreshApp();if(result.error)notify(result.error,'error');else if(result.empty)notify('Không có profile trong AdsPower.','warning');else notify(refreshMessage);
        }catch(error){
          const response=error?.body||{};
          if(Array.isArray(response.profiles)){profilesSnapshot=response.profiles;profilesSnapshot._mode=response.mode||window.__shopflowData?.adsPower?.mode||'adspower_api';}
          refreshMessage=response.error||error?.message||'Không kết nối được AdsPower Local API.';refreshApp();notify(`Refresh AdsPower thất bại: ${refreshMessage}`,'error');
        }finally{if(button.isConnected){button.disabled=false;button.textContent='↻ Refresh';}}
        return;
      }
      if(action==='select-all'){const visibleIds=[...document.querySelectorAll('.ops-profile-row:not([hidden]) .ops-profile-check')].filter(check=>!check.disabled).map(check=>check.value);selectedProfileIds=new Set([...selectedProfileIds,...visibleIds]);refreshApp();return;}
      if(action==='clear-all'){selectedProfileIds.clear();refreshApp();return;}
      if(action==='pick-profile'){
        const profile=currentProfiles(window.__shopflowData||{}).find(item=>item.id===button.dataset.id);if(!profile)return;
        profileEditorId=profile.id;profileEditorOpen=true;selectedProfileIds.add(profile.id);refreshApp();return;
      }
      if(action==='new-profile-link'){profileEditorId='';profileEditorOpen=true;refreshApp();return;}
      if(action==='link-profile'){
        const result=await api('/api/profiles/link',{id:document.querySelector('#ops-profile-id').value,name:document.querySelector('#ops-profile-name').value,shopId:document.querySelector('#ops-profile-shop').value,platform:document.querySelector('#ops-profile-platform').value,region:document.querySelector('#ops-profile-region').value});
        refreshMessage='Đã lưu liên kết Profile → Shop → Marketplace/Region.';profileEditorId=result.profile.id;profileEditorOpen=true;if(profilesSnapshot){const i=profilesSnapshot.findIndex(item=>item.id===result.profile.id);if(i<0)profilesSnapshot.push({...result.profile,available:true,status:result.profile.manualStatus});else profilesSnapshot[i]={...profilesSnapshot[i],...result.profile};}
        profilesSnapshot=null;refreshApp();notify('Đã lưu liên kết. Profile này sẽ xuất hiện trong Cài đặt → RPA.');return;
      }
      if(action==='login-status'){await api('/api/profiles/login-status',{id:button.dataset.id,status:button.dataset.status});profilesSnapshot=null;refreshApp();return;}
      if(action==='start-jobs'){
        const ids=selected();if(!ids.length)return notify('Chọn profile trước khi Start.','warning');
        const result=await api('/api/jobs',{profileIds:ids,type:document.querySelector('#ops-job-type').value,targetSuccesses:Number(document.querySelector('#ops-target-success').value),targetRows:Number(document.querySelector('#ops-target-rows').value),skipProcessed:document.querySelector('#ops-skip-processed').checked,continueOnItemError:document.querySelector('#ops-continue-item-error').checked,continueOnProfileError:document.querySelector('#ops-continue-profile-error').checked});
        refreshApp();notify(`Đã tạo ${result.jobs.length} job chờ nhân viên.`);return;
      }
      if(action==='sync-order-job'){
        const jobId=button.dataset.id,profileId=button.dataset.profileId,shopId=button.dataset.shopId;
        const currentJob=(window.__shopflowData?.adsPower?.jobs||[]).find(item=>item.id===jobId);
        const configured=window.__shopflowData?.integrations?.sellerCenterLocalReadTest;
        if(!currentJob||currentJob.status!=='waiting_staff'||currentJob.type!=='order_check'||currentJob.profileId!==profileId||currentJob.shopId!==shopId)return notify('Job không còn chờ hoặc mapping Profile/Shop đã đổi. Tải lại trạng thái rồi kiểm tra.','warning');
        if(!configured?.enabled||!configured?.autoOrderSyncReady)return notify('RPA đọc Seller Center và Google Sheet chưa sẵn sàng.','warning');
        button.disabled=true;button.textContent='Đang đọc đơn và ghi Sheet…';
        const stopButton = document.createElement('button');
        stopButton.type = 'button';
        stopButton.className = 'btn btn-sm danger';
        stopButton.dataset.opsAction = 'stop-now';
        stopButton.dataset.id = jobId;
        stopButton.textContent = 'Dừng ngay';
        button.after(stopButton);
        const progressNode=document.createElement('p');progressNode.className='ops-inline-note';progressNode.setAttribute('role','status');progressNode.setAttribute('aria-live','polite');progressNode.textContent='Đang xếp hàng đọc Seller Center…';
        button.insertAdjacentElement('beforebegin',progressNode);
        let pollFinished=false;
        const progressPoll=(async()=>{
          while(!pollFinished){
            try{
              const response=await fetch('/api/seller-center/preview/status',{headers:{accept:'application/json'}});
              const status=await response.json();
              const active=status.queue?.active;
              progressNode.textContent=active?.profileId===profileId&&active?.shopId===shopId?`Đang chạy · ${active.stage||'đọc đơn'}`:'Đang nhận kết quả đọc và ghi Sheet…';
            }catch{progressNode.textContent='Đang chờ ShopFlow trả kết quả…';}
            await new Promise(resolve=>setTimeout(resolve,500));
          }
        })();
        try{
          const result=await api('/api/seller-center/local-orders-sync',{jobId,profileId,shopId,confirmShopMapping:true,confirmReadOnlyTest:true,maxOrders:5000,maxPages:500});
          if (result.status === 'stopped') {
            allOrdersTestStatus = '';
            refreshApp();
            return;
          }
          const scanWarning = result.preview?.scanWarning || '';
          allOrdersSyncResult=result;
          if(result.preview)allOrdersTestResult={profileId,shopId,preview:result.preview,sheetPreview:result.sheetPreview};
          const readCount=Number(result.preview?.orderCount||0),lineCount=Number(result.preview?.lineItemCount||0);
          const scannedCount=Number(result.preview?.scannedOrderCount??readCount);
          const writeCount=Number(result.sheetSync?.written||0),duplicateCount=Number(result.sheetSync?.duplicates||0);
          allOrdersTestStatus=result.jobCompleted
            ? `HOÀN TẤT JOB · quét ${scannedCount} đơn · ${readCount} Chờ gửi · ${lineCount} dòng · Sheet ghi ${writeCount}, trùng ${duplicateCount}.`
            : `CHƯA DỪNG JOB · ${result.sheetSync?.message||result.jobMessage||result.job?.closeError||'chưa xác nhận đọc hết và ghi Sheet'} `;
          progressNode.textContent=allOrdersTestStatus;
          refreshApp();
          if(result.jobCompleted)showReport(scanWarning?'Đã xử lý các đơn đọc được':'Job đồng bộ đơn đã hoàn thành',[
            ['Profile / Shop',`${currentJob.profileName||profileId} / ${window.__shopflowData?.shops?.find(item=>item.id===shopId)?.name||shopId}`],
            ['Đơn đã quét',scannedCount],['Đơn Chờ gửi đã đọc chi tiết',readCount],['Đơn mới',result.appSync?.added||0],['Google Sheet',`${writeCount} dòng đã ghi`],['Dòng trùng',duplicateCount],['Trạng thái','Hoàn thành và đã dừng']
          ],scanWarning||(Number(result.appSync?.added||0)===0?'Không có đơn mới trong lượt này.':'Đã ghi nhận đơn mới trong lượt này.'));
          notify(result.jobCompleted
            ? `Đã quét ${scannedCount} đơn, có ${readCount} đơn Chờ gửi. Sheet ghi ${writeCount} dòng và bỏ qua ${duplicateCount} dòng trùng. Job đã dừng.`
            : `Chưa báo hoàn tất job. ${result.sheetSync?.message||result.jobMessage||result.job?.closeError||'Kiểm tra trạng thái Sheet và job.'}`,
          result.jobCompleted?'success':'warning');
        }catch(error){
          const message=orderReadError(error);
          allOrdersTestStatus=`Dừng · ${message}`;progressNode.textContent=allOrdersTestStatus;notify(message,'error');refreshApp();
        }finally{pollFinished=true;stopButton.remove();await progressPoll;button.disabled=false;button.textContent='Đọc đơn → ghi Sheet → dừng job';}
        return;
      }
      const data = window.__shopflowData || {};
      const config = data.integrations?.sellerCenterLocalReadTest;
      const profile = config?.enabled ? currentProfiles(data).find(item => item.id === button.dataset.profileId && item.platform==='TikTok Shop' && data.shops?.some(shop=>shop.id===item.shopId&&shop.state!=='removed'&&String(shop.market).toUpperCase()===String(item.region).toUpperCase())) : null;
      if(action==='run-local-rpa-test'){
        if(!profile)return notify('Bài test chỉ bật cho đúng Profile và Shop đã cấu hình.','warning');
        if(typeof window.shopflowOpenLocalRpaTest!=='function')return notify('Giao diện bài test RPA chưa sẵn sàng; tải lại ShopFlow rồi thử lại.','warning');
        window.shopflowOpenLocalRpaTest(profile.id);return;
      }
      if(action==='run-local-order-detail-test'){
        const orderId=String(document.querySelector('#ops-local-order-detail-id')?.value||'').trim();
        if(!profile)return notify('Bài test chỉ bật cho đúng Profile và Shop đã cấu hình.','warning');
        if(!orderId)return notify('Nhập ID Order đang mở trong Seller Center.','warning');
        orderDetailTestResult=null;
        button.disabled=true;button.textContent='Đang mở đúng đơn…';
        try{
          const result=await api('/api/seller-center/local-order-detail-test',{profileId:profile.id,shopId:profile.shopId,orderId,confirmShopMapping:true,confirmReadOnlyTest:true,freshOrders:true});
          allOrdersTestStatus='';
          orderDetailTestResult={profileId:profile.id,shopId:profile.shopId,preview:result.preview,sheetPreview:result.sheetPreview};refreshApp();
          notify(`Đọc được ${result.preview?.lineItemCount||0} line item. Có preview Sheet; chưa ghi dữ liệu.`,'warning');
        }finally{button.disabled=false;button.textContent='Mở đơn & preview';}
        return;
      }
      if(action==='run-local-all-orders'||action==='run-local-orders-sync'){
        if(!profile)return notify('Bài test chỉ bật cho đúng Profile và Shop đã cấu hình.','warning');
        const syncToWorkspace=action==='run-local-orders-sync';
        const idleLabel=button.textContent;
        allOrdersTestResult=null;
        allOrdersSyncResult=null;
        button.disabled=true;button.textContent=syncToWorkspace?'Đang đọc và cập nhật đơn…':'Đang chạy · xem tiến độ bên trên…';
        let pollFinished=false;
        const statusNode=document.querySelector('#ops-local-all-orders-status');
        const showProgress=message=>{allOrdersTestStatus=message;if(statusNode){statusNode.hidden=false;statusNode.textContent=message;}};
        showProgress(syncToWorkspace?'Đang xếp hàng chờ cập nhật đơn…':'Đang xếp hàng chờ Profile…');
        const progressPoll=(async()=>{
          while(!pollFinished){
            try{
              const response=await fetch('/api/seller-center/preview/status',{headers:{accept:'application/json'}});
              const status=await response.json();
              const active=status.queue?.active;
              if(active?.profileId===profile.id&&active?.shopId===profile.shopId)showProgress(`Đang chạy · ${active.stage||'đang xử lý'}`);
              else if(Number(status.queue?.queuedCount)>0)showProgress(`Đang chờ hàng đợi · còn ${Number(status.queue.queuedCount)} job trước.`);
              else showProgress('Đang nhận kết quả từ Seller Center…');
            }catch{showProgress('Đang chờ ShopFlow trả trạng thái…');}
            await new Promise(resolve=>setTimeout(resolve,500));
          }
        })();
        try{
          const result=await api(syncToWorkspace?'/api/seller-center/local-orders-sync':'/api/seller-center/local-orders-sheet-preview',{profileId:profile.id,shopId:profile.shopId,status:syncToWorkspace?'awaiting_shipment':'',freshOrders:true,confirmShopMapping:true,confirmReadOnlyTest:true,maxOrders:5000,maxPages:500});
          pollFinished=true;await progressPoll;
          allOrdersTestResult={profileId:profile.id,shopId:profile.shopId,preview:result.preview,sheetPreview:result.sheetPreview};
          if(syncToWorkspace){
            allOrdersSyncResult=result;
            const added=Number(result.appSync?.added||0),updated=Number(result.appSync?.updated||0),sheet=result.sheetSync||{};
            const sheetNote=sheet.status==='written'?`Google Sheet đã ghi ${Number(sheet.written||0)} dòng.`:`Google Sheet chưa ghi: ${sheet.message||sheet.status||'gate đang tắt'}.`;
            allOrdersTestStatus=`Đã quét ${result.preview?.scannedOrderCount||0} đơn · ${result.preview?.orderCount||0} Chờ gửi · ${added} đơn mới · ${result.preview?.pagesRead||0} trang. ${sheetNote}`;
          }else {
            const issues=result.preview?.detailIssues?.length||0;
            allOrdersTestStatus=`Đã quét ${result.preview?.scannedOrderCount||0} đơn trên ${result.preview?.pagesRead||0} trang · ${result.preview?.orderCount||0} đơn có chi tiết${issues?` · ${issues} đơn cần xem lại`:''}. ${result.preview?.scanWarning||''}`;
          }
          refreshApp();
          if(syncToWorkspace){
            const added=Number(result.appSync?.added||0),updated=Number(result.appSync?.updated||0),account=`${result.shop?.name||'Shop'} · Profile ${result.profile?.name||result.profile?.id||profile.name||profile.id}`;
            const newOrderNotice=added?`Có ${added} đơn mới tại ${account}.`:`Không có đơn mới tại ${account}; đã đối chiếu ${updated} đơn.`;
            const sheetNotice=result.sheetSync?.status==='written'?` Đã ghi ${result.sheetSync.written||0} dòng vào Sheet.`:` Sheet chưa cập nhật: ${result.sheetSync?.message||'gate đang tắt'}`;
            notify(`${newOrderNotice}${sheetNotice}`,result.sheetSync?.status==='error'?'error':'warning');
          }else notify(`Đã đọc ${result.preview?.orderCount||0} đơn và tạo preview Sheet; chưa ghi dữ liệu.`,'warning');
        }catch(error){
          pollFinished=true;await progressPoll;
          const message=orderReadError(error);
          showProgress(`Dừng · ${message}`);
          notify(message,'error');
        }
        finally{button.disabled=false;button.textContent=idleLabel;}
        return;
      }
      if(action==='record'||action==='record-skip'){
        const job=(window.__shopflowData?.adsPower?.jobs||[]).find(item=>item.id===button.dataset.id);
        const shopVerified=job?.shopVerification==='confirmed'||document.querySelector(`#ops-shop-verified-${CSS.escape(button.dataset.id)}`)?.checked===true;
        if(!shopVerified)return notify('Xác nhận Seller Center đang mở đúng shop trước.','warning');
        if(!document.querySelector(`#ops-verified-${CSS.escape(button.dataset.id)}`)?.checked)return notify('Xác nhận đã kiểm tra kết quả trên trình duyệt trước.','warning');
        const outcome=button.dataset.outcome||'success';await api(`/api/jobs/${encodeURIComponent(button.dataset.id)}/record`,{verified:true,shopVerified,outcome,alreadyProcessed:action==='record-skip'});refreshApp();return;
      }
      if(action==='shop-mismatch'){await api(`/api/jobs/${encodeURIComponent(button.dataset.id)}/shop-mismatch`);refreshApp();notify('Đã dừng job vì shop không khớp mapping.','warning');return;}
      if(action==='pause'){await api(`/api/jobs/${encodeURIComponent(button.dataset.id)}/pause`);refreshApp();return;}
      if(action==='stop-now'){
        button.disabled = true;
        try {
          const {job} = await api('/api/jobs/' + encodeURIComponent(button.dataset.id) + '/stop', {immediate:true});
          refreshApp();
          notify(job.status === 'stopped' ? 'Đã dừng job. Có thể chọn lại Profile.' : 'Đã cập nhật trạng thái job.');
        } finally { button.disabled = false; }
        return;
      }
      if(action==='stop'){await api(`/api/jobs/${encodeURIComponent(button.dataset.id)}/stop`);refreshApp();return;}
      if(action==='stop-run'){const result=await api(`/api/runs/${encodeURIComponent(button.dataset.runId)}/stop`);refreshApp();notify(result.complete?'Đã dừng lượt chạy an toàn.':`Đang chờ thao tác profile hoàn tất (${result.pending?.length||1} job còn cần xử lý).`,result.complete?'':'warning');return;}
      if(action==='retry'){await api(`/api/jobs/${encodeURIComponent(button.dataset.id)}/retry`);refreshApp();return;}
      if(action==='export-pending'){await downloadCsv();notify('Đã xuất hàng đợi và kết quả đã xác minh thành CSV local.');return;}
      if(action==='inspect-hostnames'){
        if(!automationShopId||!automationProfileId)return notify('Chọn Shop và Profile đã map trước.','warning');
        button.disabled=true;button.textContent='Đang đọc hostname…';
        try{hostnameInspection=await api('/api/adspower/browser/hostnames',{shopId:automationShopId,profileId:automationProfileId});refreshApp();notify(hostnameInspection.browserConnection==='connected'?'Đã đọc hostname các tab. Hãy đối chiếu tab Seller Center và shop.':'Chưa kết nối được CDP của Profile đã chọn.','warning');}
        finally{button.disabled=false;button.textContent='Đọc hostname Profile đã mở';}
        return;
      }
      if(action==='orders-dry-run'){
        const pageSize=Number(document.querySelector('#automation-count')?.value||20);
        if(!automationShopId||!automationProfileId)return notify('Chọn Shop và Profile đã map trước khi chạy dry-run.','warning');
        if(!Number.isInteger(pageSize)||pageSize<1||pageSize>50)return notify('Số dòng mỗi trang phải từ 1 đến 50.','warning');
        button.disabled=true;button.textContent='Đang dựng preview…';
        try{
          orderDryRunResult=await api('/api/automation/orders/dry-run',{shopId:automationShopId,profileId:automationProfileId,status:automationOrderStatus,pageSize});
          refreshApp();notify(`Dry-run xong: ${orderDryRunResult.ordersRead} đơn, ${orderDryRunResult.lineItemsRead} dòng hàng. Chưa ghi dữ liệu.`,'warning');
        }finally{button.disabled=false;button.textContent='Dry-run đồng bộ → Sheet';}
        return;
      }
      if(action==='automation-run'){
        const workflow=button.dataset.workflow;
        const countInput=document.querySelector(workflow==='orders'?'#automation-count':'#automation-inbox-count');
        const targetCount=Number(countInput?.value||automationCount);
        if(!automationShopId||!automationProfileId)return notify('Chọn shop và Profile đã map trước khi chạy simulator.','warning');
        if(!Number.isInteger(targetCount)||targetCount<1||targetCount>100)return notify('Số lượng mục phải từ 1 đến 100.','warning');
        const body={workflow,shopId:automationShopId,profileId:automationProfileId,targetCount,status:automationOrderStatus,inboxFilter:automationInboxFilter};
        const result=await api('/api/automation/demo/run',body);
        window.dispatchEvent(new CustomEvent('shopflow:automation-run',{detail:{runId:result.run.id,shopId:automationShopId,successMessage:'Automation Center simulator đã hoàn tất.'}}));
        notify('Đã xếp workflow local simulator vào hàng đợi tuần tự.','warning');return;
      }
      if(action==='automation-confirm'){
        const previewId=button.dataset.previewId||'',idempotencyKey=button.dataset.idempotency||'',shopId=button.dataset.shopId||'',profileId=button.dataset.profileId||'';
        const run=(window.__shopflowData?.demoRuns||[]).find(item=>item.results?.some(result=>result.result?.previewId===previewId));
        const preview=run?.results?.find(item=>item.result?.previewId===previewId)?.result;
        if(!preview)return notify('Không còn preview tương ứng; hãy chạy đọc simulator lại.','warning');
        const shopName=(window.__shopflowData?.shops||[]).find(item=>item.id===shopId)?.name||shopId;
        if(!confirm(`Xác nhận lưu ${preview.read} mục ${preview.workflow==='orders'?'đơn':'hội thoại'} của shop ${shopName} vào ShopFlow? Chỉ lưu dữ liệu local simulator; chưa ghi Sheet/Drive.`))return;
        const result=await api('/api/automation/demo/confirm',{previewId,idempotencyKey,shopId,profileId,confirm:true});
        refreshApp();notify(result.duplicate?'Preview này đã được xác nhận trước đó.':'Đã lưu preview local vào ShopFlow.');return;
      }
      if(action==='inspect-order-file'){
        const file=document.querySelector('#ops-order-file').files[0];if(!file)return notify('Chọn file đơn trước.','warning');
        const contentBase64=await readFileBase64(file);inspectedFile=await api('/api/orders/import/inspect',{filename:file.name,contentBase64});mappedPreview=null;refreshApp();notify(`Đã đọc ${inspectedFile.headers.length} header và ${inspectedFile.rowCount} dòng.`);return;
      }
      if(action==='preview-import'){
        if(!inspectedFile)return notify('Đọc header file trước.','warning');
        mappedPreview=await api('/api/orders/import/preview',{previewId:inspectedFile.previewId,shopId:document.querySelector('#ops-import-shop').value,mapping:getMapping(),confirmFallbackKey:document.querySelector('#ops-fallback-key').checked});
        refreshApp();notify(`Preview: ${mappedPreview.newRows} dòng mới, ${mappedPreview.duplicateRows} dòng trùng.`);return;
      }
      if(action==='confirm-import'){
        if(!document.querySelector('#ops-confirm-import')?.checked)return notify('Xác nhận số dòng và mapping trước khi ghi.','warning');
        const result=await api('/api/orders/import/confirm',{previewId:mappedPreview.previewId,confirm:true});inspectedFile=null;mappedPreview=null;refreshApp();notify(`Đã import ${result.import.importedRows} dòng; bỏ qua ${result.import.duplicateRows} dòng trùng.`);return;
      }
      if(action==='save-label'){
        const orderKey=document.querySelector('#ops-label-order').value,selectedOption=document.querySelector('#ops-label-order option:checked'),shopId=selectedOption?.dataset.shopId||'',file=document.querySelector('#ops-label-file').files[0];
        const orderId=selectedOption?.dataset.orderId||'';
        if(!orderKey||!orderId||!shopId||!file)return notify('Chọn đơn và file Label đã xuất.','warning');
        if(!/\.(pdf|png|jpe?g)$/i.test(file.name))return notify('Chọn file PDF, PNG hoặc JPEG.','warning');
        if(!file.size||file.size>20_000_000)return notify('File phải lớn hơn 0 và không vượt quá 20 MB.','warning');
        const tracking=document.querySelector('#ops-label-tracking').value,confirmTracking=document.querySelector('#ops-confirm-tracking').checked;
        const idleLabel=button.textContent;button.disabled=true;button.textContent='Đang tải lên Drive…';
        try{
          const saved=await api('/api/labels/manual',{orderKey,orderId,shopId,tracking,confirmTracking,filename:file.name,contentBase64:await readFileBase64(file)});
          const preview=await api('/api/drive/labels/preview',{labelId:saved.label.id});
          if(!preview.canUpload){refreshApp();notify(`Label Order ${orderId} chưa tải lên: ${preview.blockedReason||'cần kiểm tra file trùng hoặc quyền Drive'}.`,'warning');return;}
          const uploaded=await api('/api/drive/labels/upload',{previewId:preview.previewId,confirm:true});refreshApp();notify(`${preview.alreadyUploaded?'Đã khôi phục liên kết':'Đã tải lên'} Label Order ${orderId} lên Drive: ${uploaded.label.driveUrl}`);return;
        }catch(error){refreshApp();notify(`Label Order ${orderId} chưa tải lên Drive: ${error.message}`,'warning');return;}
        finally{button.disabled=false;button.textContent=idleLabel;}
      }
    } catch(error) { notify(error.message,'error'); }
  });
  document.addEventListener('change', event => {
    const target=event.target;
    if(target.matches('.ops-profile-check')){if(target.checked){selectedProfileIds.add(target.value);profileEditorId=target.value;profileEditorOpen=true;}else selectedProfileIds.delete(target.value);refreshApp();}
    if(target.id==='ops-profile-shop'){
      const shop=window.__shopflowData?.shops?.find(item=>item.id===target.value);
      if(shop){document.querySelector('#ops-profile-region').value=String(shop.market||'').trim().toUpperCase();document.querySelector('#ops-profile-platform').value='TikTok Shop';}
    }
      if(target.id==='ops-job-type'){selectedTaskType=target.value;const explainer=document.querySelector('#ops-task-explainer span');if(explainer)explainer.textContent=taskDescriptions[target.value]||'Tạo job chờ nhân viên.';}
    if(target.id==='automation-shop'){automationShopId=target.value;automationProfileId='';hostnameInspection=null;orderDryRunResult=null;refreshApp();}
    if(target.id==='automation-profile'){automationProfileId=target.value;hostnameInspection=null;orderDryRunResult=null;refreshApp();}
    if(target.id==='automation-order-status'){automationOrderStatus=target.value;orderDryRunResult=null;}
    if(target.id==='automation-inbox-filter')automationInboxFilter=target.value;
    if(target.id==='ops-label-order'){
      const order=(window.__shopflowData?.orders||[]).find(item=>item.id===target.value);
      document.querySelector('#ops-label-tracking').value=order?.tracking||'';document.querySelector('#ops-confirm-tracking').checked=false;
    }
  });
  document.addEventListener('input', event => {
    if(event.target.id==='ops-profile-search'){
      profileSearch=event.target.value.trim().toLowerCase();
      const rows=[...document.querySelectorAll('.ops-profile-row')];
      let visible=0;
      for(const row of rows){row.hidden=Boolean(profileSearch&&!row.dataset.profileSearch.includes(profileSearch));if(!row.hidden)visible++;}
      const count=document.querySelector('.ops-visible-count');if(count)count.textContent=`Đang hiện ${visible}/${rows.length} · đã chọn ${selectedProfileIds.size}`;
    }
    if(event.target.matches('[data-import-field]'))mappedPreview=null;
  });
  document.addEventListener('toggle', event => { if(event.target.id==='ops-link-details'&&event.target.isConnected)profileEditorOpen=event.target.open; }, true);
  window.ShopFlowOps={render,renderAutomationCenter,showDailyReport,observeDailyRun,setData(data){window.__shopflowData=data;}};
})();
