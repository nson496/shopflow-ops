let ideaSearchResults = [];
let ideaSelectedResults = new Set();
let ideaSearchValues = { source: 'etsy', sourceUrl: '', keyword: '', market: 'US', minPrice: '', maxPrice: '', productType: '', margin: '', shipping: '', criteria: '' };
let ideaSearchMode = '';
let ideaImageDraft = null;
let ideaCurrentRunId = '';
let ideaPendingExportIds = [];
let skuMappingPreview = null;
let IDEA_CRITERIA_READ_AT = 'Chưa đọc tab Google trong phiên này';
let IDEA_CRITERIA_VERSION = 'reference-demo';
let IDEA_CRITERIA_SOURCE = 'reference';
let IDEA_CRITERIA_ROWS = [];
let IDEA_CRITERIA_SNAPSHOT = [];
let IDEA_SCORING_RULES = null;
function isEtsySource(sourceType, sourceUrl) {
  if (String(sourceType || '').toLowerCase() === 'etsy') return true;
  try { const host = new URL(String(sourceUrl || '')).hostname.toLowerCase(); return host === 'etsy.com' || host.endsWith('.etsy.com'); } catch { return false; }
}
function localProductImage(value) {
  const path = String(value || '');
  return /^\/media\/[A-Za-z0-9-]+-(?:original|square)\.(?:png|jpg|webp)$/i.test(path) ? path : '';
}
function manualEtsySearchTarget({ keyword = '', sourceUrl = '' } = {}) {
  if (String(ideaSearchValues.source || 'etsy') !== 'etsy') return '';
  const direct = String(sourceUrl || '').trim();
  if (direct) {
    try {
      const parsed = new URL(direct);
      if (parsed.protocol === 'https:' && (parsed.hostname === 'etsy.com' || parsed.hostname.endsWith('.etsy.com'))) return parsed.href;
    } catch {}
  }
  const query = String(keyword || '').trim();
  if (!query) return '';
  const url = new URL('https://www.etsy.com/search');
  url.searchParams.set('q', query);
  return url.href;
}
function refreshManualEtsySearchLink() {
  const link = document.getElementById('idea-etsy-search-link');
  if (!link) return;
  const href = manualEtsySearchTarget(ideaSearchValues);
  if (href) {
    link.href = href;
    link.removeAttribute('aria-disabled');
    link.removeAttribute('tabindex');
  } else {
    link.removeAttribute('href');
    link.setAttribute('aria-disabled', 'true');
    link.setAttribute('tabindex', '-1');
  }
}
let IDEA_PRIORITY_RULES = [
  'Popular Now / Etsy’s Pick / Bestseller',
  'In carts ≥ 8',
  'Created 2–14 ngày và Sold 24H ≥ 1',
  'Created 2–30 ngày và Total Sold ≥ 4',
  'Sold 24H ≥ 2 và Created 2–90 ngày',
  'Đủ View 24H, Total Sold, Revenue, Sold 24H và Created 2–60 ngày',
  'Sold 24H ≥ 3 · không giới hạn Created'
];

