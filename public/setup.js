/* Credentials are submitted once to the local backend and never stored in browser storage. */
window.ShopFlowSetup = (() => {
  let saving = false;
  let checkingAdsPower = false;
  let adsPowerFeedback = '';
  const e = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const field = (name, title, value = '', extra = '') => `<label class="setup-field"><span>${e(title)}</span><input name="${name}" value="${e(value)}" ${extra}></label>`;
  function render(data, config) {
    if (!config) return '<div class="notice-box">Chưa tải được cấu hình. Bấm làm mới để thử lại.</div>';
    const g = config.google, s = config.sheets, r = config.rpa;
    const a = config.adspower || {apiBase:data.adsPower?.apiBase || 'http://local.adspower.net:50325',apiKeySaved:r.apiKeySaved};
    const profiles = (data.adsPower?.profiles || []).filter(p => p.platform === 'TikTok Shop' && data.shops.some(shop => shop.id === p.shopId && shop.state !== 'removed' && String(shop.market).toUpperCase() === String(p.region).toUpperCase()));
    const unlinkedShops = data.shops.filter(shop=>shop.state!=='removed'&&!profiles.some(p=>p.shopId===shop.id));
    return `<section class="panel setup-wizard"><div class="panel-head"><div><h2 class="panel-title">Thiết lập kết nối</h2><p class="panel-caption">Cấu hình được lưu trên máy này.</p></div></div>
    <div class="setup-grid"><form class="setup-card" data-setup-section="google" autocomplete="off"><h3>1. Key Google</h3><p>Dùng OAuth Client loại Web application từ Google Cloud.</p>
      ${field('clientId','Google Client ID',g.clientId,'placeholder="…apps.googleusercontent.com" spellcheck="false"')}
      ${field('clientSecret',g.secretSaved?'Client Secret · đã lưu, để trống để giữ nguyên':'Google Client Secret','','type="password" autocomplete="new-password" placeholder="'+(g.secretSaved?'Đã lưu · chỉ nhập khi thay key':'Dán Client Secret')+'"')}
      <p class="setup-help">Khóa mã hóa: ${g.encryptionReady?'đã có · giữ nguyên':'app tự tạo khi lưu'}. Secret đã lưu không được trả về giao diện.</p>
      <label class="setup-field"><span>Redirect URI cần khai báo trong Google Cloud</span><input readonly value="${e(g.redirectUri)}" aria-label="Redirect URI Google"></label>
      <button class="btn btn-primary" type="submit">Lưu key Google</button>
      <button class="btn" type="button" data-action="google-connect" ${data.integrations?.google?.credentials?'':'disabled'}>Kết nối Google</button><div class="setup-feedback" role="status"></div>
    </form>
    <form class="setup-card" data-setup-section="sheets"><h3>2. Sheet và thư mục Label</h3><p>Tài khoản Google kết nối cần có quyền sửa Sheet và thêm tệp vào thư mục.</p>
      ${field('ordersUrl','Link Google Sheet đơn hàng',s.ordersUrl,'placeholder="https://docs.google.com/spreadsheets/d/…"')}
      <div class="setup-two">${field('orderTab','Tab đơn hàng',s.orderTab)}${field('skuTab','Tab SKU',s.skuTab)}</div>
      ${field('folderUrl','Link thư mục Drive chứa Label',s.folderUrl,'placeholder="https://drive.google.com/drive/folders/…"')}
      <details><summary>Sheet ý tưởng · tùy chọn</summary>${field('ideasUrl','Link Sheet ý tưởng',s.ideasUrl)}<div class="setup-two">${field('ideaTab','Tab ý tưởng',s.ideaTab)}${field('criteriaTab','Tab tiêu chí',s.criteriaTab)}</div></details>
      <p class="setup-help">Ghi đơn mới vào Sheet luôn bật sau khi kết nối và kiểm tra đúng bảng/tab.</p>
      <p class="setup-help">Sau khi lưu: Kết nối Google → Cấp quyền thư mục Label → Kiểm tra kết nối → Đọc header đã xác minh.</p>
      <button class="btn btn-primary" type="submit">Lưu Sheet và Drive</button>
      <div class="settings-actions"><button class="btn" type="button" data-action="google-pick-folder" ${data.integrations?.google?.connected?'':'disabled'}>Cấp quyền thư mục Label</button><button class="btn" type="button" data-action="google-check" ${data.integrations?.google?.connected?'':'disabled'}>Kiểm tra kết nối</button><button class="btn" type="button" data-action="read-headers" ${data.integrations?.google?.connected?'':'disabled'}>Đọc header Sheet</button></div><div class="setup-feedback" role="status"></div>
    </form>
    <form class="setup-card setup-wide" data-setup-section="adspower" autocomplete="off">
      <h3>3. AdsPower Local API</h3><p>Sao chép địa chỉ từ AdsPower → API &amp; MCP. Nhập key nếu AdsPower bật Xác minh API.</p>
      <div class="setup-two">
        ${field('apiBase','Địa chỉ Local API',a.apiBase,'placeholder="http://local.adspower.net:50325" spellcheck="false" required')}
        ${field('apiKey','API key AdsPower','','type="password" autocomplete="new-password" placeholder="'+(a.apiKeySaved?'Đã có key · để trống để giữ':'Dán key AdsPower nếu được yêu cầu')+'"')}
      </div>
      <button class="btn btn-primary" type="submit">Lưu AdsPower</button>
      <button class="btn" type="button" data-setup-check-adspower>Kiểm tra API</button>
      <div class="setup-feedback setup-api-feedback" role="status" aria-live="polite">${e(adsPowerFeedback)}</div>
    </form>
    <form class="setup-card setup-wide" data-setup-section="rpa" autocomplete="off"><h3>4. RPA</h3><p>Chọn profile đã liên kết shop trong <a href="#ops">Profile & hàng đợi</a>. App tự lấy Shop ID và thị trường.</p>
      ${unlinkedShops.length?`<p class="setup-help">Shop đã thêm nhưng chưa liên kết profile: <strong>${unlinkedShops.map(shop=>e(shop.name)).join(', ')}</strong>. <a href="#ops">Liên kết profile AdsPower</a> để chọn chạy.</p>`:''}
      <div class="setup-two"><label class="setup-field"><span>Profile → Shop</span><select name="profileId"><option value="">${profiles.length?'Chọn profile':'Chưa có profile liên kết · thiết lập ở Profile & hàng đợi'}</option>${profiles.map(p=>`<option value="${e(p.id)}" ${p.id===r.profileId?'selected':''}>${e(p.name||p.id)} → ${e(data.shops.find(shop=>shop.id===p.shopId)?.name)} · ${e(p.region)}</option>`).join('')}</select></label>
      ${field('host','Tên miền Seller Center',r.host,'placeholder="seller-us.tiktok.com · không kèm https://" spellcheck="false"')}</div>
      <div class="setup-check setup-toggle" role="status">● RPA và ghi Sheet luôn bật cho các shop đã liên kết, kể cả khi cài trên máy mới.</div>
      <p class="setup-help">Sau khi cấu hình đủ, vào Automation Center → Chạy lượt ngay. Lịch tự chạy chỉ hoạt động khi anh bật lịch riêng; vẫn có thể dừng job. Chưa tự mua Label.</p>
      <button class="btn btn-primary" type="submit">Lưu và áp dụng RPA</button><div class="setup-feedback" role="status"></div>
    </form></div></section>`;
  }
  document.addEventListener('submit', async event => {
    const form = event.target.closest('form[data-setup-section]');
    if (!form) return;
    event.preventDefault();
    if (saving || checkingAdsPower) return;
    const feedback = form.querySelector('.setup-feedback');
    const values = Object.fromEntries(new FormData(form));
    const button = form.querySelector('button[type="submit"]');
    saving = true; button.disabled = true;
    feedback.textContent = 'Đang lưu cấu hình trên máy…';
    try {
      const response = await fetch('/api/app/setup', { method:'POST', headers:{'content-type':'application/json'}, body:JSON.stringify({[form.dataset.setupSection]:values}) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'Không lưu được cấu hình.');
      for (const input of form.querySelectorAll('input[type="password"]')) input.value = '';
      if (form.dataset.setupSection==='adspower' && result.restartRequired===false) {
        adsPowerFeedback = 'Đã lưu AdsPower. Bấm Kiểm tra API để xác minh.';
        feedback.textContent = adsPowerFeedback;
        window.dispatchEvent(new Event('shopflow:refresh'));
        return;
      }
      feedback.textContent = 'Đã lưu. Đang áp dụng cấu hình và kết nối lại…';
      let applied = false;
      for (let attempt=0; attempt<90; attempt++) {
        await new Promise(resolve=>setTimeout(resolve,500));
        try {
          const health = await fetch('/api/health',{cache:'no-store'}).then(r=>r.json());
          if (health.ok && health.bootId && health.bootId !== result.bootId) { applied=true;break; }
        } catch { /* server is restarting */ }
      }
      if (!applied) throw new Error('Đã lưu. Hãy thoát ShopFlow từ khay hệ thống rồi mở lại để áp dụng.');
      window.dispatchEvent(new CustomEvent('shopflow:refresh',{detail:{setupSaved:true}}));
      feedback.textContent = 'Đã lưu và áp dụng cấu hình.';
    } catch(error) { feedback.textContent = error.message; }
    finally { saving=false; if(button.isConnected) button.disabled=false; }
  });
  document.addEventListener('click',async event=>{
    const button=event.target.closest('[data-setup-check-adspower]');
    if(!button || checkingAdsPower || saving) return;
    const form=button.closest('form');
    if(!form.reportValidity())return;
    const feedback=form.querySelector('.setup-feedback');
    const submit=form.querySelector('button[type="submit"]');
    const values=Object.fromEntries(new FormData(form));
    const show=text=>{adsPowerFeedback=text;feedback.textContent=text;};
    checkingAdsPower=true; button.disabled=true;submit.disabled=true;
    show('Đang kiểm tra AdsPower Local API…');
    try {
      const response=await fetch('/api/adspower/check',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(values)});
      const report=await response.json();
      if(!response.ok)throw new Error(report.error||'Không kiểm tra được AdsPower.');
      const title=report.ok?'AdsPower đã phản hồi và cho phép đọc Profile.':
        report.reachable?'Địa chỉ Local API có phản hồi, nhưng kiểm tra chưa thành công.':'Chưa nhận được phản hồi từ AdsPower Local API.';
      const steps=report.checks.map(check=>check.ok?`${check.step} · HTTP ${check.httpStatus} · mã AdsPower 0.`:check.message);
      show([title,...steps].join('\n'));
    } catch(error){show(error.message);}
    finally {checkingAdsPower=false;button.disabled=false;submit.disabled=false;}
  });
  return {render, isSaving:()=>saving||checkingAdsPower};
})();
