/* Credentials are submitted once to the local backend and never stored in browser storage. */
window.ShopFlowSetup = (() => {
  let saving = false;
  const e = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const field = (name, title, value = '', extra = '') => `<label class="setup-field"><span>${e(title)}</span><input name="${name}" value="${e(value)}" ${extra}></label>`;
  function render(data, config) {
    if (!config) return '<div class="notice-box">Chưa tải được cấu hình. Bấm làm mới để thử lại.</div>';
    const g = config.google, s = config.sheets, r = config.rpa;
    const profiles = (data.adsPower?.profiles || []).filter(p => p.platform === 'TikTok Shop' && data.shops.some(shop => shop.id === p.shopId && shop.state !== 'removed' && String(shop.market).toUpperCase() === String(p.region).toUpperCase()));
    return `<section class="panel setup-wizard"><div class="panel-head"><div><h2 class="panel-title">Thiết lập Google, Sheet và RPA</h2><p class="panel-caption">Lưu từng phần ngay tại đây. App tự áp dụng và giữ cấu hình trên máy này.</p></div><span class="pill green">Không cần sửa file</span></div>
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
      <label class="setup-check"><input type="checkbox" name="writesEnabled" ${s.writesEnabled?'checked':''}><span>Cho phép ghi đơn vào Sheet đã chọn</span></label>
      <p class="setup-help">Sau khi lưu: Kết nối Google → Cấp quyền thư mục Label → Kiểm tra kết nối → Đọc header đã xác minh.</p>
      <button class="btn btn-primary" type="submit">Lưu Sheet và Drive</button>
      <div class="settings-actions"><button class="btn" type="button" data-action="google-pick-folder" ${data.integrations?.google?.connected?'':'disabled'}>Cấp quyền thư mục Label</button><button class="btn" type="button" data-action="google-check" ${data.integrations?.google?.connected?'':'disabled'}>Kiểm tra kết nối</button><button class="btn" type="button" data-action="read-headers" ${data.integrations?.google?.connected?'':'disabled'}>Đọc header Sheet</button></div><div class="setup-feedback" role="status"></div>
    </form>
    <form class="setup-card setup-wide" data-setup-section="rpa" autocomplete="off"><h3>3. Bật RPA cho shop</h3><p>Chọn profile đã liên kết shop trong <a href="#ops">Profile & hàng đợi</a>. App tự lấy Shop ID và thị trường.</p>
      <div class="setup-two"><label class="setup-field"><span>Profile → Shop</span><select name="profileId"><option value="">${profiles.length?'Chọn profile':'Chưa có profile liên kết · thiết lập ở Profile & hàng đợi'}</option>${profiles.map(p=>`<option value="${e(p.id)}" ${p.id===r.profileId?'selected':''}>${e(p.name||p.id)} → ${e(data.shops.find(shop=>shop.id===p.shopId)?.name)} · ${e(p.region)}</option>`).join('')}</select></label>
      ${field('host','Tên miền Seller Center',r.host,'placeholder="seller-us.tiktok.com · không kèm https://" spellcheck="false"')}</div>
      ${field('approvalReference','Tham chiếu cấp quyền tự động hóa của shop',r.approvalReference,'placeholder="Mã ticket hoặc tên tài liệu chấp thuận đang áp dụng"')}
      <label class="setup-check"><input name="approvalConfirmed" type="checkbox" ${r.approvalConfirmed?'checked':''}><span>Tôi xác nhận shop/profile này nằm trong phạm vi được cấp quyền đọc đơn và lưu Label.</span></label>
      <details><summary>AdsPower API key · chỉ khi AdsPower yêu cầu</summary>${field('apiKey',r.apiKeySaved?'API key · đã lưu, để trống để giữ nguyên':'API key AdsPower','','type="password" autocomplete="new-password"')}</details>
      <label class="setup-check setup-toggle"><input name="enabled" type="checkbox" ${r.enabled?'checked':''}><span>Bật RPA: kiểm tra đơn → ghi Sheet → lưu Label đã có lên Drive</span></label>
      <p class="setup-help">Bật công tắc chỉ kích hoạt cấu hình; app không tự chạy đơn ngay. Vào Automation Center → Chạy lượt ngay sau khi kiểm tra kết nối. Chưa tự mua Label.</p>
      <button class="btn btn-primary" type="submit">Lưu và áp dụng RPA</button><div class="setup-feedback" role="status"></div>
    </form></div></section>`;
  }
  document.addEventListener('submit', async event => {
    const form = event.target.closest('form[data-setup-section]');
    if (!form) return;
    event.preventDefault();
    if (saving) return;
    const feedback = form.querySelector('.setup-feedback');
    const values = Object.fromEntries(new FormData(form));
    for (const name of ['enabled','writesEnabled','approvalConfirmed']) if (form.elements[name]) values[name] = form.elements[name].checked;
    const button = form.querySelector('button[type="submit"]');
    saving = true; button.disabled = true;
    feedback.textContent = 'Đang lưu cấu hình trên máy…';
    try {
      const response = await fetch('/api/app/setup', { method:'POST', headers:{'content-type':'application/json'}, body:JSON.stringify({[form.dataset.setupSection]:values}) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'Không lưu được cấu hình.');
      for (const input of form.querySelectorAll('input[type="password"]')) input.value = '';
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
  return {render, isSaving:()=>saving};
})();