function ideaNormalize(value) {
  return String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLocaleLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().replace(/\s+/g, ' ');
}
function ideaTokens(value) {
  return new Set(ideaNormalize(value).split(' ').filter(x => x.length > 2 && !['the','and','for','with','set','pcs','nails'].includes(x)));
}
function ideaSimilarity(a, b) {
  const aa = ideaTokens(a), bb = ideaTokens(b);
  if (!aa.size || !bb.size) return 0;
  let intersection = 0; for (const token of aa) if (bb.has(token)) intersection++;
  return intersection / (aa.size + bb.size - intersection);
}
function ideaTitleMatches(title, products, excludeId = '') {
  const norm = ideaNormalize(title);
  if (!norm) return { exact: null, near: null };
  let near = null;
  for (const product of products) {
    if (product.id === excludeId) continue;
    const savedTitle = product.etsyTitle || product.name || '';
    const savedNorm = ideaNormalize(savedTitle);
    if (savedNorm && savedNorm === norm) return { exact: product, near: null };
    const score = ideaSimilarity(title, savedTitle);
    if (score >= 0.72 && (!near || score > near.score)) near = { product, score };
  }
  return { exact: null, near };
}
function productTitleStatus(product, omitId = '') {
  const match = ideaTitleMatches(product.etsyTitle || product.name, store().products, omitId || product.id);
  if (match.exact) return `<span class="title-duplicate"><b>Title trùng</b> · <a href="#saved-${esc(match.exact.id)}">${esc(match.exact.internalName || match.exact.name || 'Bản ghi')}</a></span>`;
  if (match.near) return `<span class="title-near">Cần kiểm tra · gần giống ${Math.round(match.near.score * 100)}% · <a href="#saved-${esc(match.near.product.id)}">mở bản ghi</a></span>`;
  return '';
}
function resultTitleStatus(item, index) {
  const saved = ideaTitleMatches(item.title, store().products);
  if (saved.exact) return `<span class="title-duplicate"><b>Title trùng</b> · <a href="#saved-${esc(saved.exact.id)}">${esc(saved.exact.internalName || saved.exact.name || 'Bản ghi')}</a></span>`;
  if (saved.near) return `<span class="title-near">Cần kiểm tra · gần giống ${Math.round(saved.near.score * 100)}% · <a href="#saved-${esc(saved.near.product.id)}">mở bản ghi</a></span>`;
  for (let i = 0; i < index; i++) {
    const prior = ideaSearchResults[i];
    if (ideaNormalize(prior.title) === ideaNormalize(item.title)) return `<span class="title-duplicate"><b>Title trùng trong lượt tìm</b> · <a href="#result-${i}">xem kết quả #${i + 1}</a></span>`;
    const score = ideaSimilarity(prior.title, item.title);
    if (score >= 0.72) return `<span class="title-near">Cần kiểm tra · gần giống kết quả #${i + 1} (${Math.round(score * 100)}%)</span>`;
  }
  return '';
}
function priorityPill(priority) {
  const values = { urgent: ['Khẩn', 'red'], high: ['Cao', 'amber'], normal: ['Thường', 'gray'] };
  const [label, tone] = values[priority] || values.normal;
  return `<small class="priority-mini ${tone}">${label}</small>`;
}
function integrationModeText(status) {
  if (status?.lastError) return ['Cần xử lý', 'red'];
  const mode = status?.mode || 'demo';
  if (mode === 'manual') return ['Hỗ trợ thủ công', 'amber'];
  if (mode === 'live') return ['Đang kết nối thật', 'green'];
  if (mode === 'connected') return ['Đã OAuth · cần kiểm tra', 'blue'];
  if (mode === 'configured') return ['Đã cấu hình · chưa kết nối', 'blue'];
  if (mode === 'error') return ['Cần xử lý', 'red'];
  if (mode === 'disabled') return ['Chưa bật', 'gray'];
  return [store().demoMode ? 'Demo' : 'Chưa cấu hình', 'gray'];
}
function integrationRows() {
  const items = [
    ['TikTok Shop', store().integrations?.tiktok, 'OAuth, API scope, app type và thị trường phải được xác minh trước mỗi chức năng.'],
    ['Etsy · hỗ trợ thủ công', store().integrations?.etsy, 'App không gọi Etsy API hoặc scrape. Chỉ dùng dữ liệu do nhân viên nhập hoặc được phép sử dụng.'],
    ['Google Sheets / Drive', store().integrations?.google, 'Tiêu chí chỉ lấy mới từ Sheets sau OAuth; lỗi đọc không dùng snapshot cũ như dữ liệu live.'],
    ['AI đặt tên / SEO', store().integrations?.copywriter, 'Chỉ gửi title, tag và facts sản phẩm khi nhân viên bấm tạo; không gửi buyer data hoặc ảnh.']
  ];
  return items.map(([name, status, note]) => { const [label, tone] = integrationModeText(status); return `<article class="integration-status-card"><div class="integration-status-head"><strong>${esc(name)}</strong><span class="pill ${tone}">${label}</span></div><p>${esc(status?.message || note)}</p><small>${esc(note)}</small></article>`; }).join('');
}
function integrationCompactSummary() {
  return `<section class="panel integration-compact"><div class="panel-head"><div><h2 class="panel-title">Trạng thái kết nối</h2><p class="panel-caption">Kết nối thật chỉ hiện sau khi cấu hình và có phản hồi API thành công.</p></div><a class="btn btn-sm" href="#settings">Mở cài đặt</a></div><div class="integration-status-grid">${integrationRows()}</div></section>`;
}
function integrationStatusPanel() {
  return '<section class="panel integration-settings-panel"><div class="panel-head"><div><h2 class="panel-title">TikTok, Etsy, AdsPower, Google và AI</h2><p class="panel-caption">Secret chỉ đọc từ biến môi trường backend; trang này không nhận hoặc trả token.</p></div><span class="pill amber">Platform actions bị khóa</span></div><div class="integration-status-grid">'+integrationRows()+'</div><div class="notice-box integration-guidance"><strong>TikTok Shop:</strong> Open API, webhook và browser UI automation đang khóa. Chỉ xem xét thay đổi sau khi chủ app cung cấp chấp thuận phù hợp bằng văn bản và xác minh phạm vi được phép theo shop/market.</div><div class="notice-box integration-guidance"><strong>Etsy:</strong> app không gọi Etsy API, scrape, thu thập metrics, gửi tin hoặc đăng listing. Chỉ dùng link/dữ liệu do nhân viên nhập hoặc được phép sử dụng; không gửi nội dung Etsy vào AI khi chưa xác nhận quyền.</div><div class="notice-box integration-guidance"><strong>AdsPower:</strong> chỉ hỗ trợ list/open/close profile khi nhân viên chọn Local API mode. Mặc định Hỗ trợ thủ công không gọi Local API. Không đọc password, cookie, session, proxy hoặc fingerprint. Nếu AdsPower yêu cầu API key, dùng chế độ thủ công.</div><div class="notice-box integration-guidance"><strong>Google và SKU:</strong> OAuth Sheets/Drive được giữ riêng. Ghi Sheet vẫn khóa tới khi preview, mapping header và idempotency được xác nhận. SKU chỉ tra/ghi trong tab SKU; không có màn hình SKU riêng.</div></section>';
}function ideaCriteriaReferenceCard() {
  const current=IDEA_CRITERIA_SOURCE==='google-live';
  const sourceLabel=current?'Google thật · '+IDEA_CRITERIA_READ_AT:IDEA_CRITERIA_SOURCE==='unsupported'?'Google đã đọc nhưng tiêu chí có quy tắc chưa hỗ trợ':IDEA_CRITERIA_SOURCE==='error'?'Không đọc được Google · không dùng dữ liệu cũ làm live':IDEA_CRITERIA_SOURCE==='pending'?'Đang đọc tab Tiêu chí từ Google…':'Bản tham chiếu demo · '+IDEA_CRITERIA_READ_AT;
  const rules=IDEA_PRIORITY_RULES.map(rule=>`<li>${esc(rule)}</li>`).join('');
  const note=current?'Đã làm mới và ánh xạ các mức ưu tiên từ tab trước lượt tìm này. Chỉ số nguồn không có sẽ giữ trạng thái “Không có dữ liệu”.':IDEA_CRITERIA_SOURCE==='unsupported'?'Để tránh xếp hạng theo quy tắc cũ, Etsy live bị tạm dừng cho tới khi các quy tắc trong Sheet được hỗ trợ.':'Nguồn Etsy chỉ được nhập thủ công. Tiêu chí Google có thể được đọc riêng; app không truy cập Etsy.';
  return `<section class="idea-criteria-reference"><div><strong>Tiêu chí từ tab “Tiêu chí”</strong><span>${esc(sourceLabel)} · chỉ đọc, không sửa sheet nguồn.</span></div><ol>${rules}</ol><p>${note}</p></section>`;
}
function ideaSearchRunsMarkup(runs) {
  if (!runs.length) return '';
  return `<details class="panel idea-run-history"><summary>Lịch sử ${runs.length} lượt tìm gần đây</summary><div class="table-wrap"><table class="data-table"><thead><tr><th>THỜI GIAN</th><th>TỪ KHÓA / NGUỒN</th><th>THỊ TRƯỜNG</th><th>CHẾ ĐỘ</th><th>KẾT QUẢ</th><th>TRẠNG THÁI</th></tr></thead><tbody>${runs.map(run => `<tr><td>${esc(new Date(run.runAt || run.createdAt).toLocaleString('vi-VN'))}</td><td>${esc(run.keyword || run.sourceUrl || '—')}<small class="run-criteria">${esc(run.criteria || run.productType || '')}</small></td><td>${esc(run.market || '—')}</td><td>${esc(run.runMode || 'chưa chạy')}</td><td>${run.resultCount ?? '—'}</td><td>${esc(run.runStatus || 'đã lưu')}</td></tr>`).join('')}</tbody></table></div></details>`;
}
function ideaStatusBanner() {
  const s = store().integrations?.etsy || {};
  const [label, tone] = integrationModeText(s);
  const msg = s.message || 'Demo · không gửi request ngoài.';
  return `<div class="idea-source-status"><span class="pill ${tone}">${label}</span><span>${esc(msg)}</span>${ideaSearchMode === 'live' ? '<span class="source-live-note">Kết quả API · xếp theo relevance của API</span>' : ideaSearchMode === 'demo' ? '<span class="source-demo-note">Dữ liệu minh họa · không lấy từ Etsy</span>' : ''}</div>`;
}
function ideaMetric(value, suffix = '') { return value === null || value === undefined || value === '' ? '<span class="metric-missing">Không có dữ liệu</span>' : `${esc(value)}${suffix}`; }
function ideaCreatedValue(value) { if (!value) return '<span class="metric-missing">Không có dữ liệu</span>'; const date = new Date(value); return Number.isNaN(date.getTime()) ? ideaMetric(value) : esc(date.toLocaleDateString('vi-VN')); }
function parseCriteriaSheet(criteria) {
  const groups=[];let active=null;
  for(const row of criteria?.rows||[]){const line=(row||[]).map(value=>String(value??'').trim()).filter(Boolean).join(' · ');if(!line)continue;const header=line.match(/(?:ưu tiên|priority)\s*(\d+)/i);if(header){active={n:Number(header[1]),lines:[]};groups.push(active);}else if(active)active.lines.push(line);}
  const unitDays=(amount,unit)=>{const n=Number(amount);const u=ideaNormalize(unit);return u.startsWith('week')||u==='tuan'?n*7:u.startsWith('month')||u==='thang'?n*30:n;};
  const parsed=groups.map(group=>{const ruleLines=group.lines.filter(line=>/popular now|etsy.?s pick|bestseller/i.test(line)||/carts[^\n]*(?:≥|>=|từ|from)\s*\d+/i.test(line)||/created[^\n]*(?:\d+\s*(?:days?|ngày)|mọi|any|all)/i.test(line)||/sold\s*24h[^\n]*(?:≥|>=)\s*\d+/i.test(line)||/total\s*sold[^\n]*(?:≥|>=)\s*\d+/i.test(line)||['view 24h','total sold','revenue','sold 24h'].every(metric=>ideaNormalize(line).includes(ideaNormalize(metric))));const joined=ruleLines.join(' · ');const normalized=ideaNormalize(joined);const tags=/popular now|etsy.?s pick|bestseller/i.test(joined);const requiredMetrics=['view 24h','total sold','revenue','sold 24h'].filter(metric=>normalized.includes(ideaNormalize(metric)));let cartsMin=null,sold24Min=null,totalSoldMin=null;
    for(const line of ruleLines){if(/carts/i.test(line)){const m=line.match(/(?:≥|>=)\s*(\d+)/)||line.match(/carts[^\d]{0,24}(?:từ|from)\s*(\d+)/i);if(m)cartsMin=Number(m[1]);}
      if(/sold\s*24h/i.test(line)){const m=line.match(/sold\s*24h[^\d]{0,24}(?:≥|>=)\s*(\d+)/i);if(m)sold24Min=Number(m[1]);}
      if(/total\s*sold/i.test(line)){const m=line.match(/total\s*sold[^\d]{0,24}(?:≥|>=)\s*(\d+)/i);if(m)totalSoldMin=Number(m[1]);}}
    let ageMinDays=null,ageMaxDays=null;for(const line of ruleLines){const m=line.match(/created\s*:?\s*(\d+)\s*(days?|ngày)\s*(?:→|->|to|–|-)\s*(\d+)\s*(days?|weeks?|months?|ngày|tuần|tháng)/i);if(m){ageMinDays=unitDays(m[1],m[2]);ageMaxDays=unitDays(m[3],m[4]);break;}}
    const noAgeLimit=/created[^\n]*(mọi|any|all)/i.test(joined);const recognized=tags||cartsMin!==null||sold24Min!==null||totalSoldMin!==null||requiredMetrics.length>0||ageMinDays!==null||noAgeLimit;
    return {n:group.n,text:group.lines.join(' · '),tags,cartsMin,sold24Min,totalSoldMin,ageMinDays,ageMaxDays,noAgeLimit,requiredMetrics,recognized};});
  const expected=groups.map(group=>group.n);return {rules:parsed,complete:parsed.length>0&&parsed.every(rule=>rule.recognized)&&expected.every((n,index)=>n===parsed[index]?.n)};
}
function evaluateIdeaCriteria(item) {
  const num = value => value === null || value === undefined || value === '' || !Number.isFinite(Number(value)) ? null : Number(value);
  const values={carts:num(item.inCarts),sold24:num(item.sold24h),totalSold:num(item.totalSold),views24:num(item.view24h),revenue:num(item.revenue)};
  const date = Date.parse(item.createdAtSource || ''); const age = Number.isFinite(date) ? (Date.now() - date) / 86400000 : null;
  const badgeSignals = new Set((item.sourceSignals || []).map(value => ideaNormalize(value)));
  const badge = ['popular now', 'etsys pick', 'bestseller'].some(value => badgeSignals.has(ideaNormalize(value)));
  const check = conditions => conditions.some(value => value === false) ? false : conditions.some(value => value === null) ? null : true;
  if(IDEA_CRITERIA_SOURCE==='unsupported')return {priority:null,rules:[],missing:['tiêu chí Google chưa hỗ trợ'],ageDays:age===null?null:Math.floor(age),badge:'Chưa đánh giá'};
  if(IDEA_CRITERIA_SOURCE!=='google-live'){
    const rules=[
      {n:1,text:'Tag Popular Now / Etsy’s Pick / Bestseller',result:item.signalState==='available'?badge:null},
      {n:2,text:'In carts ≥ 8',result:values.carts===null?null:values.carts>=8},
      {n:3,text:'Created 2–14 ngày và Sold 24H ≥ 1',result:check([age===null?null:age>=2&&age<=14,values.sold24===null?null:values.sold24>=1])},
      {n:4,text:'Created 2–30 ngày và Total Sold ≥ 4',result:check([age===null?null:age>=2&&age<=30,values.totalSold===null?null:values.totalSold>=4])},
      {n:5,text:'Sold 24H ≥ 2 và Created 2–90 ngày',result:check([values.sold24===null?null:values.sold24>=2,age===null?null:age>=2&&age<=90])},
      {n:6,text:'Đủ 4 chỉ số và Created 2–60 ngày',result:check([values.views24===null?null:true,values.totalSold===null?null:true,values.revenue===null?null:true,values.sold24===null?null:true,age===null?null:age>=2&&age<=60])},
      {n:7,text:'Sold 24H ≥ 3 · không giới hạn Created',result:values.sold24===null?null:values.sold24>=3}
    ];
    const missing=[];if(item.signalState!=='available')missing.push('badge');if(values.carts===null)missing.push('In carts');if(!item.createdAtSource)missing.push('Created');if(values.sold24===null)missing.push('Sold 24H');if(values.totalSold===null)missing.push('Total Sold');if(values.views24===null)missing.push('View 24H');if(values.revenue===null)missing.push('Revenue');
    return {priority:rules.find(rule=>rule.result===true)?.n||null,rules,missing,ageDays:age===null?null:Math.floor(age),badge:item.signalState==='available'?(badge?'Có badge nguồn':'Không thấy badge'):'API không có dữ liệu badge'};
  }
  const scoringRules=IDEA_SCORING_RULES;
  const rules=scoringRules.rules.map(rule=>{const conditions=[];if(rule.tags)conditions.push(item.signalState==='available'?badge:null);if(rule.cartsMin!==null)conditions.push(values.carts===null?null:values.carts>=rule.cartsMin);if(rule.sold24Min!==null)conditions.push(values.sold24===null?null:values.sold24>=rule.sold24Min);if(rule.totalSoldMin!==null)conditions.push(values.totalSold===null?null:values.totalSold>=rule.totalSoldMin);if(rule.ageMinDays!==null)conditions.push(age===null?null:age>=rule.ageMinDays&&age<=rule.ageMaxDays);if(rule.requiredMetrics.length)conditions.push(...rule.requiredMetrics.map(metric=>{const key=metric==='view 24h'?'views24':metric==='total sold'?'totalSold':metric==='sold 24h'?'sold24':'revenue';return values[key]===null?null:true;}));return {n:rule.n,text:rule.text,result:conditions.length?check(conditions):null};});
  const priority=rules.find(rule=>rule.result===true)?.n||null;const missing=[];
  if(item.signalState!=='available')missing.push('badge');if(values.carts===null)missing.push('In carts');if(item.createdAtSource==null||item.createdAtSource==='')missing.push('Created');if(values.sold24===null)missing.push('Sold 24H');if(values.totalSold===null)missing.push('Total Sold');if(values.views24===null)missing.push('View 24H');if(values.revenue===null)missing.push('Revenue');
  return {priority,rules,missing,ageDays:age===null?null:Math.floor(age),badge:item.signalState==='available'?(badge?'Có badge nguồn':'Không thấy badge'):'API không có dữ liệu badge'};
}
function ideaPriorityMarkup(item) {
  const result = item.criteriaEvaluation || evaluateIdeaCriteria(item);
  const breakdown = ideaRuleBreakdown(result);
  const searchChecks = ideaSearchCriteriaMarkup(item);
  if (result.priority) return `<span class="priority-result matched">Ưu tiên ${result.priority}</span><small>${esc(result.rules.find(rule => rule.n === result.priority)?.text || '')}</small>${breakdown}${searchChecks}`;
  const pending = result.missing.length ? `Thiếu: ${result.missing.join(', ')}` : 'Không đạt ngưỡng hiện có';
  return `<span class="priority-result pending">${result.missing.length ? 'Chưa đủ dữ liệu' : 'Chưa đạt tiêu chí'}</span><small>${esc(pending)}</small>${breakdown}${searchChecks}`;
}
function ideaSearchCriteriaMarkup(item) {
  const criteria = item.searchCriteria || ideaSearchValues, checks = [];
  const numeric = value => value === '' || value === null || value === undefined || !Number.isFinite(Number(value)) ? null : Number(value);
  const price = numeric(item.price), minPrice = numeric(criteria.minPrice), maxPrice = numeric(criteria.maxPrice);
  if (minPrice !== null) checks.push({ label: `Giá ≥ ${minPrice}`, result: price === null ? null : price >= minPrice });
  if (maxPrice !== null) checks.push({ label: `Giá ≤ ${maxPrice}`, result: price === null ? null : price <= maxPrice });
  const requestedType = String(criteria.productType || '').trim();
  if (requestedType) checks.push({ label: `Loại: ${requestedType}`, result: item.productType ? ideaNormalize(item.productType).includes(ideaNormalize(requestedType)) : null });
  const marginTarget = numeric(criteria.margin), cost = numeric(item.cost);
  if (marginTarget !== null) checks.push({ label: `Biên ≥ ${marginTarget}%`, result: price === null || price <= 0 || cost === null ? null : ((price - cost) / price) * 100 >= marginTarget });
  if (String(criteria.shipping || '').trim()) checks.push({ label: 'Điều kiện vận chuyển: cần đối chiếu thủ công', result: null });
  if (String(criteria.criteria || '').trim()) checks.push({ label: 'Tiêu chí riêng: chưa ánh xạ tự động', result: null });
  if (!checks.length) return '';
  return `<details class="idea-rule-breakdown"><summary>Điều kiện tìm đã nhập (${checks.filter(check => check.result === true).length} đạt)</summary><ul>${checks.map(check => `<li class="${check.result === true ? 'rule-pass' : check.result === false ? 'rule-fail' : 'rule-unknown'}"><span>${esc(check.label)}</span><strong>${check.result === true ? 'Đạt' : check.result === false ? 'Không đạt' : 'Chưa đủ dữ liệu / chưa ánh xạ'}</strong></li>`).join('')}</ul></details>`;
}
function ideaRuleBreakdown(result) {
  const rules = (result?.rules || []).map(rule => `<li class="${rule.result === true ? 'rule-pass' : rule.result === false ? 'rule-fail' : 'rule-unknown'}"><span>Mức ${rule.n}</span><span>${esc(rule.text)}</span><strong>${rule.result === true ? 'Đạt' : rule.result === false ? 'Chưa đạt' : 'Không có dữ liệu'}</strong></li>`).join('');
  return `<details class="idea-rule-breakdown"><summary>Xem đủ 7 mức ưu tiên</summary><ol>${rules}</ol></details>`;
}
function ideaResultRows() {
  if (!ideaSearchResults.length) return `<tr><td colspan="17"><div class="empty-state"><strong>Chưa có kết quả trong lượt này</strong><p>Không tìm tự động. Mở nguồn thủ công, rồi thêm URL và dữ liệu bạn được phép sử dụng.</p></div></td></tr>`;
  return ideaSearchResults.map((item, index) => {
    const duplicate = resultTitleStatus(item, index);
    const normalized = ideaTitleMatches(item.title, store().products);
    const duplicateExact = Boolean(normalized.exact) || ideaSearchResults.slice(0, index).some(prev => ideaNormalize(prev.title) === ideaNormalize(item.title));
    const tags = (item.tags || []).map(tag => `<span class="tag-chip">${esc(tag)}</span>`).join('') || '<span class="metric-missing">Không có dữ liệu</span>';
    const selected = ideaSelectedResults.has(index);
    const localImage = localProductImage(item.imageUrl); const sourceImage = /^https:\/\//i.test(String(item.imageUrl || '')) ? String(item.imageUrl) : ''; const image = localImage || sourceImage ? `<img src="${esc(localImage || sourceImage)}" alt="Ảnh mẫu từ nguồn do nhân viên nhập" loading="lazy" referrerpolicy="no-referrer">` : '<span class="idea-image-placeholder">Ảnh<br>chưa có</span>';
    const price = item.price!==null&&item.price!==undefined&&item.price!==''&&Number.isFinite(Number(item.price)) ? `${Number(item.price).toFixed(2)} ${esc(item.currency || '')}` : 'Không có dữ liệu';
    const sources = (item.shopIds || []).map(shopName).join(', ') || 'Chưa chọn shop';
    return `<tr id="result-${index}" class="idea-result-row ${duplicateExact ? 'has-duplicate' : ''}"><td><input class="table-check" type="checkbox" data-idea-result="${index}" ${selected ? 'checked' : ''} aria-label="Chọn ứng viên #${index + 1}"></td><td><div class="idea-thumb">${image}<button class="image-open-link" type="button" data-action="idea-quick-view" data-index="${index}" aria-label="Xem ảnh và chi tiết">Xem ảnh</button></div></td><td><span class="pill amber">Chờ tra SKU từ Sheet</span></td><td><a class="source-url-cell" href="${esc(safeUrl(item.sourceUrl))}" target="_blank" rel="noreferrer">Mở listing ↗</a></td><td><a class="idea-result-title" href="${esc(safeUrl(item.sourceUrl))}" target="_blank" rel="noreferrer">${esc(item.title)}</a>${duplicate}<small class="result-price">${esc(price)}</small></td><td>${esc(sources)}</td><td>${ideaMetric(item.internalName)}</td><td class="tiktok-cell">${ideaMetric(item.titleTikTok)}</td><td>${ideaMetric(item.done)}</td><td><div class="idea-tags">${tags}</div></td><td>${ideaMetric(item.inCarts)}</td><td>${ideaCreatedValue(item.createdAtSource)}</td><td>${ideaMetric(item.sold24h)}</td><td>${ideaMetric(item.totalSold)}</td><td>${ideaMetric(item.view24h)}</td><td>${ideaMetric(item.revenue, item.revenueCurrency ? ` ${item.revenueCurrency}` : '')}</td><td class="criteria-result-cell">${ideaPriorityMarkup(item)}</td></tr>`;
  }).join('');
}
function ideaProductMetrics(product) {
  const cells = [['In carts', product.inCarts], ['Created', product.createdAtSource ? ideaCreatedValue(product.createdAtSource) : ''], ['Sold 24H', product.sold24h], ['Total Sold', product.totalSold], ['View 24H', product.view24h], ['Revenue', product.revenue == null ? '' : `${esc(product.revenue)}${product.revenueCurrency ? ` ${esc(product.revenueCurrency)}` : ''}`]];
  return cells.map(([label, value]) => `<div><small>${label}</small><strong>${value === '' || value === null || value === undefined ? '<span class="metric-missing">Không có dữ liệu</span>' : value}</strong></div>`).join('');
}
function ideaCriteriaSummary(criteria) {
  if (!criteria) return '<span class="metric-missing">Không lưu tiêu chí tìm cho sản phẩm này</span>';
  const query = criteria.keyword || 'Không có từ khóa';
  const filters = [criteria.productType, criteria.minPrice && `Giá ≥ ${criteria.minPrice}`, criteria.maxPrice && `Giá ≤ ${criteria.maxPrice}`, criteria.margin && `Biên ${criteria.margin}%`, criteria.shipping].filter(Boolean).join(' · ');
  return `<strong>Tiêu chí đã dùng:</strong> ${esc(criteria.source || '—')} · “${esc(query)}” · ${esc(criteria.market || '—')}${filters ? ` · ${esc(filters)}` : ''}${criteria.ideaTabReadAt ? ` · Sheet tham chiếu ${esc(criteria.ideaTabReadAt)}` : ''}`;
}
function savedProductCard(product) {
  const statusMap = { review: ['Chờ duyệt', 'amber'], approved: ['Đã duyệt', 'green'], rejected: ['Đã bỏ qua', 'gray'] };
  const [label, tone] = statusMap[product.status] || ['Nháp', 'gray'];
  const title = product.etsyTitle || product.name || '';
  const matches = productTitleStatus(product, product.id);
  const shops = (product.shopIds || []).map(shopName).join(', ') || 'Chưa chọn shop';
  const imageUrl = localProductImage(product.images?.[product.listingImage || 'square'] || product.processedImage || product.imageUrl);
  const image = imageUrl ? `<img src="${esc(imageUrl)}" alt="Ảnh sản phẩm" loading="lazy" referrerpolicy="no-referrer">` : `<span>${esc(product.image || 'SP')}</span>`;
  const tags = (product.tags || []).slice(0, 5).map(x => `<span class="tag-chip">${esc(x)}</span>`).join('');
  const titleLength = Array.from(product.titleTikTok || '').length;
  const copyStatus = product.titleTikTok ? `${titleLength} ký tự${titleLength >= 136 && titleLength <= 150 ? ' · đạt dải nội bộ' : ' · cần chỉnh 136–150'}` : 'Chưa có title TikTok';
  return `<article class="product-card idea-saved-card" id="saved-${esc(product.id)}"><div class="product-card-top"><input class="product-check table-check" type="checkbox" value="${esc(product.id)}" aria-label="Chọn ${esc(title)}"><div class="saved-product-photo">${image}</div><div class="saved-product-main"><div class="product-title-line"><h3>${esc(product.internalName || product.name || 'Chưa đặt tên ngắn')}</h3><span class="pill ${tone}">${label}</span></div><p class="product-source">${esc(product.source || 'Nguồn thủ công')} · <a href="${esc(safeUrl(product.sourceUrl))}" target="_blank" rel="noreferrer">Mở nguồn ↗</a> · ${esc(product.market || '—')}</p><div class="saved-meta"><span>SKU<strong>${store().integrations?.google?.connected && product.skuFromSheet ? esc(product.skuFromSheet) : '<span class="pill amber">Ch\u1edd tra SKU t\u1eeb Sheet</span>'}</strong></span><span>Title Etsy<strong>${esc(title || 'Chưa nhập')}</strong></span><span>Shop đích<strong>${esc(shops)}</strong></span><span>Quyền nội dung<strong>${product.rightsConfirmed ? 'Đã xác nhận bởi nhân viên' : 'Cần xác nhận'}</strong></span></div></div></div>${matches}<div class="idea-tags saved-tags">${tags || '<span class="muted-inline">Không có tag nguồn</span>'}</div><div class="idea-metrics-grid">${ideaProductMetrics(product)}</div><div class="idea-search-criteria">${ideaCriteriaSummary(product.searchCriteria)}</div><div class="tiktok-title-preview"><div><strong>Title TikTok</strong><span>${esc(copyStatus)}</span></div><p>${esc(product.titleTikTok || 'Chưa tạo. Nhân viên có thể nhập hoặc yêu cầu AI draft.')}</p></div><div class="rights-note">⚑ ${esc(product.rights || 'Cần xác nhận quyền dùng nội dung')}</div><div class="product-card-bottom"><label class="rights-confirm-inline"><input type="checkbox" data-rights-product="${esc(product.id)}" ${product.rightsConfirmed ? 'checked' : ''}> Tôi có quyền dùng nội dung</label><span class="product-card-actions"><button class="btn btn-sm" data-action="edit-product" data-id="${esc(product.id)}">Sửa</button><button class="btn btn-sm" data-action="idea-generate-saved" data-id="${esc(product.id)}" ${store().integrations?.copywriter?.configured ? '' : 'disabled'}>AI tạo lại</button><button class="btn btn-sm" data-action="idea-image-tool" data-id="${esc(product.id)}">Ảnh 1:1</button>${product.status === 'review' ? `<button class="btn btn-sm" data-action="review-product" data-id="${esc(product.id)}" data-status="rejected">Bỏ qua</button><button class="btn btn-sm btn-primary" data-action="review-product" data-id="${esc(product.id)}" data-status="approved">Duyệt</button>` : ''}${product.status === 'approved' ? `<button class="btn btn-sm btn-primary" data-action="prepare-listing" data-id="${esc(product.id)}">Chuẩn bị listing</button>` : ''}</span></div></article>`;
}
function productDiscoveryPage() {
  let products = filterProductCandidates(store().products).filter(p => state.productStatus === 'all' || p.status === state.productStatus);
  const query = state.productQuery.toLocaleLowerCase();
  if (query) products = products.filter(p => [p.name, p.etsyTitle, p.titleTikTok, p.source, p.sourceUrl, p.market, p.fit, ...(p.tags || [])].join(' ').toLocaleLowerCase().includes(query));
  const requests = (store().searchRequests || []).filter(item => !item.isRun);
  const runs = (store().searchRequests || []).filter(item => item.isRun).slice(0, 5);
  return `<div class="idea-workspace"><section class="panel idea-search-panel"><div class="panel-head"><div><h2 class="panel-title">Tìm ý tưởng sản phẩm</h2><p class="panel-caption">Nhập URL và dữ liệu do nhân viên được phép sử dụng. App không gọi Etsy API và không scrape.</p></div><span class="pill blue">Hỗ trợ thủ công</span></div>${ideaStatusBanner()}${ideaCriteriaReferenceCard()}<form id="idea-search-form" class="idea-search-form"><div class="field"><label for="idea-source">Nguồn tìm kiếm</label><select id="idea-source"><option value="etsy" ${ideaSearchValues.source === 'etsy' ? 'selected' : ''}>Etsy · nhân viên nhập</option><option value="manual" ${ideaSearchValues.source === 'manual' ? 'selected' : ''}>Nguồn do nhân viên cung cấp</option></select></div><div class="field"><label for="idea-source-url">URL nguồn / listing</label><input id="idea-source-url" type="url" value="${esc(ideaSearchValues.sourceUrl)}" placeholder="https://www.etsy.com/…"></div><div class="field"><label for="idea-keyword">Từ khóa</label><input id="idea-keyword" value="${esc(ideaSearchValues.keyword)}" placeholder="press-on nails floral"></div><div class="field"><label for="idea-market">Shop / thị trường đích</label><select id="idea-market"><option value="US" ${ideaSearchValues.market === 'US' ? 'selected' : ''}>US · English</option><option value="UK" ${ideaSearchValues.market === 'UK' ? 'selected' : ''}>UK · English</option><option value="TH" ${ideaSearchValues.market === 'TH' ? 'selected' : ''}>TH · Thai</option><option value="JP" ${ideaSearchValues.market === 'JP' ? 'selected' : ''}>JP · Japanese</option><option value="EU" ${ideaSearchValues.market === 'EU' ? 'selected' : ''}>EU · English default</option></select></div><div class="field"><label for="idea-min-price">Giá từ</label><input id="idea-min-price" type="number" min="0" step="0.01" value="${esc(ideaSearchValues.minPrice)}" placeholder="Tối thiểu"></div><div class="field"><label for="idea-max-price">Giá đến</label><input id="idea-max-price" type="number" min="0" step="0.01" value="${esc(ideaSearchValues.maxPrice)}" placeholder="Tối đa"></div><div class="field"><label for="idea-type">Loại sản phẩm</label><input id="idea-type" value="${esc(ideaSearchValues.productType)}" placeholder="Press-on nails"></div><div class="field"><label for="idea-margin">Biên mục tiêu (%)</label><input id="idea-margin" type="number" min="0" max="100" value="${esc(ideaSearchValues.margin)}" placeholder="Ví dụ 60"></div><div class="field"><label for="idea-shipping">Điều kiện vận chuyển</label><input id="idea-shipping" value="${esc(ideaSearchValues.shipping)}" placeholder="Thời hạn / khu vực"></div><div class="field"><label for="idea-criteria">Tiêu chí riêng</label><input id="idea-criteria" value="${esc(ideaSearchValues.criteria)}" placeholder="Tag, thiết kế, giá vốn…"></div><div class="idea-search-actions"><a id="idea-etsy-search-link" class="btn" href="${esc(manualEtsySearchTarget(ideaSearchValues))}" target="_blank" rel="noopener noreferrer" ${manualEtsySearchTarget(ideaSearchValues) ? '' : 'aria-disabled="true" tabindex="-1"'}>Mở Etsy theo từ khóa ↗</a><button class="btn" type="button" data-action="idea-save-search">Lưu yêu cầu</button><button class="btn btn-primary" type="button" data-action="idea-run-search">Lưu tiêu chí · không scrape</button><button class="btn" type="button" data-action="idea-add-source-result">＋ Nhập listing đã kiểm tra</button></div></form><p class="search-policy-note">Nút Etsy chỉ mở trang tìm kiếm trong tab mới; ShopFlow không đọc trang, không lấy metrics và không sao chép nội dung tự động. Sau khi tự kiểm tra listing, nhập thủ công dữ liệu bạn có quyền sử dụng.</p></section>${requests.length ? `<section class="saved-search-bar"><strong>${requests.length} yêu cầu đã lưu</strong><span>${esc(requests[0].keyword || requests[0].sourceUrl || 'Chưa có từ khóa')} · ${esc(requests[0].source || 'etsy')} · ${esc(requests[0].market || '—')}</span><button class="btn btn-sm" data-action="idea-rerun-search" data-id="${esc(requests[0].id)}">Chạy lại</button></section>` : ''}${ideaSearchRunsMarkup(runs)}<section class="panel idea-results-panel"><div class="panel-head"><div><h2 class="panel-title">Ứng viên trong lượt tìm</h2><p class="panel-caption">${ideaSearchResults.length} kết quả · ${ideaSearchMode === 'live' ? 'nguồn nhân viên nhập' : ideaSearchMode === 'demo' ? 'dữ liệu demo' : 'chưa nhập ứng viên'}</p></div><div class="idea-results-actions"><span class="pill gray">${ideaSelectedResults.size} đã chọn</span><button class="btn btn-primary btn-sm" data-action="idea-save-selected" ${ideaSelectedResults.size ? '' : 'disabled'}>Lưu vào chờ duyệt</button></div></div><div class="table-wrap idea-table-wrap"><table class="data-table idea-table"><thead><tr><th></th><th>ẢNH</th><th>SKU</th><th>Link sp</th><th>Title Etsy</th><th>Acc</th><th>Tên</th><th>Title Tiktok</th><th>Done</th><th>Tag</th><th>In carts</th><th>Created</th><th>Sold 24H</th><th>Total Sold</th><th>View 24H</th><th>Revenue</th><th>Ưu tiên / tiêu chí</th></tr></thead><tbody>${ideaResultRows()}</tbody></table></div>${ideaSearchMode === 'demo' ? '<div class="demo-footnote">Dữ liệu minh họa nội bộ, không đại diện kết quả Etsy thật.</div>' : ''}</section><section class="panel idea-saved-panel"><div class="panel-head"><div><h2 class="panel-title">Sản phẩm đã lưu</h2><p class="panel-caption">Từ nguồn → kiểm tra title trùng → duyệt quyền nội dung → tạo nháp theo từng shop.</p></div><span class="pill amber">${store().products.filter(p => p.status === 'review').length} chờ duyệt</span></div><div class="toolbar"><label class="searchbox"><span>⌕</span><input id="product-query" value="${esc(state.productQuery)}" placeholder="Tìm title, tên nội bộ, URL…"></label><select id="product-status" class="select-compact"><option value="all">Mọi trạng thái</option><option value="review">Chờ duyệt</option><option value="approved">Đã duyệt</option><option value="rejected">Đã bỏ qua</option></select><button class="btn btn-sm" data-action="bulk-review" data-status="approved">Duyệt đã chọn</button><button class="btn btn-sm" data-action="idea-export-selected">Xuất XLSX đã chọn</button><button class="btn btn-sm" data-action="idea-write-sheet" disabled title="Chưa có quy trình xác nhận ghi Sheet; dùng XLSX tải xuống.">Ghi Sheet Idea · chờ xác nhận</button><button class="btn btn-sm" data-action="add-product">＋ Nhập thủ công</button></div><div class="product-grid idea-product-grid">${products.length ? products.map(savedProductCard).join('') : '<div class="empty-state"><strong>Không có ứng viên phù hợp</strong><p>Đổi bộ lọc hoặc nhập URL/dữ liệu có quyền sử dụng.</p></div>'}</div></section></div>`;
}

function discoveryProductEditModal(product = null) {
  const p = product || {};
  modal(product ? 'Chỉnh ứng viên sản phẩm' : 'Nhập sản phẩm thủ công', 'Nguồn do nhân viên nhập; không lấy nội dung qua API hoặc scrape.', `<div class="idea-edit-form" id="idea-product-form" data-id="${esc(p.id || '')}"><div class="field full"><label>Title Etsy / title nguồn</label><input id="idea-edit-etsy-title" value="${esc(p.etsyTitle || p.name || '')}" placeholder="Title đúng theo nguồn"></div><div class="field full"><label>URL nguồn HTTPS</label><input id="idea-edit-url" type="url" value="${esc(p.sourceUrl || '')}" placeholder="https://www.etsy.com/listing/…"></div><div class="field"><label>Nguồn</label><select id="idea-edit-source"><option value="etsy" ${p.sourceType === 'etsy' ? 'selected' : ''}>Etsy · nhân viên nhập/link</option><option value="manual" ${!p.sourceType || p.sourceType === 'manual' ? 'selected' : ''}>Nguồn khác · thủ công</option><option value="demo" ${p.sourceType === 'demo' ? 'selected' : ''}>Demo</option></select></div><div class="field"><label>Thị trường listing</label><select id="idea-edit-market"><option value="US" ${(p.market || 'US') === 'US' ? 'selected' : ''}>US · English</option><option value="UK" ${p.market === 'UK' ? 'selected' : ''}>UK · English</option><option value="TH" ${p.market === 'TH' ? 'selected' : ''}>TH · Thai</option><option value="JP" ${p.market === 'JP' ? 'selected' : ''}>JP · Japanese</option><option value="EU" ${p.market === 'EU' ? 'selected' : ''}>EU · English default</option></select></div><div class="field full"><label>Tên nội bộ · 2–3 từ</label><input id="idea-edit-name" value="${esc(p.internalName || (p.etsyTitle ? '' : p.name) || '')}" placeholder="Tên ngắn, không thêm thuộc tính mới"></div><div class="field full"><label>Tag do nguồn trả · phân cách bằng dấu phẩy</label><input id="idea-edit-tags" value="${esc((p.tags || []).join(', '))}" placeholder="seller tags; không phải Etsy badge"></div><div class="field full"><label>Facts nhân viên đã xác minh · mỗi dòng một ý</label><textarea id="idea-edit-facts" rows="2" placeholder="Chỉ đặc điểm nhìn thấy/được nguồn xác nhận">${esc((p.verifiedFacts || []).join('\n'))}</textarea></div><div class="field"><label>Chi phí tham chiếu</label><input id="idea-edit-cost" value="${esc(p.cost || '')}" placeholder="Chưa biết thì để trống"></div><div class="field"><label>Giá mục tiêu</label><input id="idea-edit-price" value="${esc(p.targetPrice || '')}" placeholder="Chưa biết thì để trống"></div><div class="field full"><label>Title TikTok SEO · mục tiêu 136–150 ký tự</label><textarea id="idea-edit-tiktok-title" rows="3" placeholder="Tiêu đề nháp dựa trên facts đã xác minh">${esc(p.titleTikTok || '')}</textarea><small class="char-counter" id="idea-edit-title-count">${Array.from(p.titleTikTok || '').length}/136–150</small></div><div class="field full"><label>Quyền sử dụng ảnh / mô tả</label><input id="idea-edit-rights" value="${esc(p.rights || 'Cần xác nhận quyền sử dụng ảnh/mô tả')}" placeholder="Ghi nguồn hoặc giấy phép đã xác nhận"></div><label class="rights-confirm-inline full"><input id="idea-edit-rights-confirmed" type="checkbox" ${p.rightsConfirmed ? 'checked' : ''}> Tôi xác nhận shop có quyền sử dụng nội dung nguồn</label></div><div class="notice-box" style="margin-top:10px">AI chỉ được gọi khi nhân viên bấm nút; gửi title, tag và facts tới OpenAI backend. Nếu chưa cấu hình key, sửa thủ công. Mọi nội dung vẫn cần người duyệt.</div>`, `<button class="btn" data-action="close-modal">Hủy</button><button class="btn" data-action="idea-generate-modal" ${store().integrations?.copywriter?.configured ? '' : 'disabled'}>✦ AI tạo tên + title</button><button class="btn btn-primary" data-action="idea-save-product">Lưu ứng viên</button>`);
}
function discoveryListingModal(product) {
  skuMappingPreview = null;
  const shops = store().shops.filter(shop => shop.state !== 'removed');
  const configuredMax = Number(store().settings.skuLimit) || 100;
  const rows = shops.map(shop => {
    const cap = ['BR','EU','JP','MX','UK','US'].includes(String(shop.market).toUpperCase()) ? 300 : 100;
    const saved = product.listingByShop?.[shop.id] || {};
    const title = product.titleTikTokByMarket?.[shop.market] || saved.title || (product.market === shop.market ? product.titleTikTok : '') || product.titleTikTok || product.etsyTitle || product.name || '';
    const limit = saved.skuLimit || Math.min(5, configuredMax, cap);
    const price = saved.price || String(product.targetPrice || '').match(/[0-9]+(?:\.[0-9]+)?/)?.[0] || '';
    return `<article class="listing-shop-card"><div class="listing-shop-heading"><label class="checkbox-option"><input type="checkbox" name="shopIds" value="${esc(shop.id)}" ${(product.shopIds || []).includes(shop.id) ? 'checked' : ''}>${esc(shop.name)}</label><span class="pill gray">${esc(shop.market)} · ${esc(shop.currency || '')}</span></div><div class="field"><label for="shop-title-${esc(shop.id)}">Title TikTok · ${esc(shop.market)} (${Array.from(title).length}/136–150)</label><textarea id="shop-title-${esc(shop.id)}" rows="3" data-shop-title="${esc(shop.id)}" data-market="${esc(shop.market)}">${esc(title)}</textarea><div class="field-inline-actions"><small class="char-counter" data-title-counter="${esc(shop.id)}">${Array.from(title).length}/136–150</small><button type="button" class="btn btn-sm" data-action="idea-generate-shop-title" data-id="${esc(product.id)}" data-shop-id="${esc(shop.id)}" data-market="${esc(shop.market)}" ${store().integrations?.copywriter?.configured ? '' : 'disabled'}>AI title ${esc(shop.market)}</button></div></div><div class="listing-shop-fields"><label class="field"><span>Giá bán</span><input type="number" min="0" step="0.01" data-shop-price="${esc(shop.id)}" value="${esc(price)}" placeholder="Giá ${esc(shop.currency)}"></label><label class="field"><span>Max SKU team / API ${cap}</span><input type="number" min="1" max="${cap}" data-shop-limit="${esc(shop.id)}" value="${limit}" title="5 là mức nội bộ gợi ý; cap API theo market/category có thể khác."></label></div></article>`;
  }).join('');
  modal(`Chuẩn bị listing · ${product.internalName || product.name}`, 'Lưu preview theo shop; nút đăng bên dưới chỉ ghi vào Seller Center giả lập local.', `<div id="listing-form" data-id="${esc(product.id)}"><section class="sku-link-panel"><h3>SKU · tra tab Google Sheet</h3><p>Chỉ ghép theo Link mockup nhân viên nhập và xác nhận. Nếu chưa có mapping, ShopFlow đề xuất số tiếp theo trong ngày.</p><div class="field"><label for="sku-link-mockup">Link mockup chính xác</label><input id="sku-link-mockup" type="url" value="${esc(product.linkMockup || '')}" placeholder="https://…"></div><div class="settings-actions"><button class="btn btn-sm" type="button" data-action="sku-lookup" data-id="${esc(product.id)}">Tra tab SKU</button><span id="sku-preview-result" class="pill gray">${product.skuFromSheet ? `SKU hiện tại: ${esc(product.skuFromSheet)}` : 'Chưa tra SKU'}</span></div><div id="sku-confirm-box"></div></section><input id="listing-title" type="hidden" value="${esc(product.titleTikTok || product.etsyTitle || product.name)}"><div class="field" style="margin-top:10px"><label>Chọn shop, title theo ngôn ngữ thị trường, giá và giới hạn SKU</label><div class="listing-shop-grid">${rows}</div></div></div><div class="notice-box" style="margin-top:10px">Nguồn: <a href="${esc(safeUrl(product.sourceUrl))}" target="_blank" rel="noreferrer">${esc(product.sourceUrl)}</a> · Quyền: ${product.rightsConfirmed ? 'đã nhân viên xác nhận' : 'chưa xác nhận'} · Ảnh: ${product.images?.[product.listingImage || 'square'] ? 'có bản lưu' : 'chưa có ảnh xử lý'}.</div>`, `<button class="btn" data-action="close-modal">Đóng</button><button class="btn" data-action="save-listing" data-id="${esc(product.id)}">Lưu preview</button><button class="btn btn-primary" data-action="publish-demo-listing" data-id="${esc(product.id)}" ${product.rightsConfirmed?'':'disabled title="Cần xác nhận quyền nội dung trước."'}>Xác nhận đăng demo</button>`);
}
async function skuMappingRequestId(productId, linkMockup) {
  const source = new TextEncoder().encode(String(productId) + '\u001f' + String(linkMockup).trim());
  let digest = '';
  try { digest = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', source)), value => value.toString(16).padStart(2, '0')).join(''); }
  catch { let hash = 2166136261; for (const byte of source) hash = Math.imul(hash ^ byte, 16777619); digest = (hash >>> 0).toString(16); }
  const key = 'shopflow.sku.' + digest;
  try { let value = localStorage.getItem(key); if (!value) { value = crypto.randomUUID?.() || ('sku-' + Date.now() + '-' + Math.random().toString(36).slice(2)); localStorage.setItem(key, value); } return value; }
  catch { return crypto.randomUUID?.() || ('sku-' + Date.now() + '-' + Math.random().toString(36).slice(2)); }
}
async function lookupSkuMapping(productId) {
  const linkMockup = document.getElementById('sku-link-mockup')?.value.trim() || '';
  if (!/^https:\/\//i.test(linkMockup)) return toast('Nhập Link mockup HTTPS chính xác trước khi tra.', 'warning');
  try {
    const result = await ideaRequest('/api/sku/lookup', { method: 'POST', body: JSON.stringify({ linkMockup }) });
    skuMappingPreview = { ...result, productId, linkMockup: result.linkMockup || linkMockup };
    document.getElementById('sku-link-mockup').value = skuMappingPreview.linkMockup;
    const found = result.existing?.sku;
    const historyMatches = Number(result.orderHistory?.matchCount || 0);
    const previewLabel = document.getElementById('sku-preview-result');
    if (historyMatches) {
      previewLabel.textContent = 'Đã thấy Link mockup trong ' + historyMatches + ' dòng đơn';
      document.getElementById('sku-confirm-box').innerHTML = '<div class="notice-box">Link này đã xuất hiện chính xác trong lịch sử đơn. ShopFlow chặn cấp SKU mới.</div>';
      return;
    }
    previewLabel.textContent = found ? 'Đã có ' + found + ' · dòng ' + result.existing.row : 'Đề xuất ' + result.suggestedSku + ' · tab ' + result.tab;
    document.getElementById('sku-confirm-box').innerHTML = '<label class="rights-confirm-inline"><input id="sku-link-confirm" type="checkbox"> Tôi đã đối chiếu Link mockup và xác nhận đúng sản phẩm này.</label><div class="notice-box">ShopFlow đã so khớp chính xác dữ liệu đơn hiện có, nhưng chưa xác nhận được phạm vi lịch sử đầy đủ. Hãy rà soát lịch sử đơn, rồi tick xác nhận bên dưới.</div><label class="rights-confirm-inline"><input id="sku-order-history-confirm" type="checkbox"> Tôi đã rà soát lịch sử đơn đầy đủ và không thấy sản phẩm này.</label><button type="button" class="btn btn-sm btn-primary" data-action="sku-confirm-mapping" data-id="' + esc(productId) + '">' + (found ? 'Xác nhận dùng SKU hiện có' : 'Xác nhận ghi SKU vào tab SKU') + '</button><small>Chỉ ghi hai ô SKU và Link mockup; gửi lại yêu cầu sẽ tra lại Link trước khi ghi.</small>';
  } catch (error) { skuMappingPreview = null; document.getElementById('sku-preview-result').textContent = 'Cần rà soát lịch sử hoặc cấu hình tab SKU'; document.getElementById('sku-confirm-box').innerHTML = '<div class="notice-box">' + esc(error.message || 'Không thể kiểm tra dữ liệu đơn và tab SKU.') + '</div>'; toast(error.message, 'error'); }
}
async function confirmSkuMapping(productId) {
  const preview = skuMappingPreview, linkMockup = document.getElementById('sku-link-mockup')?.value.trim() || '';
  if (!preview || preview.productId !== productId || preview.linkMockup !== linkMockup) return toast('Tra lại Link mockup trước khi xác nhận.', 'warning');
  if (!document.getElementById('sku-link-confirm')?.checked) return toast('Xác nhận Link mockup đúng sản phẩm trước khi tiếp tục.', 'warning');
  if (!document.getElementById('sku-order-history-confirm')?.checked) return toast('Rà soát lịch sử đơn và xác nhận trước khi cấp SKU.', 'warning');
  try {
    const requestId = await skuMappingRequestId(productId, linkMockup);
    const result = await ideaRequest('/api/sku/allocate', { method: 'POST', body: JSON.stringify({ productId, linkMockup, expectedSku: preview.suggestedSku, requestId, mappingConfirmed: true, orderHistoryReviewed: true, confirm: true }) });
    document.getElementById('modal-root').innerHTML = ''; await loadState(); toast(`${result.sku} đã được liên kết với sản phẩm${result.duplicate ? ' (đã có sẵn trong Sheet)' : ' và ghi vào tab SKU'}.`);
  } catch (error) { toast(error.message + (error.body?.status === 'needs_review' ? ' Tra lại Link mockup để đối chiếu; không bấm ghi lại khi chưa có kết quả.' : ''), 'error'); }
}
function ideaQuickView(item, index) {
  const tags = (item.tags || []).map(tag => `<span class="tag-chip">${esc(tag)}</span>`).join('') || '<span class="muted-inline">Chưa có tag được nhân viên nhập</span>';
  const images = [...new Set([...(item.imageUrls || []), item.imageUrl].map(value => localProductImage(value) || (/^https:\/\//i.test(String(value || '')) ? String(value) : '')).filter(Boolean))];
  const gallery = images.length ? `<div class="idea-photo-gallery">${images.map((url, i) => `<a href="${esc(url)}" target="_blank" rel="noreferrer"><img src="${esc(url)}" alt="Ảnh ${i + 1} đã lưu cục bộ" loading="lazy"></a>`).join('')}</div>` : '<div class="quickview-image idea-image-placeholder">Chưa có ảnh cục bộ</div>';
  modal('Xem nhanh ứng viên', 'Thông tin do nhân viên nhập; ảnh phải được tải lên và xác nhận quyền sử dụng.', `<div class="idea-quick-view">${gallery}<div><h3>${esc(item.title)}</h3><p><a href="${esc(safeUrl(item.sourceUrl))}" target="_blank" rel="noreferrer">Mở listing nguồn ↗</a></p><p>${esc(item.price!==null&&item.price!==undefined&&item.price!==''&&Number.isFinite(Number(item.price)) ? `${item.price} ${item.currency || ''}` : 'Giá không có dữ liệu')}</p><div class="idea-tags">${tags}</div><div class="idea-metrics-grid">${ideaProductMetrics(item)}</div><div class="notice-box">Badge: ${esc(item.criteriaEvaluation?.badge || 'Chưa xác minh')}</div>${ideaRuleBreakdown(item.criteriaEvaluation || evaluateIdeaCriteria(item))}<div class="notice-box">Nguồn provenance: ${esc(item.sourceType === 'etsy' ? 'Nguồn do nhân viên nhập' : 'Demo nội bộ')}.</div><button class="btn btn-sm" data-action="idea-generate-result" data-index="${index}" ${store().integrations?.copywriter?.configured ? '' : 'disabled'}>✦ AI tạo tên + title</button></div></div>`, `<button class="btn" data-action="close-modal">Đóng</button>`);
}
function ideaImageModal(product) {
  ideaImageDraft = { productId: product.id, originalFile: null, originalDataUrl: '', squareDataUrl: '' };
  modal('Chuẩn bị ảnh vuông 1:1', 'Giữ nguyên toàn bộ sản phẩm; chọn khoảng đệm để xem trước. Ảnh gốc được giữ riêng.', `<div class="image-tool"><div class="field full"><label for="idea-image-file">Chọn ảnh bạn có quyền sử dụng</label><input id="idea-image-file" type="file" accept="image/png,image/jpeg,image/webp"></div><label class="rights-confirm-inline"><input id="idea-image-rights" type="checkbox" ${product.rightsConfirmed ? 'checked' : ''}> Tôi xác nhận quyền sử dụng ảnh này cho listing</label><div class="field"><label for="idea-image-padding">Khoảng đệm quanh ảnh <span id="idea-image-padding-value">14%</span></label><input id="idea-image-padding" type="range" min="6" max="24" step="2" value="14"><small>Tăng khoảng đệm nếu sản phẩm sát mép. Toàn bộ ảnh gốc được thu nhỏ vừa khung, không cắt.</small></div><div class="image-preview-grid"><figure><figcaption>Ảnh gốc</figcaption><div class="image-preview-cell" id="idea-original-preview">Chọn file để xem</div><button class="btn btn-sm" data-action="idea-download-original" disabled>Tải ảnh gốc</button></figure><figure><figcaption>Ảnh vuông · nền trung tính</figcaption><div class="image-preview-cell" id="idea-square-preview">Sản phẩm được giữ trọn vẹn</div><button class="btn btn-sm" data-action="idea-download-square" disabled>Tải ảnh vuông</button></figure></div><div class="field"><label>Ảnh dùng cho listing nháp</label><select id="idea-image-choice"><option value="square">Ảnh vuông đã padding</option><option value="original">Ảnh gốc</option></select></div><div class="notice-box">Không cắt sản phẩm, đổi màu hoặc dùng AI mở rộng nền. Ảnh chỉ lưu sau khi bạn xác nhận quyền; bản gốc và bản vuông giữ riêng trong workspace local.</div></div>`, `<button class="btn" data-action="close-modal">Đóng</button><button class="btn btn-primary" data-action="idea-process-image" disabled>Thêm lề 1:1</button>`);
}
function updateTitleCount(input, count) {
  if (!input || !count) return;
  const n = Array.from(input.value || '').length;
  count.textContent = `${n}/136–150`;
  count.classList.toggle('is-valid', n >= 136 && n <= 150);
  count.classList.toggle('is-invalid', n > 0 && (n < 136 || n > 150));
}
function syncIdeaSearchValues() {
  const get = id => document.getElementById(id)?.value ?? '';
  ideaSearchValues = { source: get('idea-source') || 'etsy', sourceUrl: get('idea-source-url'), keyword: get('idea-keyword'), market: get('idea-market') || 'US', minPrice: get('idea-min-price'), maxPrice: get('idea-max-price'), productType: get('idea-type'), margin: get('idea-margin'), shipping: get('idea-shipping'), criteria: get('idea-criteria') };
}
async function ideaRequest(url, options = {}) {
  const response = await fetch(url, { ...options, headers: { 'content-type': 'application/json', ...(options.headers || {}) } });
  let body = {};
  try { body = await response.json(); } catch {}
  if (!response.ok) throw Object.assign(new Error(body.error || `HTTP ${response.status}`), { status: response.status, body });
  return body;
}
function manualIdeaSourceModal() {
  syncIdeaSearchValues();
  modal('Nhập listing đã kiểm tra', 'Chỉ nhập các trường bạn đã xem trực tiếp trên nguồn và có quyền sử dụng. Tiêu chí thiếu dữ liệu sẽ được giữ là chưa đủ dữ liệu.', `<div class="idea-edit-form" id="idea-source-result-form"><div class="field full"><label for="source-result-title">Title gốc</label><input id="source-result-title" required value="" placeholder="Sao chép title hiển thị trên listing"></div><div class="field full"><label for="source-result-url">URL listing HTTPS</label><input id="source-result-url" type="url" required value="${esc(ideaSearchValues.sourceUrl)}" placeholder="https://www.etsy.com/listing/…"></div><div class="field"><label for="source-result-type">Nguồn</label><select id="source-result-type"><option value="etsy" ${ideaSearchValues.source === 'etsy' ? 'selected' : ''}>Etsy</option><option value="manual" ${ideaSearchValues.source === 'manual' ? 'selected' : ''}>Nguồn khác</option></select></div><div class="field"><label for="source-result-market">Thị trường đích</label><input id="source-result-market" value="${esc(ideaSearchValues.market || 'US')}"></div><div class="field"><label for="source-result-product-type">Loại / danh mục hiển thị</label><input id="source-result-product-type" placeholder="Loại sản phẩm nguồn"></div><div class="field"><label for="source-result-price">Giá hiển thị</label><input id="source-result-price" type="number" min="0" step="0.01"></div><div class="field"><label for="source-result-cost">Chi phí tham chiếu</label><input id="source-result-cost" type="number" min="0" step="0.01"></div><div class="field"><label for="source-result-currency">Tiền tệ</label><input id="source-result-currency" maxlength="8" placeholder="USD"></div><div class="field full"><label for="source-result-image">URL ảnh mẫu để đối chiếu · tùy chọn</label><input id="source-result-image" type="url" placeholder="https://…"><small>Chỉ hiển thị để xem nguồn; muốn đưa vào listing phải xác nhận quyền rồi lưu qua công cụ ảnh.</small></div><div class="field full"><label for="source-result-tags">Tag hiển thị</label><input id="source-result-tags" placeholder="phân cách bằng dấu phẩy"></div><div class="field"><label for="source-result-badge">Badge nguồn</label><select id="source-result-badge"><option value="unknown">Chưa xác định</option><option value="Popular Now">Popular Now đã thấy</option><option value="Etsy's Pick">Etsy's Pick đã thấy</option><option value="Bestseller">Bestseller đã thấy</option><option value="missing">Đã kiểm tra · không có badge</option></select></div><div class="field"><label for="source-result-carts">In carts</label><input id="source-result-carts" type="number" min="0"></div><div class="field"><label for="source-result-created">Created</label><input id="source-result-created" type="date"></div><div class="field"><label for="source-result-sold">Sold 24H</label><input id="source-result-sold" type="number" min="0"></div><div class="field"><label for="source-result-total">Total Sold</label><input id="source-result-total" type="number" min="0"></div><div class="field"><label for="source-result-views">View 24H</label><input id="source-result-views" type="number" min="0"></div><div class="field"><label for="source-result-revenue">Revenue</label><input id="source-result-revenue" type="number" min="0" step="0.01"></div></div>`, `<button class="btn" data-action="close-modal">Hủy</button><button class="btn btn-primary" data-action="idea-save-source-result">Đối chiếu tiêu chí</button>`);
}
function saveManualIdeaSourceResult() {
  const get = id => document.getElementById(id)?.value.trim() || '';
  const title = get('source-result-title'), sourceUrl = get('source-result-url'), sourceType = get('source-result-type') || 'etsy';
  if (!title || !/^https:\/\//i.test(sourceUrl)) return toast('Cần title nguồn và URL listing HTTPS.', 'warning');
  try { const url = new URL(sourceUrl); if (sourceType === 'etsy' && !/(^|\.)etsy\.com$/i.test(url.hostname)) return toast('Nguồn Etsy cần URL thuộc etsy.com.', 'warning'); }
  catch { return toast('URL nguồn không hợp lệ.', 'warning'); }
  const imageUrl = get('source-result-image'); if (imageUrl && !/^https:\/\//i.test(imageUrl)) return toast('URL ảnh mẫu phải là HTTPS.', 'warning');
  const numberOrNull = id => get(id) === '' ? null : Number(get(id));
  const badge = get('source-result-badge');
  const createdValue = get('source-result-created');
  const item = { title, sourceUrl, imageUrl, imageUrls: imageUrl ? [imageUrl] : [], sourceType, market: get('source-result-market') || ideaSearchValues.market || 'US', productType: get('source-result-product-type'), cost: numberOrNull('source-result-cost'), price: numberOrNull('source-result-price'), currency: get('source-result-currency'), tags: get('source-result-tags').split(',').map(value => value.trim()).filter(Boolean).slice(0, 20), sourceSignals: ['Popular Now', "Etsy's Pick", 'Bestseller'].includes(badge) ? [badge] : [], signalState: badge === 'unknown' ? 'unknown' : 'available', inCarts: numberOrNull('source-result-carts'), createdAtSource: createdValue ? new Date(createdValue + 'T12:00:00').toISOString() : '', sold24h: numberOrNull('source-result-sold'), totalSold: numberOrNull('source-result-total'), view24h: numberOrNull('source-result-views'), revenue: numberOrNull('source-result-revenue'), revenueCurrency: get('source-result-currency'), internalName: '', titleTikTok: '', done: '', searchCriteria: { ...ideaSearchValues, ideaTabReadAt: IDEA_CRITERIA_READ_AT, criteriaVersion: IDEA_CRITERIA_VERSION, criteriaSnapshot: IDEA_PRIORITY_RULES } };
  item.criteriaEvaluation = evaluateIdeaCriteria(item);
  ideaSearchResults.unshift(item); ideaSelectedResults.clear(); ideaSearchMode = 'manual';
  document.getElementById('modal-root').innerHTML = ''; render();
}
async function runIdeaSearch() {
  syncIdeaSearchValues();
  if (!ideaSearchValues.keyword.trim() && !ideaSearchValues.sourceUrl.trim()) return toast('Nhập từ khóa hoặc URL nguồn trước.', 'warning');
  const runBody = { ...ideaSearchValues, source: ideaSearchValues.source || 'manual', isRun: false, ideaTabReadAt: IDEA_CRITERIA_READ_AT, criteriaVersion: IDEA_CRITERIA_VERSION, criteriaSnapshot: IDEA_PRIORITY_RULES };
  try {
    await ideaRequest('/api/products/request', { method: 'POST', body: JSON.stringify(runBody) });
    ideaSearchResults = []; ideaSelectedResults.clear(); ideaSearchMode = '';
    render();
    return toast('Đã lưu tiêu chí. Mở nguồn thủ công, nhập dữ liệu bạn được phép sử dụng rồi thêm ứng viên.', 'warning');
  } catch (error) { return toast('Không lưu được tiêu chí: ' + error.message, 'error'); }
}function enrichIdeaResult(item) { const enriched = { ...item, searchCriteria: { ...ideaSearchValues, ideaTabReadAt: IDEA_CRITERIA_SOURCE==='google-live'?IDEA_CRITERIA_READ_AT:'', criteriaVersion: IDEA_CRITERIA_SOURCE==='google-live'?IDEA_CRITERIA_VERSION:'google-read-unavailable', criteriaSnapshot: IDEA_CRITERIA_SOURCE==='google-live'?IDEA_CRITERIA_SNAPSHOT:[] }, imageUrls: item.imageUrls || [], inCarts: item.inCarts ?? null, createdAtSource: item.createdAtSource || '', sold24h: item.sold24h ?? null, totalSold: item.totalSold ?? null, view24h: item.view24h ?? null, revenue: item.revenue ?? null, revenueCurrency: item.revenueCurrency || '', done: item.done || '' }; enriched.criteriaEvaluation = evaluateIdeaCriteria(enriched); return enriched; }
async function finishIdeaRun(runId, payload) { try { await ideaRequest(`/api/products/request/${encodeURIComponent(runId)}`, { method: 'PATCH', body: JSON.stringify(payload) }); } catch (error) { toast(`Lưu trạng thái lượt tìm thất bại: ${error.message}`, 'warning'); } }
async function saveIdeaSearchRequest() {
  syncIdeaSearchValues();
  try {
    const result = await ideaRequest('/api/products/request', { method: 'POST', body: JSON.stringify({ ...ideaSearchValues }) });
    await loadState(); toast(result.notice || 'Đã lưu yêu cầu tìm kiếm.');
  } catch (error) { toast(error.message, 'error'); }
}
async function addSelectedIdeaResults() {
  const candidates = [...ideaSelectedResults].map(i => ideaSearchResults[i]).filter(Boolean);
  if (!candidates.length) return toast('Chọn ứng viên trước khi lưu.', 'warning');
  const payload = candidates.map(item => ({ listingId: item.listingId, title: item.title, etsyTitle: item.title, sourceUrl: item.sourceUrl, imageUrl: item.imageUrl, imageUrls: item.imageUrls, tags: item.tags, price: item.price, currency: item.currency, market: ideaSearchValues.market, productType: item.productType || '', cost: item.cost, sourceType: item.sourceType, internalName: item.internalName || '', titleTikTok: item.titleTikTok || '', searchCriteria: item.searchCriteria || { ...ideaSearchValues, ideaTabReadAt: IDEA_CRITERIA_READ_AT, criteriaVersion: IDEA_CRITERIA_VERSION, criteriaSnapshot: IDEA_PRIORITY_RULES }, criteriaEvaluation: item.criteriaEvaluation, sourceSignals: item.sourceSignals, signalState: item.signalState, inCarts: item.inCarts, createdAtSource: item.createdAtSource, sold24h: item.sold24h, totalSold: item.totalSold, view24h: item.view24h, revenue: item.revenue, revenueCurrency: item.revenueCurrency }));
  try {
    const result = await ideaRequest('/api/products/bulk-add', { method: 'POST', body: JSON.stringify({ candidates: payload }) });
    await loadState();
    const duplicateCount = result.duplicates?.length || 0;
    if (duplicateCount) toast(`${result.added.length} đã lưu; ${duplicateCount} title/link trùng hoặc thiếu dữ liệu vẫn còn trong kết quả để rà soát.`, 'warning');
    else toast(`${result.added.length} ứng viên đã đưa vào chờ duyệt.`);
    ideaSelectedResults.clear(); render();
  } catch (error) { toast(error.message, 'error'); }
}
async function exportSelectedIdeaProducts(ids = null, allowDuplicate = false) {
  const productIds = ids || [...document.querySelectorAll('.product-check:checked')].map(input => input.value);
  if (!productIds.length) return toast('Chọn sản phẩm đã lưu trước khi xuất.', 'warning');
  try {
    const response = await fetch('/api/products/export', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ productIds, allowDuplicate }) });
    if (response.status === 409) {
      const problem = await response.json(); ideaPendingExportIds = productIds;
      const rows = (problem.duplicates || []).map(item => `<li><strong>${esc(item.title || 'Sản phẩm đã xuất')}</strong><br><a href="${esc(safeUrl(item.sourceUrl))}" target="_blank" rel="noreferrer">${esc(item.sourceUrl || 'Mở lịch sử xuất')}</a> · ${esc(item.reason)}</li>`).join('');
      modal('Kiểm tra xuất trùng', 'Chưa tạo file. Xem lại listing ID/URL và xác nhận nếu vẫn cần tải bản nữa.', `<ul class="export-duplicate-list">${rows || '<li>Phạm vi sản phẩm đã xuất trước đó.</li>'}</ul><div class="notice-box">Đây chỉ tải file XLSX xuống máy; chưa ghi vào Google Sheet.</div>`, `<button class="btn" data-action="close-modal">Hủy</button><button class="btn btn-primary" data-action="idea-confirm-export-duplicates">Vẫn tải XLSX</button>`);
      return;
    }
    if (!response.ok) { let detail = {}; try { detail = await response.json(); } catch {} throw new Error(detail.error || `HTTP ${response.status}`); }
    const blob = await response.blob(); const disposition = response.headers.get('content-disposition') || ''; const filename = disposition.match(/filename="([^"]+)"/)?.[1] || 'idea-nail.xlsx';
    const anchor = document.createElement('a'); anchor.href = URL.createObjectURL(blob); anchor.download = filename; document.body.append(anchor); anchor.click(); anchor.remove(); setTimeout(() => URL.revokeObjectURL(anchor.href), 5000);
    document.getElementById('modal-root').innerHTML = ''; ideaPendingExportIds = []; await loadState(); toast('Đã tải XLSX 14 cột; Google Sheet chưa được ghi.');
  } catch (error) { toast(error.message || 'Không tạo được XLSX.', 'error'); }
}
function currentSavedNames(excludeId = '') { return store().products.filter(p => p.id !== excludeId).map(p => p.internalName || p.name).filter(Boolean); }
async function generateIdeaCopy({ sourceTitle, sourceUrl = '', sourceType = 'manual', tags = [], verifiedFacts = [], market = 'US', productId = '', excludeNames = [], excludeResultIndex = -1 }) {
  const currentRunNames = ideaSearchResults.filter((_, index) => index !== excludeResultIndex).map(item => item.internalName).filter(Boolean);
  const avoid = [...new Set([...currentSavedNames(productId), ...currentRunNames, ...excludeNames])];
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const result = await ideaRequest('/api/products/generate-copy', { method: 'POST', body: JSON.stringify({ sourceTitle, sourceUrl, sourceType, tags, verifiedFacts, market, productId, excludeNames: avoid }) });
      const name = String(result.copy?.internalName || '').trim(); const count = name.split(/\s+/u).filter(Boolean).length;
      if (count >= 2 && count <= 3 && !avoid.some(value => ideaNormalize(value) === ideaNormalize(name))) return result;
    } catch (error) {
      if (!/tr?ng t?n/i.test(error.message) || attempt === 2) throw error;
    }
  }
  throw new Error('AI ch?a t?o ???c t?n 2?3 t? duy nh?t sau 3 l?n. H?y s?a t?n th? c?ng.');
}
async function generateForResult(index) {
  const item = ideaSearchResults[index]; if (!item) return;
  try {
    const result = await generateIdeaCopy({ sourceTitle: item.title, sourceUrl: item.sourceUrl, sourceType: item.sourceType || ideaSearchValues.source, tags: item.tags || [], market: ideaSearchValues.market, excludeNames: ideaSearchResults.filter((_, i) => i !== index).map(x => x.internalName).filter(Boolean), excludeResultIndex: index });
    item.internalName = result.copy.internalName; item.titleTikTok = result.copy.titleTikTok; item.copyLength = result.copy.titleLength;
    modal('AI đã tạo bản nháp', 'Kiểm tra dữ kiện và quyền nội dung trước khi lưu hoặc duyệt.', `<div class="copy-review"><p><strong>Tên nội bộ</strong><br>${esc(item.internalName)}</p><p><strong>Title TikTok · ${result.copy.titleLength} ký tự</strong><br>${esc(item.titleTikTok)}</p><div class="notice-box">AI dùng title/tag nguồn làm gợi ý; nhân viên phải kiểm tra từng mô tả. Không có cam kết SEO.</div></div>`, `<button class="btn" data-action="close-modal">Đóng</button><button class="btn btn-primary" data-action="idea-select-result" data-index="${index}">Chọn kết quả để lưu</button>`);
    toast('AI đã tạo bản nháp. Nhân viên cần rà soát facts trước khi duyệt.');
  } catch (error) { toast(error.message, 'error'); }
}
async function generateForSaved(productId, market = '') {
  const product = store().products.find(p => p.id === productId); if (!product) return;
  try {
    const result = await generateIdeaCopy({ productId, sourceTitle: product.etsyTitle || product.name, sourceUrl: product.sourceUrl, sourceType: product.sourceType || 'manual', tags: product.tags || [], verifiedFacts: product.verifiedFacts || [], market: market || product.market || 'US' });
    const byMarket = { ...(product.titleTikTokByMarket || {}), [result.copy.market]: result.copy.titleTikTok };
    await ideaRequest(`/api/products/${encodeURIComponent(productId)}`, { method: 'PATCH', body: JSON.stringify({ name: result.copy.internalName, internalName: result.copy.internalName, titleTikTok: result.copy.titleTikTok, titleTikTokByMarket: byMarket }) });
    await loadState(); toast(`Đã lưu tên ngắn và title ${result.copy.market} (${result.copy.titleLength} ký tự). Cần người duyệt.`);
  } catch (error) { toast(error.message, 'error'); }
}
function readModalProductForm(productId = '') {
  const get = id => document.getElementById(id)?.value?.trim() || '';
  const titleTikTok = get('idea-edit-tiktok-title');
  return { name: get('idea-edit-name') || get('idea-edit-etsy-title'), internalName: get('idea-edit-name'), etsyTitle: get('idea-edit-etsy-title'), titleTikTok, sourceUrl: get('idea-edit-url'), source: get('idea-edit-source') === 'etsy' ? 'Etsy · nhân viên nhập' : 'Nguồn do nhân viên nhập', sourceType: get('idea-edit-source'), market: get('idea-edit-market'), cost: get('idea-edit-cost'), targetPrice: get('idea-edit-price'), tags: get('idea-edit-tags').split(',').map(x => x.trim()).filter(Boolean), verifiedFacts: get('idea-edit-facts').split(/\r?\n/).map(x => x.trim()).filter(Boolean), rights: get('idea-edit-rights') || 'Cần xác nhận quyền sử dụng ảnh/mô tả', rightsConfirmed: Boolean(document.getElementById('idea-edit-rights-confirmed')?.checked), ...(productId ? { id: productId } : {}) };
}
async function saveIdeaProduct() {
  const form = document.getElementById('idea-product-form'); const id = form?.dataset.id || '';
  const data = readModalProductForm(id); const titleCount = Array.from(data.titleTikTok).length; const words = data.internalName.split(/\s+/).filter(Boolean).length;
  if (!data.etsyTitle || !data.sourceUrl) return toast('Title nguồn và URL HTTPS là bắt buộc.', 'warning');
  if (data.titleTikTok && (titleCount < 136 || titleCount > 150)) return toast(`Title hiện có ${titleCount} ký tự; cần 136–150 theo quy trình nội bộ.`, 'warning');
  if (data.internalName && (words < 2 || words > 3)) return toast('Tên nội bộ cần 2–3 từ.', 'warning');
  try {
    if (id) await ideaRequest(`/api/products/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(data) });
    else await ideaRequest('/api/products', { method: 'POST', body: JSON.stringify(data) });
    document.getElementById('modal-root').innerHTML = ''; await loadState(); toast('Đã lưu ứng viên. Quyền nội dung cần được xác nhận trước khi duyệt.');
  } catch (error) { toast(error.message, 'error'); }
}
async function generateInModal() {
  const data = readModalProductForm(); if (!data.etsyTitle) return toast('Nhập title nguồn trước khi tạo copy.', 'warning');
  if (isEtsySource(data.sourceType, data.sourceUrl)) return toast('Không gửi nội dung Etsy vào AI khi chưa có quyền phù hợp.', 'warning');
  const button = document.querySelector('[data-action="idea-generate-modal"]'); if (button) button.disabled = true;
  try {
    const result = await generateIdeaCopy({ sourceTitle: data.etsyTitle, sourceUrl: data.sourceUrl, sourceType: data.sourceType, tags: data.tags, verifiedFacts: data.verifiedFacts, market: data.market });
    document.getElementById('idea-edit-name').value = result.copy.internalName;
    document.getElementById('idea-edit-tiktok-title').value = result.copy.titleTikTok;
    updateTitleCount(document.getElementById('idea-edit-tiktok-title'), document.getElementById('idea-edit-title-count'));
    toast('AI đã tạo nội dung nháp; hãy kiểm tra facts và title trước khi lưu.');
  } catch (error) { toast(error.message, 'error'); }
  finally { if (button) button.disabled = false; }
}
function rightsConfirmationModal(productId) {
  const product = store().products.find(p => p.id === productId); if (!product) return;
  modal('Xác nhận quyền nội dung', 'Chỉ duyệt khi shop có quyền dùng ảnh và mô tả.', `<div class="notice-box">${esc(product.etsyTitle || product.name)}<br><br>${esc(product.rights || 'Quyền sử dụng chưa mô tả.')}</div><label class="rights-confirm-large"><input id="confirm-rights-approve" type="checkbox"> Tôi đã xác minh quyền dùng ảnh/mô tả cho TikTok Shop.</label>`, `<button class="btn" data-action="close-modal">Hủy</button><button class="btn btn-primary" data-action="idea-confirm-approve" data-id="${esc(productId)}">Xác nhận và duyệt</button>`);
}
async function confirmIdeaApproval(productId) {
  if (!document.getElementById('confirm-rights-approve')?.checked) return toast('Bật xác nhận quyền trước khi duyệt.', 'warning');
  try { await ideaRequest(`/api/products/${encodeURIComponent(productId)}/review`, { method: 'POST', body: JSON.stringify({ status: 'approved', rightsConfirmed: true }) }); document.getElementById('modal-root').innerHTML = ''; await loadState(); toast('Ứng viên đã duyệt trong workspace demo.'); }
  catch (error) { toast(error.message, 'error'); }
}
function bulkRightsConfirmation() {
  const selected = [...document.querySelectorAll('.product-check:checked')].map(input => store().products.find(p => p.id === input.value)).filter(Boolean);
  if (!selected.length) return toast('Chọn ứng viên trước.', 'warning');
  modal('Duyệt các ứng viên đã chọn', `${selected.length} ứng viên · xác nhận quyền cho từng dòng đã rà soát.`, `<div class="bulk-rights-list">${selected.map(p => `<div><strong>${esc(p.internalName || p.name)}</strong><span>${esc(p.rights || 'Chưa xác nhận')}</span></div>`).join('')}</div><label class="rights-confirm-large"><input id="confirm-rights-bulk" type="checkbox"> Tôi đã xác minh quyền nội dung cho tất cả ứng viên phía trên.</label>`, `<button class="btn" data-action="close-modal">Hủy</button><button class="btn btn-primary" data-action="idea-confirm-bulk">Xác nhận và duyệt ${selected.length}</button>`);
}
async function confirmBulkApproval() {
  if (!document.getElementById('confirm-rights-bulk')?.checked) return toast('Xác nhận quyền trước khi duyệt.', 'warning');
  const selected = [...document.querySelectorAll('.product-check:checked')].map(input => input.value);
  try { for (const id of selected) await ideaRequest(`/api/products/${encodeURIComponent(id)}/review`, { method: 'POST', body: JSON.stringify({ status: 'approved', rightsConfirmed: true }) }); document.getElementById('modal-root').innerHTML = ''; await loadState(); toast(`Đã duyệt ${selected.length} ứng viên trong workspace demo.`); }
  catch (error) { toast(error.message, 'error'); }
}
function downloadDataUrl(dataUrl, fileName) {
  const a = document.createElement('a'); a.href = dataUrl; a.download = fileName; document.body.appendChild(a); a.click(); a.remove();
}
function showDataUrlPreview(dataUrl, targetId, alt) {
  const target = document.getElementById(targetId); if (!target) return;
  target.innerHTML = `<img src="${dataUrl}" alt="${esc(alt)}">`;
}
async function processImageDraft() {
  if (!ideaImageDraft?.originalFile) return toast('Chọn ảnh trước.', 'warning');
  const file = ideaImageDraft.originalFile;
  if (file.size > 8_000_000) return toast('Ảnh gốc phải nhỏ hơn 8 MB.', 'warning');
  if (!document.getElementById('idea-image-rights')?.checked) return toast('Xác nhận quyền sử dụng ảnh trước khi xử lý.', 'warning');
  const image = new Image(); image.src = ideaImageDraft.originalDataUrl;
  try { await image.decode(); } catch { return toast('Không đọc được ảnh; thử PNG, JPEG hoặc WebP khác.', 'error'); }
  const canvas = document.createElement('canvas'); canvas.width = 1024; canvas.height = 1024;
  const ctx = canvas.getContext('2d'); ctx.fillStyle = '#f7f8f6'; ctx.fillRect(0, 0, 1024, 1024);
  const margin = (Number(document.getElementById('idea-image-padding')?.value || 14) / 100) * 1024; const scale = Math.min((1024 - margin * 2) / image.width, (1024 - margin * 2) / image.height);
  const width = image.width * scale, height = image.height * scale;
  ctx.drawImage(image, (1024 - width) / 2, (1024 - height) / 2, width, height);
  ideaImageDraft.squareDataUrl = canvas.toDataURL('image/jpeg', 0.92);
  showDataUrlPreview(ideaImageDraft.squareDataUrl, 'idea-square-preview', 'Ảnh vuông');
  document.querySelector('[data-action="idea-download-square"]').disabled = false;
  const save = document.querySelector('[data-action="idea-save-images"]'); if (save) save.disabled = false;
  const footer = document.querySelector('[data-action="idea-process-image"]'); if (footer) footer.disabled = true;
  toast('Đã thêm khoảng trống 1:1; nội dung sản phẩm không bị cắt hoặc đổi.');
}
function imageFileToDataUrl(file) { return new Promise((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(String(reader.result)); reader.onerror = reject; reader.readAsDataURL(file); }); }
async function saveIdeaImages(productId) {
  if (!ideaImageDraft?.squareDataUrl || !ideaImageDraft.originalDataUrl) return toast('Tạo bản vuông trước khi lưu.', 'warning');
  const rightsConfirmed = Boolean(document.getElementById('idea-image-rights')?.checked);
  if (!rightsConfirmed) return toast('Cần xác nhận quyền ảnh.', 'warning');
  const choice = document.getElementById('idea-image-choice')?.value || 'square';
  try {
    await ideaRequest(`/api/products/${encodeURIComponent(productId)}/images`, { method: 'POST', body: JSON.stringify({ rightsConfirmed, selected: choice, original: { dataUrl: ideaImageDraft.originalDataUrl }, square: { dataUrl: ideaImageDraft.squareDataUrl } }) });
    await ideaRequest(`/api/products/${encodeURIComponent(productId)}`, { method: 'PATCH', body: JSON.stringify({ rightsConfirmed: true }) });
    document.getElementById('modal-root').innerHTML = ''; await loadState(); toast('Đã lưu ảnh gốc và bản vuông trong workspace local.');
  } catch (error) { toast(error.message, 'error'); }
}
async function openSavedImage(productId) {
  const product = store().products.find(p => p.id === productId); if (!product) return;
  ideaImageModal(product);
  const file = document.getElementById('idea-image-file');
  file?.addEventListener('change', async () => {
    const chosen = file.files?.[0]; if (!chosen) return;
    if (!/^image\/(png|jpeg|webp)$/.test(chosen.type)) return toast('Chỉ chọn PNG, JPEG hoặc WebP.', 'warning');
    if (chosen.size > 8_000_000) return toast('Ảnh gốc phải nhỏ hơn 8 MB.', 'warning');
    ideaImageDraft.originalFile = chosen; ideaImageDraft.originalDataUrl = await imageFileToDataUrl(chosen); ideaImageDraft.squareDataUrl = '';
    showDataUrlPreview(ideaImageDraft.originalDataUrl, 'idea-original-preview', 'Ảnh gốc');
    document.querySelector('[data-action="idea-download-original"]').disabled = false;
    document.querySelector('[data-action="idea-process-image"]').disabled = false;
    document.querySelector('[data-action="idea-download-square"]').disabled = true;
    document.getElementById('idea-square-preview').textContent = 'Bấm “Thêm lề 1:1” để xem trước';
  });
  document.querySelector('[data-action="idea-process-image"]')?.addEventListener('click', processImageDraft);
  const footer = document.querySelector('#modal-root [data-action="close-modal"]')?.parentElement;
  if (footer && !footer.querySelector('[data-action="idea-save-images"]')) {
    const button = document.createElement('button'); button.className = 'btn btn-primary'; button.dataset.action = 'idea-save-images'; button.textContent = 'Lưu ảnh gốc + bản vuông'; button.disabled = true; footer.insertBefore(button, footer.firstChild);
  }
}
function discoveryListingSaveClick() { return saveDiscoveryListing(false); }
async function saveDiscoveryListing(publishDemo = false) {
  const id = document.querySelector('#listing-form')?.dataset.id; const product = store().products.find(p => p.id === id); if (!product) return;
  const shopIds = [...document.querySelectorAll('#listing-form input[name="shopIds"]:checked')].map(input => input.value);
  if (!shopIds.length) return toast('Chọn ít nhất một shop đích.', 'warning');
  const shopTitles = Object.fromEntries([...document.querySelectorAll('[data-shop-title]')].map(input => [input.dataset.shopTitle, input.value.trim()]));
  const shopPrices = Object.fromEntries([...document.querySelectorAll('[data-shop-price]')].map(input => [input.dataset.shopPrice, input.value]));
  const shopLimits = Object.fromEntries([...document.querySelectorAll('[data-shop-limit]')].map(input => [input.dataset.shopLimit, input.value]));
  const invalid = shopIds.find(shopId => { const n = Array.from(shopTitles[shopId] || '').length; return n < 136 || n > 150; });
  if (invalid) return toast(`Title của shop ${store().shops.find(s => s.id === invalid)?.name || invalid} phải có 136–150 ký tự.`, 'warning');
  if (publishDemo && !product.rightsConfirmed) return toast('Xác nhận quyền nội dung trước khi đăng listing demo.', 'warning');
  if (publishDemo && !confirm(`Xác nhận đăng ${product.name} vào ${shopIds.length} shop trong Seller Center giả lập local? Không có listing thật nào được tạo.`)) return;
  try {
    const payload = { shopIds, shopPrices, shopLimits, shopTitles, title: shopTitles[shopIds[0]], status: 'draft · demo' };
    await ideaRequest(`/api/products/${encodeURIComponent(id)}/listing`, { method: 'POST', body: JSON.stringify(payload) });
    if (publishDemo) {
      const requestKey = `shopflow-listing-request:${id}:${[...shopIds].sort().join(',')}`;
      let requestId = localStorage.getItem(requestKey);
      if (!requestId) { requestId = crypto.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`; localStorage.setItem(requestKey, requestId); }
      const run = await ideaRequest('/api/demo/listings/publish', { method: 'POST', body: JSON.stringify({ productId: id, shopIds, requestId, confirm: true }) });
      document.getElementById('modal-root').innerHTML = ''; await loadState(); toast('Đã xếp listing demo vào hàng đợi.'); window.watchDemoRun(run.runId, 'Simulator đã xác nhận kết quả listing.');
    } else {
      document.getElementById('modal-root').innerHTML = ''; await loadState(); toast('Đã lưu preview listing theo shop; chưa đăng.');
    }
  } catch (error) { toast(error.message, 'error'); }
}
function promptSearchValues(requestId) {
  const saved = store().searchRequests.find(item => item.id === requestId); if (!saved) return;
  ideaSearchValues = { ...ideaSearchValues, source: saved.source || 'etsy', sourceUrl: saved.sourceUrl || '', keyword: saved.keyword || '', market: saved.market || 'US', minPrice: saved.minPrice || '', maxPrice: saved.maxPrice || '', productType: saved.productType || '', margin: saved.margin || '', shipping: saved.shipping || '', criteria: saved.criteria || '' };
  ideaSearchResults = []; ideaSearchMode = ''; render();
}
document.addEventListener('input', event => {
  if (event.target.closest('#idea-search-form')) { syncIdeaSearchValues(); refreshManualEtsySearchLink(); }
  if (event.target.id === 'idea-image-padding') { const label = document.getElementById('idea-image-padding-value'); if (label) label.textContent = `${event.target.value}%`; }
  if (event.target.id === 'idea-edit-tiktok-title') updateTitleCount(event.target, document.getElementById('idea-edit-title-count'));
  const shopTitle = event.target.closest('[data-shop-title]'); if (shopTitle) updateTitleCount(shopTitle, document.querySelector(`[data-title-counter="${CSS.escape(shopTitle.dataset.shopTitle)}"]`));
});
document.addEventListener('change', event => {
  if (event.target.id === 'product-status') { state.productStatus = event.target.value; render(); }
  if (event.target.id === 'product-query') { state.productQuery = event.target.value; }
  if (event.target.matches('[data-idea-result]')) { const index = Number(event.target.dataset.ideaResult); if (event.target.checked) ideaSelectedResults.add(index); else ideaSelectedResults.delete(index); render(); }
  if (event.target.matches('[data-rights-product]')) { const product = store().products.find(p => p.id === event.target.dataset.rightsProduct); if (product) patchProductRights(product, event.target.checked); }
});
async function patchProductRights(product, confirmed) {
  try { await ideaRequest(`/api/products/${encodeURIComponent(product.id)}`, { method: 'PATCH', body: JSON.stringify({ rightsConfirmed: confirmed }) }); await loadState(); toast(confirmed ? 'Quyền nội dung đã được ghi nhận cho ứng viên này.' : 'Đã bỏ xác nhận quyền nội dung.', confirmed ? 'success' : 'warning'); }
  catch (error) { toast(error.message, 'error'); }
}
document.addEventListener('submit', async event => {
  if (event.target.id === 'idea-search-form') { event.preventDefault(); await saveIdeaSearchRequest(); }
});
document.addEventListener('click', async event => {
  const target = event.target.closest('[data-action]'); if (!target) return;
  const action = target.dataset.action;
  const ownActions = new Set(['idea-run-search','idea-save-search','idea-save-selected','idea-rerun-search','idea-quick-view','idea-generate-result','idea-select-result','idea-generate-saved','idea-save-product','idea-generate-modal','idea-image-tool','idea-process-image','idea-download-original','idea-download-square','idea-save-images','idea-generate-shop-title','idea-confirm-approve','idea-confirm-bulk','idea-export-selected','idea-confirm-export-duplicates','save-listing','publish-demo-listing','add-product','edit-product','prepare-listing','review-product','bulk-review','sku-lookup','sku-confirm-mapping','idea-add-source-result','idea-save-source-result']);
  if (!ownActions.has(action)) return;
  if (['idea-generate-result','idea-generate-saved','idea-generate-modal','idea-generate-shop-title'].includes(action)) {
    let sourceType = '', sourceUrl = '';
    if (action === 'idea-generate-result') {
      const item = ideaSearchResults[Number(target.dataset.index)] || {};
      sourceType = item.sourceType || ideaSearchValues.source; sourceUrl = item.sourceUrl || ideaSearchValues.sourceUrl;
    } else if (action === 'idea-generate-modal') {
      const data = readModalProductForm(); sourceType = data.sourceType; sourceUrl = data.sourceUrl;
    } else {
      const product = store().products.find(item => item.id === target.dataset.id);
      sourceType = product?.sourceType || ''; sourceUrl = product?.sourceUrl || '';
    }
    if (isEtsySource(sourceType, sourceUrl)) return toast('Không gửi nội dung Etsy vào AI khi chưa có quyền phù hợp.', 'warning');
  }
  if (action === 'review-product' && target.dataset.status !== 'approved') return;
  if (action === 'review-product') { const p = store().products.find(item => item.id === target.dataset.id); if (p?.rightsConfirmed) return; }
  event.preventDefault(); event.stopImmediatePropagation();
  try {
    if (action === 'idea-run-search') return await runIdeaSearch();
    if (action === 'idea-add-source-result') return manualIdeaSourceModal();
    if (action === 'idea-save-source-result') return saveManualIdeaSourceResult();
    if (action === 'idea-save-search') return await saveIdeaSearchRequest();
    if (action === 'idea-save-selected') return await addSelectedIdeaResults();
    if (action === 'idea-export-selected') return await exportSelectedIdeaProducts();
    if (action === 'idea-confirm-export-duplicates') return await exportSelectedIdeaProducts(ideaPendingExportIds, true);
    if (action === 'idea-rerun-search') { promptSearchValues(target.dataset.id); return await runIdeaSearch(); }
    if (action === 'idea-quick-view') return ideaQuickView(ideaSearchResults[Number(target.dataset.index)], Number(target.dataset.index));
    if (action === 'idea-generate-result') return await generateForResult(Number(target.dataset.index));
    if (action === 'idea-select-result') { const index = Number(target.dataset.index); ideaSelectedResults.add(index); document.getElementById('modal-root').innerHTML = ''; render(); return; }
    if (action === 'idea-generate-saved') return await generateForSaved(target.dataset.id);
    if (action === 'idea-save-product') return await saveIdeaProduct();
    if (action === 'idea-generate-modal') return await generateInModal();
    if (action === 'add-product') return discoveryProductEditModal();
    if (action === 'edit-product') return discoveryProductEditModal(store().products.find(p => p.id === target.dataset.id));
    if (action === 'prepare-listing') return discoveryListingModal(store().products.find(p => p.id === target.dataset.id));
    if (action === 'sku-lookup') return await lookupSkuMapping(target.dataset.id);
    if (action === 'sku-confirm-mapping') return await confirmSkuMapping(target.dataset.id);
    if (action === 'save-listing') return await discoveryListingSaveClick();
    if (action === 'publish-demo-listing') return await saveDiscoveryListing(true);
    if (action === 'idea-generate-shop-title') {
      const product = store().products.find(p => p.id === target.dataset.id); if (!product) return;
      const result = await generateIdeaCopy({ productId: product.id, sourceTitle: product.etsyTitle || product.name, tags: product.tags || [], verifiedFacts: product.verifiedFacts || [], market: target.dataset.market });
      const field = document.querySelector(`[data-shop-title="${CSS.escape(target.dataset.shopId)}"]`); if (field) { field.value = result.copy.titleTikTok; updateTitleCount(field, document.querySelector(`[data-title-counter="${CSS.escape(target.dataset.shopId)}"]`)); }
      toast(`Title ${target.dataset.market} đã tạo · ${result.copy.titleLength} ký tự. Kiểm tra facts.`); return;
    }
    if (action === 'review-product') return rightsConfirmationModal(target.dataset.id);
    if (action === 'bulk-review') return bulkRightsConfirmation();
    if (action === 'idea-confirm-approve') return await confirmIdeaApproval(target.dataset.id);
    if (action === 'idea-confirm-bulk') return await confirmBulkApproval();
    if (action === 'idea-image-tool') return await openSavedImage(target.dataset.id);
    if (action === 'idea-process-image') return await processImageDraft();
    if (action === 'idea-download-original' && ideaImageDraft?.originalDataUrl) return downloadDataUrl(ideaImageDraft.originalDataUrl, 'product-original');
    if (action === 'idea-download-square' && ideaImageDraft?.squareDataUrl) return downloadDataUrl(ideaImageDraft.squareDataUrl, 'product-square-1x1.jpg');
    if (action === 'idea-save-images') return await saveIdeaImages(ideaImageDraft?.productId);
      } catch (error) { toast(error.message || 'Không thể hoàn tất thao tác.', 'error'); }
});


