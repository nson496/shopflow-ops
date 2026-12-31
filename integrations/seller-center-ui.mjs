import { classifySellerCenterNotice } from './seller-center-notification-policy.mjs';
import { locateOrdersTable } from './order-table-structure.mjs';

const FIELD_ALIASES = {
  orderId: ['order id', 'order number', 'order no', 'order #', 'order', 'id đơn hàng', 'mã đơn hàng', 'id del pedido', 'número de pedido', 'pedido'],
  status: ['status', 'order status', 'trạng thái đơn hàng', 'trạng thái đơn', 'trạng thái', 'estado del pedido', 'estado'],
  placedAt: ['order date', 'created time', 'order time'],
  lineId: ['line item id', 'order item id', 'order line id'],
  product: ['product', 'product name'],
  variant: ['variation', 'variant', 'variation name'],
  sku: ['seller sku', 'sku'],
  quantity: ['quantity', 'qty'],
  tracking: ['tracking number', 'tracking'],
  label: ['shipping label', 'label']
};

const normalize = value => String(value || '').replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim().toLocaleLowerCase('en');
const awaitingShipmentLabels = new Set(['awaiting shipment', 'to ship', 'ready to ship']);
const summaryStatuses = new Set([...awaitingShipmentLabels, 'awaiting collection', 'shipped', 'in transit', 'delivered', 'completed', 'cancelled', 'canceled', 'on hold', 'awaiting payment']);
const localizedStatuses = {
  'chờ gửi': 'awaiting shipment',
  'chờ lấy hàng': 'awaiting collection',
  'đã gửi': 'shipped',
  'đang vận chuyển': 'in transit',
  'đã giao': 'delivered',
  'hoàn tất': 'completed',
  'đã hủy': 'canceled',
  'chờ thanh toán': 'awaiting payment',
  'pendiente de envío': 'awaiting shipment',
  'listo para enviar': 'awaiting shipment',
  'pendiente de recogida': 'awaiting collection',
  'enviado': 'shipped',
  'en tránsito': 'in transit',
  'entregado': 'delivered',
  'completado': 'completed',
  'cancelado': 'canceled',
  'pendiente de pago': 'awaiting payment'
};
const normalizedOrderStatus = raw => {
  const label = normalize(raw);
  return Object.hasOwn(localizedStatuses, label) ? localizedStatuses[label] : label;
};
const matchesRequestedStatus = (status, wanted) => {
  const label = normalizedOrderStatus(status);
  return !wanted || (wanted === 'awaiting shipment' ? awaitingShipmentLabels.has(label) : label === wanted);
};
function orderIdFromSummaryCell(value) {
  // The Seller Center list combines its order ID and timestamp in one cell.
  // This strict fallback is for preview only; ambiguous cells must stop.
  const ids = [...new Set([...String(value || '').matchAll(/(?<!\d)\d{15,24}(?!\d)/g)].map(match => match[0]))];
  if (ids.length !== 1) throw fail('SELLER_CENTER_ORDER_ID_AMBIGUOUS', 'Không đọc được duy nhất ID Order trong cột Order; dừng để kiểm tra giao diện.');
  return ids[0];
}
export function sameOrderSnapshot(left, right) {
  if (left.length !== right.length) return false;
  const signature = rows => rows.map(row => `${row.orderId}\u001f${row.status}\u001f${row.placedAt}`).sort();
  const a = signature(left);
  const b = signature(right);
  return a.every((value, index) => value === b[index]);
}
const challengeText = /captcha|verify (?:that )?you are human|human verification|verify your identity|identity verification|security verification|verification required|verify to continue|prove it'?s you|confirm your identity|additional verification|security check|re[- ]?enter your password|2fa|two[- ]factor|one[- ]time password|security code|sign in(?: again| to continue)?|log in(?: again| to continue)?|login required|suspicious activity|unusual activity|access denied|page not found|something went wrong|xác minh danh tính|xác minh tài khoản|xác minh bảo mật|xác nhận danh tính|xác thực hai lớp|đăng nhập lại|nhập lại mật khẩu|hoạt động đáng ngờ|hoạt động bất thường/i;

function hostsList(value) {
  return [...new Set((Array.isArray(value) ? value : String(value || '').split(','))
    .map(item => String(item || '').trim().toLowerCase())
    .filter(item => item.length <= 253 && item.split('.').length >= 2
      && item.split('.').every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))))];
}

function fail(code, message) { return Object.assign(new Error(message), { code }); }

function cssString(value) {
  return String(value || '').replace(/[\\"\u0000-\u001f\u007f]/g, char => char === '\\' ? '\\\\' : char === '"' ? '\\"' : `\\${char.charCodeAt(0).toString(16)} `);
}

function elementText(handle) {
  return handle.evaluate(element => String(element.innerText || element.textContent || '').replace(/\s+/g, ' ').trim());
}

function roleSelector(role, name) {
  const filters = [`role="${cssString(role)}"`];
  if (typeof name === 'string') filters.push(`name="${cssString(name)}"`);
  return `::-p-aria([${filters.join('][')}])`;
}

function puppeteerRoleLocator(root, role, options = {}, snapshot = false) {
  const name = options.name;
  const resolveHandles = async () => {
    const queryRoot = typeof root === 'function' ? await root() : root;
    if (typeof queryRoot?.$$ !== 'function') return [];
    let handles = await queryRoot.$$(roleSelector(role, name instanceof RegExp ? undefined : name));
    if (name instanceof RegExp) {
      const selected = [];
      for (const handle of handles) {
        const accessibleText = await handle.evaluate(element => String(element.getAttribute('aria-label') || element.innerText || element.textContent || '').replace(/\s+/g, ' ').trim());
        if (name.test(accessibleText)) selected.push(handle);
        name.lastIndex = 0;
      }
      handles = selected;
    }
    return handles;
  };
  // Reuse a table's handles only within one snapshot. Navigation and actions
  // always resolve fresh controls, and the next snapshot gets its own locator.
  let snapshotHandles;
  const query = () => snapshot ? (snapshotHandles ??= resolveHandles()) : resolveHandles();
  const element = index => {
    const handleAt = async () => (await query())[index] || null;
    return {
      async innerText() { const handle = await handleAt(); return handle ? handle.evaluate(node => String(node.innerText || node.textContent || '')) : ''; },
      async elementHandle() { return handleAt(); },
      async isVisible() { const handle = await handleAt(); return handle ? handle.evaluate(node => { const style = getComputedStyle(node); const box = node.getBoundingClientRect(); return style.display !== 'none' && style.visibility !== 'hidden' && box.width > 0 && box.height > 0; }) : false; },
      async isDisabled() { const handle = await handleAt(); return handle ? handle.evaluate(node => node.matches(':disabled') || node.getAttribute('aria-disabled') === 'true') : true; },
      async click() { const handle = await handleAt(); if (!handle) throw new Error('Accessible element is no longer present.'); await handle.click(); },
      getByRole(innerRole, innerOptions = {}) { return puppeteerRoleLocator(handleAt, innerRole, innerOptions, snapshot); }
    };
  };
  return {
    async count() { return (await query()).length; },
    nth(index) { return element(index); },
    first() { return element(0); },
    async elementHandle(index = 0) { return (await query())[index] || null; },
    async allTextContents() { return Promise.all((await query()).map(elementText)); },
    async isVisible() { return element(0).isVisible(); },
    async isDisabled() { return element(0).isDisabled(); },
    async click() { return element(0).click(); }
  };
}

function roleLocator(root, role, options = {}) {
  if (typeof root?.getByRole === 'function') return root.getByRole(role, options);
  if (typeof root?.$$ === 'function') return puppeteerRoleLocator(root, role, options);
  throw new Error('Puppeteer role locator is unavailable.');
}

async function challengeTextFound(page) {
  if (typeof page?.getByText === 'function') return (await page.getByText(challengeText).count()) > 0;
  if (typeof page?.$$ !== 'function') return false;
  if (typeof page.evaluate === 'function') {
    return page.evaluate(function onPage(pattern){
    // Search for challenge terms in the browser. No page or customer text leaves this check.
    const re = new RegExp(pattern,'i');
    if (re.test(document.title)) return true;
    const inspect = root => {
      for (const heading of root.querySelectorAll('h1,h2,h3,h4,h5,h6,[role="heading"]')) {
        if (re.test(heading.innerText || heading.textContent || '')) return true;
      }
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (node.nodeType === Node.TEXT_NODE && !node.parentElement?.closest('script,style,noscript,template') && re.test(node.data)) return true;
        if (node.shadowRoot && inspect(node.shadowRoot)) return true;
      }
      return false;
    };
    return inspect(document);
  }, challengeText.source);
  }
  const terms = ['captcha', 'verify you are human', 'human verification', 'security verification', 'verify your identity', 'identity verification', 'verification required', 'verify to continue', 'security check', 'two-factor', 'one-time password', 'security code', 'sign in again', 'log in again', 'sign in to continue', 'log in to continue', 'suspicious activity', 'unusual activity', 'access denied', 'page not found', 'something went wrong', 'xác minh danh tính', 'xác minh tài khoản', 'đăng nhập lại', 'hoạt động đáng ngờ'];
  for (const term of terms) {
    const titleCase = term.replace(/\b[a-z]/g, character => character.toUpperCase());
    for (const value of new Set([term, term.toUpperCase(), titleCase])) {
      const selector = '::-p-text("' + cssString(value) + '")';
      if ((await page.$$(selector)).length) return true;
    }
  }
  return false;
}

async function collectNoticeSurfaces(page) {
  if (typeof page?.$$ !== 'function') throw fail('SELLER_CENTER_LAYOUT_CHANGED', 'Không thể kiểm tra thông báo theo accessibility role; dừng để nhân viên xem trang.');
  const selector = 'dialog[open], [role="alertdialog"], [role="dialog"], [aria-modal="true"], [role="alert"], [role="region"][aria-label*="banner" i], [role="region"][aria-label*="notification" i]';
  let handles;
  try { handles = await page.$$(selector); }
  catch { throw fail('SELLER_CENTER_LAYOUT_CHANGED', 'Không thể kiểm tra các vùng thông báo của trang; dừng để nhân viên xem.'); }
  const surfaces = [];
  for (const handle of handles) {
    let surface;
    try {
      surface = await handle.evaluate(element => {
        const rect = element.getBoundingClientRect();
        const style = getComputedStyle(element);
        return {
          visible: style.display !== 'none' && style.visibility !== 'hidden' && rect.width > 0 && rect.height > 0,
          infoCallout: element.classList?.contains('pulse-callout-info') === true,
          role: element.getAttribute('role') === 'alertdialog' ? 'alertdialog'
            : element.getAttribute('aria-modal') === 'true' || element.matches?.('dialog[open]') ? 'dialog'
            : element.getAttribute('role') || (/banner/i.test(element.getAttribute('aria-label') || '') ? 'banner' : 'region'),
          text: String(element.innerText || element.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 2400)
        };
      });
      if (!surface.visible || !surface.text) continue;
      const controls = await handle.$$('button,[role="button"],a,[role="link"],input:not([type="hidden"]),select,textarea,[role="menuitem"],[role="checkbox"],[role="switch"]');
      const actions = [];
      for (const control of controls) {
        const details = await control.evaluate(element => {
          const rect = element.getBoundingClientRect();
          const style = getComputedStyle(element);
          const visible = style.display !== 'none' && style.visibility !== 'hidden' && rect.width > 0 && rect.height > 0;
          const labelledBy = String(element.getAttribute('aria-labelledby') || '').split(/\s+/).filter(Boolean).map(id => document.getElementById(id)?.innerText || '').join(' ');
          const tag=element.tagName.toLowerCase(),type=String(element.getAttribute('type')||'').toLowerCase();
          const implicitRole=tag==='a'?'link':tag==='button'||(tag==='input'&&['button','submit','reset'].includes(type))?'button':tag;
          return { visible, role: element.getAttribute('role') || implicitRole, name: String(element.getAttribute('aria-label') || labelledBy || element.innerText || element.textContent || element.getAttribute('title') || '').replace(/\s+/g, ' ').trim() };
        });
        if (details.visible) actions.push({ ...details, handle: control });
      }
      surfaces.push({ ...surface, handle, actions });
    } catch { throw fail('SELLER_CENTER_LAYOUT_CHANGED', 'Không thể đọc role/name trợ năng của thông báo; dừng để nhân viên xem.'); }
  }
  return surfaces;
}

export function readUsOrderCards({cards, count, created, orderId}) {
  const invalid = () => { throw fail('SELLER_CENTER_ORDER_DETAIL_LAYOUT_CHANGED', 'Chưa xác minh đủ các SKU và số lượng trong kiện hàng.'); };
  const date = created?.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})\s/);
  if (!date || !Number.isInteger(count) || count < 1 || !cards?.length) invalid();
  const placedAt = date[3] + '-' + date[1].padStart(2,'0') + '-' + date[2].padStart(2,'0');
  const unique = new Set();
  const items = cards.map(card => {
    const lines = card.split('\n').map(s=>s.trim()).filter(Boolean);
    const skuId = lines[0]?.match(/^SKU ID:\s*(\d{12,24})$/)?.[1];
    const skuIndex = lines.findIndex(line => line.startsWith('Seller SKU:'));
    const sellerSku = lines[skuIndex]?.match(/^Seller SKU:\s*(.{1,100})$/)?.[1];
    const priceQuantity = /^\$[\d,.]+\s*[x×]\s*(\d+)$/;
    const quantities = lines.map(line => line.match(priceQuantity)).filter(Boolean);
    const quantityIndex = lines.findIndex(line => priceQuantity.test(line));
    const quantity = Number(quantities[0]?.[1]);
    // Product labels precede the SKU and price. Status badges below the price are not product names.
    const names = lines.slice(1, Math.min(skuIndex, quantityIndex));
    if (!skuId || !sellerSku || unique.has(skuId) || quantities.length !== 1
      || !Number.isSafeInteger(quantity) || quantity < 1 || names.length < 1 || names.length > 2) invalid();
    unique.add(skuId);
    // One package with unique SKU IDs. This key is scoped to the order by the writer.
    return {lineId:'sku:'+skuId, product:names[0],variant:names[1] || '',sku:sellerSku,quantity,lineItemReview:false};
  });
  if (items.reduce((sum,item)=>sum+item.quantity,0)!==count) invalid();
  return {source:'seller-center-ui',scope:'visible-order-detail',orderId,placedAt,items,lineItemCount:items.length,
    truncated:false,personalDataRead:false,writeEnabled:false};
}

async function readPackageCards(page, orderId) {
  const data = await page.evaluate(id => {
    const visible = el=>el.getClientRects().length && getComputedStyle(el).visibility!=='hidden';
    const nodes = [...document.querySelectorAll('body *')].filter(el=>el.childElementCount===0 && visible(el));
    const text = el=>String(el.innerText||"").trim();
    const heading = [...document.querySelectorAll('body *')].filter(el=>visible(el) && /^1 package,\s*\d+\s*items? included$/i.test(text(el).replace(/\s+/g,' ')) && ![...el.children].some(child=>text(child)===text(el)));
    const skuNodes = nodes.filter(el=>/^SKU ID:/.test(text(el)));
    if (heading.length!==1 || !skuNodes.length || !nodes.some(el=>text(el)===id)) return null;
    const cards = [];
    for (const node of skuNodes) {
      let card = node;
      while (card && !card.innerText.includes('Seller SKU:')) card=card.parentElement;
      if (!card || card.innerText.split('SKU ID:').length!==2 || card.innerText.split('Seller SKU:').length!==2) return null;
      cards.push(card.innerText);
    }
    let time = nodes.find(el=>text(el)==='Time created');
    while (time && !/\d{1,2}\/\d{1,2}\/\d{4}/.test(time.innerText)) time=time.parentElement;
    return {cards, count:Number(text(heading[0]).match(/,\s*(\d+)/)[1]),
      created:time?.innerText.match(/\d{1,2}\/\d{1,2}\/\d{4} [\d:]+ [AP]M/)?.[0]};
  },orderId);
  if (!data) throw fail('SELLER_CENTER_ORDER_DETAIL_LAYOUT_CHANGED','Không xác định được thẻ sản phẩm của đơn.');
  return readUsOrderCards({...data,orderId});
}

export function createSellerCenterUiAdapter({ authorizationVerified = false, localReadTest = false, allowedHosts = [] } = {}) {
  const hosts = hostsList(allowedHosts);
  const enabled = (authorizationVerified === true || localReadTest === true) && hosts.length > 0;

  function requireEnabled() {
    if (!enabled) throw fail('PLATFORM_UI_DISABLED', 'Seller Center UI read đang khóa; cần xác minh quyền nền tảng và domain trước khi bật.');
  }

  async function inspectPage(page) {
    requireEnabled();
    for (let attempt = 0; ; attempt++) {
      let parsed;
      try { parsed = new URL(page.url()); } catch { throw fail('SELLER_CENTER_PAGE_REQUIRED', 'Không xác định được trang đang mở trong profile.'); }
      if (!hosts.includes(parsed.hostname.toLowerCase())) {
        throw fail('SELLER_CENTER_PAGE_REQUIRED', 'Profile chưa mở domain Seller Center được cấu hình. Hãy mở đúng trang trong AdsPower.');
      }
      if (/captcha|verify|verification|log[-_]?in|sign[-_]?in|security/i.test(parsed.pathname)) {
        throw fail('SELLER_CENTER_STAFF_ACTION_REQUIRED', 'Seller Center đang yêu cầu đăng nhập hoặc xác minh; nhân viên cần xử lý trong profile.');
      }
      let challenge;
      try {
        challenge = await challengeTextFound(page);
        if (!challenge && (typeof page.evaluate !== 'function' || typeof page.getByText === 'function')) {
          const title = await page.title();
          const headings = await roleLocator(page, 'heading').allTextContents();
          challenge = challengeText.test(`${title}\n${headings.join('\n')}`);
        }
      } catch (error) {
        const transient = /execution context was destroyed|cannot find context|detached frame|navigating frame|timed? out|timeout/i.test(String(error?.message || ''));
        if (!transient || attempt >= 2) {
          throw fail('SELLER_CENTER_LAYOUT_CHANGED', 'Không đọc được cấu trúc trợ năng của Seller Center; cần nhân viên kiểm tra giao diện.');
        }
        await new Promise(resolve => setTimeout(resolve, 500));
        continue;
      }
      if (challenge) {
        throw fail('SELLER_CENTER_STAFF_ACTION_REQUIRED', 'Seller Center đang yêu cầu xác minh; nhân viên cần xử lý trong profile.');
      }
      return parsed;
    }
  }

  async function verifyShop({ page, expectedShopId, expectedShopName }) {
    await inspectPage(page);
    const shopName = String(expectedShopName || '').trim();
    if (!shopName) throw fail('SHOP_MAPPING_INCOMPLETE', 'Mapping profile chưa có tên shop để đối chiếu trên Seller Center.');
    let matches;
    try {
      if (typeof page.evaluate === 'function' && typeof page.getByRole !== 'function') {
        const navMatches = await page.evaluate(wanted => Array.from(document.querySelectorAll('nav [role="button"], nav button')).filter(element => {
          const rect = element.getBoundingClientRect();
          const style = getComputedStyle(element);
          return rect.width > 0 && rect.height > 0 && style.display !== 'none' && style.visibility !== 'hidden'
            && String(element.innerText || '').replace(/\s+/g, ' ').trim() === wanted;
        }).length, shopName);
        if (navMatches === 1) return { verified: true, shopId: String(expectedShopId || ''), shopName };
        if (navMatches > 1) throw fail('SHOP_VERIFICATION_REQUIRED', 'Có nhiều nút trùng tên shop đã map; cần kiểm tra shop đang mở.');
      }
      const locator = roleLocator(page, 'button', { name: shopName, exact: true });
      const count = await locator.count();
      matches = count === 1 && await locator.isVisible() ? 1 : count;
      // Current Seller Center renders the shop switcher as a DIV with
      // role="button" inside NAV. Its accessible name can include the avatar,
      // so an exact ARIA-name query may return no match even though the visible
      // button text is exactly the mapped shop. Keep the semantic role and
      // navigation boundary, and still require one unique visible match.
      if (matches === 0 && typeof page?.$$ === 'function') {
        const candidates = await page.$$('nav [role="button"]');
        const exact = await Promise.all(candidates.map(handle => handle.evaluate((element, wanted) => {
          const style = getComputedStyle(element);
          const rect = element.getBoundingClientRect();
          const text = String(element.innerText || '').replace(/\s+/g, ' ').trim();
          return text === wanted && style.display !== 'none' && style.visibility !== 'hidden' && rect.width > 0 && rect.height > 0;
        }, shopName)));
        matches = exact.filter(Boolean).length;
      }
    } catch (error) {
      if (error?.code === 'SHOP_VERIFICATION_REQUIRED') throw error;
      throw fail('SELLER_CENTER_LAYOUT_CHANGED', 'Không đọc được nút chọn shop theo role/name; cần nhân viên kiểm tra giao diện.');
    }
    if (matches !== 1) throw fail('SHOP_VERIFICATION_REQUIRED', 'Không xác minh được duy nhất tên shop đã map trên Seller Center; job đã tạm dừng.');
    return { verified: true, shopId: String(expectedShopId || ''), shopName };
  }

  async function handleNotifications({ page, expectedShopId, expectedShopName, maxDismissals = 3, ignorePassiveBanners = false } = {}) {
    const location = await inspectPage(page);
    const events = [];
    const recorded = new Set();
    const dismissalLimit = Number.isFinite(Number(maxDismissals)) ? Math.max(0, Math.min(3, Math.trunc(Number(maxDismissals)))) : 3;
    for (let attempt = 0; attempt <= dismissalLimit; attempt++) {
      const surfaces = await collectNoticeSurfaces(page);
      if (!surfaces.length) return events;
      const classified = surfaces.map(surface => {
        const result = classifySellerCenterNotice({
          role: surface.role, text: surface.text, actions: surface.actions.map(action => action.name),
          detailInfoCallout: location.pathname === '/order/detail' && surface.infoCallout
        });
        if (result.category === 'shipment_instructions') {
          return surface.actions.every(action => action.role === 'button')
            ? result : { ...result, category: 'unsafe_confirmation' };
        }
        if (result.category === 'shipping_rate_banner') {
          return surface.actions.every(action => action.role === 'link' || action.role === 'button')
            ? result : { ...result, category: 'unsafe_confirmation' };
        }
        if (['human_verification', 'unsafe_confirmation'].includes(result.category)) return result;
        if (surface.actions.some(action => action.role !== 'button')) return { ...result, safeToDismiss: false, category: 'ambiguous_notice' };
        return result;
      });
      if (surfaces.filter(surface => surface.role === 'dialog' || surface.role === 'alertdialog').length > 1) {
        throw fail('SELLER_CENTER_NOTICE_WAITING_STAFF', 'Có nhiều hộp thoại Seller Center; cần nhân viên kiểm tra từng hộp thoại.');
      }
      const active = surfaces.map((surface, index) => ({ surface, classification: classified[index] })).filter(item =>
        !ignorePassiveBanners || ['dialog', 'alertdialog'].includes(item.surface.role)
        || ['human_verification', 'unsafe_confirmation'].includes(item.classification.category));
      if (ignorePassiveBanners && active.length < surfaces.length && !recorded.has('passive_notice:observed')) {
        events.push({ category: 'passive_notice', action: 'observed' });
        recorded.add('passive_notice:observed');
      }
      const blocked = active.find(item => !item.classification.safeToDismiss)?.classification;
      if (blocked) {
        const message = blocked.category === 'human_verification'
          ? 'Seller Center yêu cầu xác minh người; giữ nguyên Profile và chờ nhân viên xử lý thủ công.'
          : blocked.category === 'unsafe_confirmation'
            ? 'Seller Center yêu cầu xác nhận hoặc thay đổi có tác động; giữ nguyên Profile và chờ nhân viên.'
            : 'Có thông báo Seller Center chưa được nhận diện an toàn; giữ nguyên Profile và chờ nhân viên.';
        throw fail('SELLER_CENTER_NOTICE_WAITING_STAFF', message);
      }

      for (const { classification } of active) {
        if (classification.action !== 'none') continue;
        const key = `${classification.category}:${classification.action}`;
        if (!recorded.has(key)) {
          events.push({ category: classification.category, action: 'observed' });
          recorded.add(key);
        }
      }

      const actionable = active.filter(item => item.classification.action !== 'none');
      if (!actionable.length) return events;
      if (actionable.length !== 1 || attempt >= dismissalLimit) {
        throw fail('SELLER_CENTER_NOTICE_WAITING_STAFF', 'Có nhiều thao tác đóng thông báo hoặc vượt giới hạn an toàn; cần nhân viên kiểm tra.');
      }

      const { surface, classification } = actionable[0];
      const buttonName = surface.actions[0]?.name || '';
      if (surface.actions.length !== 1 || !buttonName) {
        throw fail('SELLER_CENTER_NOTICE_WAITING_STAFF', 'Không xác định được duy nhất nút đóng an toàn; cần nhân viên kiểm tra.');
      }
      const beforeUrl = String(page.url() || '');
      let closeButton;
      try { closeButton = roleLocator(surface.handle, 'button', { name: buttonName, exact: true }); }
      catch { throw fail('SELLER_CENTER_NOTICE_WAITING_STAFF', 'Không xác định được nút đóng theo role/name; cần nhân viên kiểm tra.'); }
      if (await closeButton.count() !== 1 || !await closeButton.isVisible() || await closeButton.isDisabled()) {
        throw fail('SELLER_CENTER_NOTICE_WAITING_STAFF', 'Nút đóng không còn đúng trạng thái hoặc không duy nhất; cần nhân viên kiểm tra.');
      }
      try { await closeButton.click(); }
      catch { throw fail('SELLER_CENTER_NOTICE_WAITING_STAFF', 'Không xác nhận được thao tác đóng thông báo; cần nhân viên kiểm tra.'); }

      try {
        if (typeof page.waitForNetworkIdle === 'function') await page.waitForNetworkIdle({ idleTime: 350, timeout: 5000 });
        else await new Promise(resolve => setTimeout(resolve, 500));
      } catch { throw fail('SELLER_CENTER_NOTICE_WAITING_STAFF', 'Trang chưa ổn định sau khi đóng thông báo; cần nhân viên kiểm tra.'); }
      if (String(page.url() || '') !== beforeUrl) throw fail('SELLER_CENTER_NOTICE_WAITING_STAFF', 'Trang đã đổi sau thao tác đóng; cần nhân viên xác minh lại.');

      try {
        await inspectPage(page);
        await verifyShop({ page, expectedShopId, expectedShopName });
        await tableSnapshot(page);
      } catch (error) {
        if (error?.code) throw error;
        throw fail('SELLER_CENTER_NOTICE_WAITING_STAFF', 'Không xác minh lại được shop hoặc bảng đơn sau khi đóng thông báo.');
      }
      const key = `${classification.category}:dismissed`;
      if (!recorded.has(key)) {
        events.push({ category: classification.category, action: 'dismissed' });
        recorded.add(key);
      }
    }
    const remaining = await collectNoticeSurfaces(page);
    if (remaining.length) throw fail('SELLER_CENTER_NOTICE_WAITING_STAFF', 'Vẫn còn thông báo sau giới hạn xử lý an toàn; cần nhân viên kiểm tra.');
    return events;
  }

  async function accessibleOrderRows(page, rowLimit) {
    let tables;
    try { tables = typeof page.getByRole === 'function' ? roleLocator(page, 'table') : puppeteerRoleLocator(page, 'table', {}, true); }
    catch { throw fail('SELLER_CENTER_LAYOUT_CHANGED', 'Không tìm thấy bảng đơn theo role; cần nhân viên kiểm tra giao diện.'); }
    const tableCount = await tables.count();
    const candidates = [];
    for (let tableIndex = 0; tableIndex < tableCount; tableIndex++) {
      const table = tables.nth(tableIndex);
      const headers = (await roleLocator(table, 'columnheader').allTextContents()).map(value => String(value || '').trim());
      const normalizedHeaders = headers.map(normalize);
      const hasUniqueColumn = aliases => normalizedHeaders.filter(value => aliases.includes(value)).length === 1;
      if (hasUniqueColumn(FIELD_ALIASES.orderId) && hasUniqueColumn(FIELD_ALIASES.status)) {
        candidates.push({ table, tableIndex, headers, normalizedHeaders });
      }
    }
    if (candidates.length !== 1) throw fail('SELLER_CENTER_LAYOUT_CHANGED', 'Không xác định được duy nhất bảng đơn có cột Order và Order status; không đọc theo vị trí phỏng đoán.');
    const candidate = candidates[0];
    const inspectRows = async (table, limit = rowLimit) => {
      const rows = roleLocator(table, 'row');
      const matching = [];
      let mismatched = false;
      for (let rowIndex = 0, count = await rows.count(); rowIndex < count; rowIndex++) {
        const cells = roleLocator(rows.nth(rowIndex), 'cell');
        const cellCount = await cells.count();
        if (!cellCount) continue; // Header-only rows have columnheader roles, not cell roles.
        if (cellCount !== candidate.headers.length) { mismatched = true; continue; }
        const rowHandle = typeof rows.elementHandle === 'function' ? await rows.elementHandle(rowIndex) : null;
        matching.push({ cells, rowHandle });
        if (matching.length >= limit) break;
      }
      return { matching, mismatched };
    };
    let rowInfo;
    try { rowInfo = await inspectRows(candidate.table); }
    catch { throw fail('SELLER_CENTER_LAYOUT_CHANGED', 'Bảng đơn không có row trợ năng; cần nhân viên kiểm tra giao diện.'); }
    // Role-only connectors lack the DOM scope used for split tables in Puppeteer.
    if (!rowInfo.matching.length && typeof page.evaluateHandle !== 'function') {
      const bodyCandidates = [];
      for (let i = 0; i < tableCount; i++) {
        if (i === candidate.tableIndex) continue;
        const table = tables.nth(i);
        try {
          const info = await inspectRows(table, 1);
          if (info.matching.length) bodyCandidates.push({ table, info });
          else if (info.mismatched) bodyCandidates.push({ table, info, malformed: true });
        } catch { /* unrelated tables are ignored; exact matching is required below */ }
      }
      if (bodyCandidates.length > 1) throw fail('SELLER_CENTER_LAYOUT_CHANGED', 'Có nhiều bảng dữ liệu khớp header đơn; dừng để tránh ghép sai dòng.');
      if (bodyCandidates.length === 1 && bodyCandidates[0].malformed) throw fail('SELLER_CENTER_LAYOUT_CHANGED', 'Số ô trong bảng dữ liệu không khớp với header đơn; dừng để nhân viên kiểm tra giao diện.');
      if (bodyCandidates.length === 1) {
        try { rowInfo = await inspectRows(bodyCandidates[0].table, rowLimit); }
        catch { throw fail('SELLER_CENTER_LAYOUT_CHANGED', 'Không đọc được các dòng của bảng đơn; cần nhân viên kiểm tra giao diện.'); }
      }
    }
    if (rowInfo.mismatched) throw fail('SELLER_CENTER_LAYOUT_CHANGED', 'Số ô trong dòng bảng không khớp với số header; dừng để nhân viên kiểm tra giao diện.');
    return { candidate, matching: rowInfo.matching };
  }

  async function structuralOrderRows(page, limit) {
    const ref = await page.evaluateHandle(locateOrdersTable, {
      aliases: FIELD_ALIASES,
      statusNames: [...summaryStatuses, ...Object.keys(localizedStatuses)],
      limit: Number.isFinite(limit) ? limit : null
    });
    const infoHandle = await ref.getProperty('info');
    try {
      const info = await infoHandle.jsonValue();
      if (info.problem) return { problem: info };
      const rowList = await ref.getProperty('rows');
      try {
        if (info.cardRows) {
          const values = [];
          const matching = [];
          for (const entry of (await rowList.getProperties()).values()) {
            const value = {};
            for (const field of ['orderId', 'status', 'placedAt', 'tracking', 'labelAvailable']) {
              value[field] = await (await entry.getProperty(field)).jsonValue();
            }
            const row = (await entry.getProperty('row')).asElement();
            const cellArray = await entry.getProperty('cells');
            const cells = [];
            try {
              for (const handle of (await cellArray.getProperties()).values()) {
                const element = handle.asElement();
                cells.push({
                  innerText: () => element.evaluate(node => String(node.innerText || node.textContent || '')),
                  elementHandle: async () => element,
                  getByRole: (role, options) => puppeteerRoleLocator(element, role, options, true)
                });
                await handle.dispose();
              }
            } finally { await cellArray.dispose(); }
            values.push(value);
            matching.push({ cells: { nth: index => cells[index] }, rowHandle: row });
            await entry.dispose();
          }
          return { cardRows: { values, matching }, headers: info.headers, indexes: info.indexes };
        }
        const matching = [];
        for (const entry of (await rowList.getProperties()).values()) {
          const row = (await entry.getProperty('row')).asElement();
          const cellArray = await entry.getProperty('cells');
          const cells = [];
          try {
            for (const handle of (await cellArray.getProperties()).values()) {
              const element = handle.asElement();
              cells.push({
                innerText: () => element.evaluate(node => String(node.innerText || node.textContent || '')),
                elementHandle: async () => element,
                getByRole: (role, options) => puppeteerRoleLocator(element, role, options, true)
              });
            }
          } finally {
            await cellArray.dispose();
            await entry.dispose();
          }
          matching.push({ cells: { nth: index => cells[index] }, rowHandle: row });
        }
        return {
          candidate: { headers: info.headers, normalizedHeaders: info.headers.map(normalize) },
          indexes: info.indexes,
          matching
        };
      } finally {
        await rowList.dispose();
      }
    } finally {
      await infoHandle.dispose();
      await ref.dispose();
    }
  }

  async function tableSnapshot(page, { pendingLabelIds, labelOrderId, maxRows = Infinity } = {}) {
    const rowLimit = Number.isFinite(Number(maxRows)) ? Math.max(1, Math.min(50, Math.trunc(Number(maxRows)))) : Infinity;
    let layout;
    let accessibleError;
    try { layout = await accessibleOrderRows(page, rowLimit); }
    catch (error) { accessibleError = error; }
    if ((!layout || !layout.matching.length) && typeof page.evaluateHandle === 'function') {
      let structure;
      for (let attempt = 0; attempt < 3; attempt++) {
        try { structure = await structuralOrderRows(page, rowLimit); }
        catch (error) { accessibleError ??= error; }
      if (structure?.cardRows?.values?.length) break;
        if (structure && !structure.problem && structure.matching.length) { layout = structure; break; }
        if (structure?.problem?.problem === 'ambiguous') break;
        if (attempt < 2) await new Promise(resolve => setTimeout(resolve, 400));
      }
      if (structure?.cardRows?.values?.length) {
        return { ...structure.cardRows, indexes: structure.indexes, headers: structure.headers };
      }
      if (structure?.problem) {
        const { tableCount, matchedHeaders, matchedBodies } = structure.problem;
        const detail = matchedBodies > 1 ? 'Có nhiều bảng đơn đang hiển thị.' :
          matchedHeaders > 0 ? 'Tìm thấy tiêu đề, nhưng chưa ghép được dữ liệu đơn.' : 'Chưa thấy bảng có cột mã đơn và trạng thái.';
        throw fail('SELLER_CENTER_LAYOUT_CHANGED', `${detail} Đã kiểm tra ${tableCount} bảng. Mở Manage orders → All và đợi bảng tải xong.`);
      }
      if (structure && !structure.problem) layout = structure;
    }
    if (!layout) throw accessibleError;
    const { candidate, matching } = layout;
    const indexes=layout.indexes || Object.fromEntries(Object.entries(FIELD_ALIASES)
      .map(([field,aliases])=>[field,candidate.normalizedHeaders.findIndex(header=>aliases.includes(header))]));
    const values = [];
    const rowRecords = [];
    for (const record of matching) {
      const { cells } = record;
      const row = {};
      for (const [field, index] of Object.entries(indexes)) {
        if (index < 0) continue;
        const cell = cells.nth(index);
        const cellText = String((await cell.innerText().catch(() => '')) || '');
        const firstLine = cellText.split(/\r?\n/).map(value => value.trim()).find(Boolean) || '';
        // TikTok adds dispatch countdowns below the status in the same cell.
        // Keep a recognized standalone first line so urgent orders are not
        // silently excluded by the exact status filter.
        row[field] = field === 'status' && summaryStatuses.has(normalizedOrderStatus(firstLine))
          ? firstLine : cellText.replace(/\s+/g, ' ').trim();
        if (field === 'label') {
          const links = roleLocator(cell, 'link');
          if (await links.count() === 1) row.labelAvailable = true;
        }
      }
      if (row.orderId && (candidate.normalizedHeaders[indexes.orderId] === 'order'
        || (/\s/.test(row.orderId) && /(?<!\d)\d{15,24}(?!\d)/.test(row.orderId)))) row.orderId = orderIdFromSummaryCell(row.orderId);

      const labelTarget = labelOrderId && row.orderId === labelOrderId && normalizedOrderStatus(row.status) === 'awaiting collection';
      const dailyTarget = pendingLabelIds?.has(row.orderId) || (pendingLabelIds && awaitingShipmentLabels.has(normalizedOrderStatus(row.status)));
      if ((labelTarget || dailyTarget) && !row.tracking) {
        const shipping = candidate.normalizedHeaders.indexOf('shipping method');
        if (shipping >= 0 && candidate.normalizedHeaders.lastIndexOf('shipping method') === shipping) {
          const method = await cells.nth(shipping).innerText();
          const numbers = [...method.matchAll(/\bUSPS[,\s]+(\d{22})(?![\d.…])/gi)];
          if (numbers.length === 1) row.tracking = numbers[0][1];
        }
      }
      if (row.orderId || row.status) { values.push(row); rowRecords.push(record); }
    }
    return { values, rowRecords, indexes, headers: candidate.headers };
  }

  async function readOrderPreview({ page, labelOrderId, status = '', maxRows = 12 } = {}) {
    await inspectPage(page);
    const snapshot = await tableSnapshot(page, { labelOrderId, maxRows: normalize(status) ? Infinity : maxRows });
    const rows = [];
    const requestedStatus = normalizedOrderStatus(status);
    for (const row of snapshot.values) {
      const orderId = String(row.orderId || '').trim();
      const statusLabel = String(row.status || '').trim();
      if (!orderId || !statusLabel) throw fail('SELLER_CENTER_LAYOUT_CHANGED', 'Một dòng thiếu mã đơn hoặc trạng thái. Kiểm tra bảng Orders rồi thử lại.');
      if (!matchesRequestedStatus(statusLabel, requestedStatus)) continue;
      rows.push({
        orderId,
        status: statusLabel,
        placedAt: String(row.placedAt || ''),
        lineId: String(row.lineId || ''),
        product: String(row.product || ''),
        variant: String(row.variant || ''),
        sku: String(row.sku || ''),
        quantity: String(row.quantity || ''),
        tracking: String(row.tracking || ''),
        labelAvailable: row.labelAvailable === true,
        needsLineItemReview: !row.lineId
      });
      if (rows.length >= Math.max(1, Math.min(50, Number(maxRows) || 12))) break;
    }
    return { headers: snapshot.headers, rows, source: 'seller-center-ui', scope: 'current-page-only', personalDataRead: false };
  }

  async function readOrderDetailPreview({ page, orderId, maxRows = 20 } = {}) {
    await inspectPage(page);
    const targetOrderId = String(orderId || '').trim();
    if (!targetOrderId || targetOrderId.length > 80) throw fail('SELLER_CENTER_ORDER_ID_REQUIRED', 'Nhập ID đơn cần đối chiếu trước khi đọc chi tiết.');

    // Require the exact target ID to be visible on the current detail page.
    // The method does not navigate or activate any order action.
    let idVisible = false;
    try {
      if (typeof page?.getByText === 'function') idVisible = (await page.getByText(targetOrderId, { exact: true }).count()) > 0;
      else if (typeof page?.$$ === 'function') idVisible = (await page.$$('::-p-text("' + cssString(targetOrderId) + '")')).length > 0;
    } catch { throw fail('SELLER_CENTER_ORDER_DETAIL_ID_UNVERIFIED', 'Không xác định được ID đơn đang mở theo text hiển thị.'); }
    if (!idVisible) throw fail('SELLER_CENTER_ORDER_DETAIL_ID_UNVERIFIED', 'ID trên trang chi tiết không khớp ID đơn đã nhập; dừng đọc.');

    let tables;
    try { tables = roleLocator(page, 'table'); }
    catch { throw fail('SELLER_CENTER_ORDER_DETAIL_LAYOUT_CHANGED', 'Không tìm thấy bảng line item trên trang chi tiết đơn.'); }
    const tableCount = await tables.count();
    const candidates = [];
    for (let tableIndex = 0; tableIndex < tableCount; tableIndex++) {
      const table = tables.nth(tableIndex);
      const headers = (await roleLocator(table, 'columnheader').allTextContents()).map(value => String(value || '').trim());
      const normalizedHeaders = headers.map(normalize);
      const indexes = Object.fromEntries(['lineId', 'product', 'variant', 'sku', 'quantity'].map(field => [
        field, normalizedHeaders.findIndex(header => FIELD_ALIASES[field].includes(header))
      ]));
      if (indexes.quantity >= 0 && (indexes.product >= 0 || indexes.sku >= 0)) candidates.push({ table, tableIndex, headers, normalizedHeaders, indexes });
    }
    if (candidates.length === 0 && localReadTest && typeof page.evaluate === 'function'
      && new URL(page.url()).pathname === '/order/detail') {
      return readPackageCards(page, targetOrderId);
    }
    if (candidates.length !== 1) throw fail('SELLER_CENTER_ORDER_DETAIL_LAYOUT_CHANGED', 'Không xác định được duy nhất một bảng chi tiết có sản phẩm hoặc SKU cùng số lượng.');

    const candidate = candidates[0];
    let bodyTable = candidate.table;
    const rowsIn = async table => {
      const rows = roleLocator(table, 'row');
      const matching = [];
      let malformed = false;
      for (let index = 0, count = await rows.count(); index < count; index++) {
        const row = rows.nth(index);
        const cells = roleLocator(row, 'cell');
        const cellCount = await cells.count();
        if (!cellCount) continue;
        if (cellCount !== candidate.headers.length) { malformed = true; continue; }
        matching.push(cells);
      }
      return { matching, malformed };
    };
    let body = await rowsIn(bodyTable);
    if (!body.matching.length) {
      const bodyCandidates = [];
      for (let index = 0; index < tableCount; index++) {
        if (index === candidate.tableIndex) continue;
        const table = tables.nth(index);
        const result = await rowsIn(table);
        if (result.matching.length || result.malformed) bodyCandidates.push({ table, result });
      }
      if (bodyCandidates.length !== 1 || bodyCandidates[0].result.malformed) throw fail('SELLER_CENTER_ORDER_DETAIL_LAYOUT_CHANGED', 'Không ghép được duy nhất body table với header của line item.');
      bodyTable = bodyCandidates[0].table;
      body = bodyCandidates[0].result;
    }
    if (body.malformed) throw fail('SELLER_CENTER_ORDER_DETAIL_LAYOUT_CHANGED', 'Số ô trong dòng chi tiết không khớp header; dừng để tránh gán sai cột.');

    const limit = Math.max(1, Math.min(50, Math.trunc(Number(maxRows) || 20)));
    const items = [];
    const lineIds = new Set();
    for (const cells of body.matching.slice(0, limit)) {
      const item = {};
      for (const [field, index] of Object.entries(candidate.indexes)) {
        if (index < 0) continue;
        item[field] = String((await cells.nth(index).innerText().catch(() => '')) || '').replace(/\s+/g, ' ').trim();
      }
      if (!item.product && !item.sku) continue;
      const quantity = Number(String(item.quantity || '').replace(/[^\d.-]/g, ''));
      if (!Number.isInteger(quantity) || quantity < 1) throw fail('SELLER_CENTER_QUANTITY_UNMAPPED', 'Một line item không có số lượng nguyên dương nhận diện được.');
      const lineId = String(item.lineId || '').trim();
      if (lineId && lineIds.has(lineId)) throw fail('SELLER_CENTER_DUPLICATE_LINE_ITEM', 'Line-item ID bị lặp trong chi tiết đơn; dừng để tránh gán trùng.');
      if (lineId) lineIds.add(lineId);
      items.push({
        lineId,
        product: String(item.product || ''),
        variant: String(item.variant || ''),
        sku: String(item.sku || ''),
        quantity,
        lineItemReview: !lineId
      });
    }
    if (!items.length) throw fail('SELLER_CENTER_LINE_ITEMS_MISSING', 'Không đọc được line item nào từ bảng chi tiết.');
    return {
      source: 'seller-center-ui', scope: 'visible-order-detail', orderId: targetOrderId,
      items, lineItemCount: items.length, truncated: body.matching.length > limit,
      recognizedFields: Object.entries(candidate.indexes).filter(([, index]) => index >= 0).map(([field]) => field),
      personalDataRead: false, writeEnabled: false
    };
  }

  async function openOrderAndReadDetailPreview({ page, orderId, shopId, shopName, maxRows = 20 } = {}) {
    await inspectPage(page);
    const targetOrderId = String(orderId || '').trim();
    if (!targetOrderId || targetOrderId.length > 80) throw fail('SELLER_CENTER_ORDER_ID_REQUIRED', 'Nhập ID đơn cần đối chiếu trước khi đọc chi tiết.');
    let summary;
    let matchingOrder;
    const pageSignatures = new Set();
    for (let pagesRead = 0; pagesRead < 100; pagesRead++) {
      await handleNotifications({ page, expectedShopId: shopId, expectedShopName: shopName, maxDismissals: 0, ignorePassiveBanners: true });
      await verifyShop({ page, expectedShopId: shopId, expectedShopName: shopName });
      summary = await tableSnapshot(page, { maxRows: Infinity });
      const signature = summary.values.map(row => `${row.orderId}\u001f${row.status}`).join('\u001e');
      if (pageSignatures.has(signature)) throw fail('SELLER_CENTER_PAGINATION_UNCERTAIN', 'Seller Center lặp lại một trang khi tìm Order ID; dừng để tránh bỏ sót.');
      pageSignatures.add(signature);
      const matches = summary.values.map((row, index) => ({ row, record: summary.rowRecords[index] })).filter(item => item.row.orderId === targetOrderId);
      if (matches.length > 1) throw fail('SELLER_CENTER_ORDER_ID_AMBIGUOUS', 'ID đơn xuất hiện nhiều lần trên trang; dừng để tránh mở nhầm.');
      if (matches.length === 1) { matchingOrder = matches[0]; break; }
      const next = await orderPageControl(page, pagesRead + 1);
      if (await next.isDisabled()) throw fail('SELLER_CENTER_ORDER_NOT_VISIBLE', 'ID đơn không có trong các trang của danh sách đang mở.');
      await next.click();
      if (next.waitForPage) await next.waitForPage(pagesRead + 2);
      try { if (typeof page.waitForNetworkIdle === 'function') await page.waitForNetworkIdle({ idleTime: 350, timeout: 5000 }); }
      catch { /* The changed-page check below decides whether the read can continue. */ }
      let changed = false;
      for (let attempt = 0; attempt < 20; attempt++) {
        await new Promise(resolve => setTimeout(resolve, 100));
        const nextSummary = await tableSnapshot(page, { maxRows: Infinity });
        const nextSignature = nextSummary.values.map(row => `${row.orderId}\u001f${row.status}`).join('\u001e');
        if (nextSignature !== signature) { changed = true; break; }
      }
      if (!changed) throw fail('SELLER_CENTER_PAGINATION_UNCERTAIN', 'Danh sách không đổi sau Next; dừng để nhân viên kiểm tra.');
    }
    if (!matchingOrder) throw fail('SELLER_CENTER_PAGINATION_LIMIT', 'Đã đạt giới hạn an toàn 100 trang khi tìm ID đơn; dừng để kiểm tra.');
    const orderColumn = summary.indexes.orderId;
    const cell = matchingOrder.record?.cells?.nth(orderColumn);
    const cellHandle = typeof cell?.elementHandle === 'function' ? await cell.elementHandle() : null;
    if (!cellHandle || typeof cellHandle.$$ !== 'function') throw fail('SELLER_CENTER_ORDER_DETAIL_LINK_NOT_FOUND', 'Không đọc được liên kết trong ô Order; không bấm hàng theo phỏng đoán.');
    let links;
    try {
      links = await cellHandle.$$('a,[role="link"]');
      if (typeof cellHandle.evaluate === 'function'
        && await cellHandle.evaluate(element => element.matches('a,[role="link"]'))) links.unshift(cellHandle);
    }
    catch { throw fail('SELLER_CENTER_ORDER_DETAIL_LINK_NOT_FOUND', 'Không đọc được liên kết Order theo role; không bấm hàng theo phỏng đoán.'); }
    const candidates = [];
    for (const link of links) {
      let info;
      try {
        info = await link.evaluate(element => {
          const rect = element.getBoundingClientRect();
          const style = getComputedStyle(element);
          return {
            name: String(element.getAttribute('aria-label') || element.innerText || element.textContent || element.getAttribute('title') || '').replace(/\s+/g, ' ').trim(),
            href: String(element.href || element.getAttribute('href') || ''),
            visible: style.display !== 'none' && style.visibility !== 'hidden' && rect.width > 0 && rect.height > 0
          };
        });
      } catch { throw fail('SELLER_CENTER_ORDER_DETAIL_LINK_UNVERIFIED', 'Không thể kiểm tra tên và đích của liên kết Order.'); }
      const at = info.name.indexOf(targetOrderId);
      const nameMatchesId = at >= 0 && !/\d/.test(info.name[at - 1] || '') && !/\d/.test(info.name[at + targetOrderId.length] || '');
      if (info.visible && nameMatchesId) candidates.push({ link, href: info.href });
    }
    if (candidates.length !== 1) throw fail(candidates.length ? 'SELLER_CENTER_ORDER_DETAIL_LINK_AMBIGUOUS' : 'SELLER_CENTER_ORDER_DETAIL_LINK_NOT_FOUND', candidates.length
      ? 'Có nhiều liên kết trong ô Order khớp ID; không bấm liên kết mơ hồ.'
      : 'Không có liên kết Order duy nhất khớp ID; không bấm hàng theo phỏng đoán.');
    let linkUrl;
    try { linkUrl = new URL(candidates[0].href, page.url()); }
    catch { throw fail('SELLER_CENTER_ORDER_DETAIL_LINK_UNVERIFIED', 'Đích liên kết Order không hợp lệ.'); }
    const allowedPath = linkUrl.pathname === '/order' || linkUrl.pathname.startsWith('/order/');
    if (linkUrl.protocol !== 'https:' || !hosts.includes(linkUrl.hostname.toLowerCase()) || !allowedPath || linkUrl.username || linkUrl.password) {
      throw fail('SELLER_CENTER_ORDER_DETAIL_LINK_UNVERIFIED', 'Liên kết Order rời khỏi host hoặc đường dẫn Order được phép; không bấm.');
    }
    if (localReadTest && linkUrl.pathname==='/order/detail' && linkUrl.searchParams.get('order_no')===targetOrderId && typeof page.browser==='function') {
      const detailPage=await page.browser().newPage();
      try {
        try {
          await detailPage.goto(linkUrl.href,{waitUntil:'domcontentloaded',timeout:30000});
          await detailPage.waitForFunction(()=>document.body.innerText.includes('Seller SKU:') || document.querySelector('table tbody tr'),{timeout:12000});
        } catch (error) {
          // Surface a challenge or a real confirmation even when no item rows can load behind it.
          await handleNotifications({page:detailPage,expectedShopId:shopId,expectedShopName:shopName,maxDismissals:0,ignorePassiveBanners:true});
          throw fail('SELLER_CENTER_ORDER_DETAIL_OPEN_FAILED', 'Trang chi tiết đơn chưa tải được dòng sản phẩm.');
        }
        const destination=new URL(detailPage.url());
        if (destination.origin!==linkUrl.origin || destination.pathname!==linkUrl.pathname || destination.searchParams.get('order_no')!==targetOrderId)
          throw fail('SELLER_CENTER_ORDER_DETAIL_ID_UNVERIFIED','Trang chi tiết không khớp đơn đã chọn.');
        await handleNotifications({page:detailPage,expectedShopId:shopId,expectedShopName:shopName,maxDismissals:0,ignorePassiveBanners:true});
        await verifyShop({page:detailPage,expectedShopId:shopId,expectedShopName:shopName});
        const detail=await readOrderDetailPreview({page:detailPage,orderId:targetOrderId,maxRows});
        return {...detail,openedViaOrderLink:true,separateTab:true,orderStatus:matchingOrder.row.status,
          placedAt:detail.placedAt||matchingOrder.row.placedAt,tracking:matchingOrder.row.tracking||'',labelAvailable:matchingOrder.row.labelAvailable===true};
      } catch (error) {
        error.detailsInSeparateTab = true;
        throw error;
      } finally { await detailPage.close(); }
    }
    try { await candidates[0].link.click(); }
    catch { throw fail('SELLER_CENTER_ORDER_DETAIL_OPEN_FAILED', 'Không mở được liên kết Order đã xác minh.'); }
    try { if (typeof page.waitForNetworkIdle === 'function') await page.waitForNetworkIdle({ idleTime: 350, timeout: 5000 }); }
    catch { /* The detail parser below is the readiness check; do not retry or click again. */ }
    await handleNotifications({ page, expectedShopId: shopId, expectedShopName: shopName, maxDismissals: 0, ignorePassiveBanners: true });
    await verifyShop({ page, expectedShopId: shopId, expectedShopName: shopName });
    const preview = await readOrderDetailPreview({ page, orderId: targetOrderId, maxRows });
    return {
      ...preview, openedViaOrderLink: true,
      orderStatus: String(matchingOrder.row.status || ''),
      placedAt: String(matchingOrder.row.placedAt || ''),
      tracking: String(matchingOrder.row.tracking || ''),
      labelAvailable: matchingOrder.row.labelAvailable === true
    };
  }

  async function orderPageControl(page, expectedPage) {
    // The US order list has a numbered <ul> with <li> arrows, not ARIA buttons.
    // Accept only the exact pager and check the current number on every page.
    if (localReadTest && typeof page.$$ === 'function' && new URL(page.url()).pathname === '/order') {
      const lists = await page.$$('div.core-pagination ul.core-pagination-list');
      if (lists.length > 1) throw fail('SELLER_CENTER_PAGINATION_UNCERTAIN', 'Có nhiều thanh phân trang đơn. Dừng để kiểm tra.');
      if (lists.length === 1) {
        const next = await lists[0].$$(':scope > li.core-pagination-item-next');
        if (next.length !== 1) throw fail('SELLER_CENTER_PAGINATION_UNVERIFIED', 'Không tìm thấy duy nhất nút trang kế tiếp.');
        const readState = async (destination = 0) => {
          const state = await next[0].evaluate((el, {expected, destination}) => {
            const list = el.parentElement;
            const visible = item => item?.isConnected && item.getClientRects().length && getComputedStyle(item).visibility === 'visible';
            if (!visible(el) || !list?.matches('div.core-pagination ul.core-pagination-list') ||
                list.querySelectorAll(':scope > li.core-pagination-item-next').length !== 1 ||
                el.querySelector('a,button,input,[role="button"]')) return null;
            const active = list.querySelectorAll(':scope > li.core-pagination-item-active');
            const prev = list.querySelectorAll(':scope > li.core-pagination-item-prev');
            const disabled = item => item.classList.contains('core-pagination-item-disabled') || item.getAttribute('aria-disabled') === 'true';
            if (active.length !== 1 || !visible(active[0]) || active[0].innerText.trim() !== String(expected) ||
                prev.length !== 1 || !visible(prev[0]) || disabled(prev[0]) !== (expected === 1)) return null;
            const pages = [...list.children].filter(visible).map(item => item.innerText.trim()).filter(text => /^\d+$/.test(text)).map(Number);
            if (!pages.length || pages.some((n, i) => n < 1 || (i && n <= pages[i-1]))) return null;
            const last = disabled(el);
            if (last ? pages.at(-1) !== expected : !pages.includes(expected + 1)) return null;
            if (destination) {
              if (destination !== 1 && (destination !== expected + 1 || last)) return null;
              const buttons = [...list.children].filter(item => visible(item) && item.innerText.trim() === String(destination));
              if (buttons.length !== 1) return null;
              const button = buttons[0];
              if (disabled(button) || !button.matches('li.core-pagination-item') ||
                  button.querySelector('a,button,input,[role="button"]') || button.closest('a,button,form,[aria-modal="true"]')) return null;
              // Select the verified page number, not a screen coordinate on the sticky arrow.
              button.click();
            }
            return last ? 'last' : 'next';
          }, {expected: expectedPage, destination}).catch(() => null);
          if (!state) throw fail('SELLER_CENTER_PAGINATION_UNCERTAIN', `Không xác minh được trang ${expectedPage} và nút tiếp theo. Mở danh sách Orders từ trang 1.`);
          return state;
        };
        return {
          isDisabled: async () => (await readState()) === 'last',
          click: () => readState(expectedPage + 1),
          first: () => readState(1),
          async waitForPage(number) {
            if (typeof page.waitForFunction !== 'function') return;
            const handle = await page.waitForFunction(wanted => {
              const active = document.querySelectorAll('div.core-pagination ul.core-pagination-list > li.core-pagination-item-active');
              return active.length === 1 && active[0].innerText.trim() === String(wanted);
            }, { timeout: 15000, polling: 150 }, number).catch(() => null);
            if (!handle) throw fail('SELLER_CENTER_PAGINATION_UNCERTAIN', 'Chưa xác minh được số trang sau khi chuyển. Đã dừng, không bấm lại.');
            await handle.dispose();
          }
        };
      }
    }
    const next = roleLocator(page, 'button', { name: /^(next|next page)$/i });
    const count = await next.count();
    if (count !== 1) throw fail(count > 1 ? 'SELLER_CENTER_PAGINATION_UNCERTAIN' : 'SELLER_CENTER_PAGINATION_UNVERIFIED', 'Không xác minh được duy nhất trạng thái nút Next.');
    return next;
  }

  async function readAllOrderDetails({ page, pendingLabelIds, shopId, shopName, status = '', maxOrders = 5000, maxPages = 500, onProgress, skipUnavailableDetails = false } = {}) {
    await inspectPage(page);
    const orderLimit = Number(maxOrders), pageLimit = Number(maxPages);
    if (!Number.isInteger(orderLimit) || orderLimit < 1 || orderLimit > 5000) throw fail('SELLER_CENTER_ORDER_LIMIT_INVALID', 'Giới hạn đọc đơn phải từ 1 đến 5.000.');
    if (!Number.isInteger(pageLimit) || pageLimit < 1 || pageLimit > 500) throw fail('SELLER_CENTER_PAGE_LIMIT_INVALID', 'Giới hạn trang phải từ 1 đến 500.');
    const requestedStatus = normalizedOrderStatus(status);
    const orders = [];
    const detailIssues = [];
    const unavailableDetailCodes = new Set([
      'SELLER_CENTER_ORDER_DETAIL_OPEN_FAILED','SELLER_CENTER_ORDER_DETAIL_LAYOUT_CHANGED',
      'SELLER_CENTER_QUANTITY_UNMAPPED','SELLER_CENTER_DUPLICATE_LINE_ITEM','SELLER_CENTER_LINE_ITEMS_MISSING'
    ]);
    const pendingLabels = [];
    const scannedOrders = new Set();
    const matchedOrders = new Set();
    const awaitingCollection = new Set();
    const orderIds = new Set();
    const pageSignatures = new Set();
    let pagesRead = 0, firstHeaders = [], firstSnapshot = [], scanWarning = '';
    const changedListNotice = 'Danh sách đơn thay đổi trong lúc quét. Đã xử lý các đơn đọc được; lượt sau sẽ kiểm tra lại.';
    const counts = () => ({
      pagesRead, scannedOrderCount: scannedOrders.size, matchingOrderCount: matchedOrders.size,
      awaitingCollectionCount: awaitingCollection.size, orderCount: orders.length
    });
    const progress = async message => { if (typeof onProgress === 'function') await onProgress(message, counts()); };
    const result = paginationComplete => ({
      source: 'seller-center-ui', orders, pendingLabels, detailIssues, headers: firstHeaders,
      ...counts(), paginationComplete, scanWarning, personalDataRead: false, writeEnabled: false
    });
    while (pagesRead < pageLimit) {
      await progress(`Đọc trang ${pagesRead + 1}`);
      await handleNotifications({ page, expectedShopId: shopId, expectedShopName: shopName, maxDismissals: 0, ignorePassiveBanners: true });
      await verifyShop({ page, expectedShopId: shopId, expectedShopName: shopName });
      const summary = await tableSnapshot(page, { maxRows: Infinity, pendingLabelIds });
      if (pagesRead === 0) {
        firstHeaders = summary.headers;
        firstSnapshot = summary.values;
      }
      // An empty DOM alone can mean loading or a changed layout. Accept zero
      // only on the first page, with both Seller Center's explicit zero count
      // and its visible table empty state, and no active loading indicator.
      if (!summary.values.length && pagesRead === 0 && typeof page.evaluate === 'function') {
        const verifiedEmpty = await page.evaluate(() => {
          const visible = el => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';
          const text = el => String(el.innerText || '').replace(/\s+/g, ' ').trim();
          const zeroCount = [...document.querySelectorAll('span,div,p')].some(el => visible(el) && /^Found 0 orders$/i.test(text(el)));
          const emptyTable = [...document.querySelectorAll('table,[role="table"],.custom_scroll_table')].some(el => visible(el)
            && (el.matches('table,[role="table"]') || el.querySelector('table,[role="table"]'))
            && /(?:^|\n)\s*No orders yet\s*(?:\n|$)/i.test(el.innerText || ''));
          const loading = [...document.querySelectorAll('[aria-busy="true"],[role="progressbar"],.arco-spin-loading,.core-spin-loading')].some(visible);
          return zeroCount && emptyTable && !loading;
        }).catch(() => false);
        if (verifiedEmpty === true) {
          pagesRead = 1;
          await progress('Đã xác nhận danh sách có 0 đơn');
          return result(true);
        }
      }
      const signature = summary.values.map(row => `${row.orderId}\u001f${row.status}\u001f${row.placedAt}`).join('\u001e');
      if (!summary.values.length || pageSignatures.has(signature)) throw fail('SELLER_CENTER_PAGINATION_UNCERTAIN', 'Danh sách đơn rỗng hoặc lặp trang; dừng để tránh báo thiếu dữ liệu.');
      pageSignatures.add(signature);
      pagesRead++;
      for (const row of summary.values) {
        const id = String(row.orderId || '').trim();
        if (!id || !String(row.status || '').trim()) continue;
        scannedOrders.add(id);
        if (normalizedOrderStatus(row.status) === 'awaiting collection') awaitingCollection.add(id);
        if (matchesRequestedStatus(row.status, requestedStatus)) matchedOrders.add(id);
      }
      await progress(`Đã quét danh sách trang ${pagesRead}`);
      for (const row of summary.values) {
        const orderId = String(row.orderId || '').trim();
        const rawStatus = String(row.status || '').trim();
        if (!orderId || !rawStatus) throw fail('SELLER_CENTER_LAYOUT_CHANGED', 'Một dòng tóm tắt thiếu Order ID hoặc trạng thái.');
        if (orderIds.has(orderId)) continue;
        orderIds.add(orderId);
        if (!matchesRequestedStatus(rawStatus, requestedStatus)) {
          if (pendingLabelIds?.has(orderId) && ['awaiting collection','shipped','in transit'].includes(normalizedOrderStatus(rawStatus))) {
            pendingLabels.push({orderId, tracking:row.tracking || ''});
          }
          continue;
        }
        if (orders.length >= orderLimit) throw fail('SELLER_CENTER_ORDER_LIMIT_REACHED', `Đã đạt giới hạn ${orderLimit} đơn; chưa đọc đủ danh sách.`);
        await progress(`Đọc chi tiết đơn ${orderId} · trang ${pagesRead}`);
        let detail;
        try { detail = await openOrderAndReadDetailPreview({ page, orderId, shopId, shopName, maxRows: 100 }); }
        catch (error) {
          error.orderId = orderId;
          if (!skipUnavailableDetails || !error.detailsInSeparateTab || !unavailableDetailCodes.has(error.code)) throw error;
          detailIssues.push({orderId, status:rawStatus, code:error.code, message:error.message});
          continue;
        }
        if (detail.orderId !== orderId || detail.openedViaOrderLink !== true) throw fail('SELLER_CENTER_ORDER_DETAIL_ID_UNVERIFIED', 'Chi tiết đơn mở ra không khớp Order ID của dòng tóm tắt.');
        const normalizedStatus = /awaiting shipment|to ship|ready to ship|awaiting collection/.test(normalizedOrderStatus(rawStatus)) ? 'awaiting_shipment'
          : /in transit|shipped/.test(normalizedOrderStatus(rawStatus)) ? 'in_transit'
            : /delivered/.test(normalizedOrderStatus(rawStatus)) ? 'delivered'
              : /cancelled|canceled/.test(normalizedOrderStatus(rawStatus)) ? 'cancelled' : 'unknown';
        orders.push({
          orderId, status: normalizedStatus, statusLabel: rawStatus,
          placedAt: String(detail.placedAt || row.placedAt || ''), tracking: String(detail.tracking || row.tracking || ''),
          labelAvailable: detail.labelAvailable === true,
          items: detail.items.map(item => ({ ...item, lineItemReview: item.lineItemReview === true || !item.lineId })),
          needsLineItemReview: detail.items.some(item => !item.lineId || item.lineItemReview === true)
        });
        await progress(`Đã đọc chi tiết đơn ${orderId} · trang ${pagesRead}`);
        if (detail.separateTab) continue;
        if (typeof page.goBack !== 'function') throw fail('SELLER_CENTER_ORDER_LIST_RETURN_UNAVAILABLE', 'Browser không hỗ trợ quay lại danh sách đơn sau khi đọc chi tiết.');
        try { await page.goBack({ waitUntil: 'domcontentloaded' }); }
        catch { throw fail('SELLER_CENTER_ORDER_LIST_RETURN_FAILED', 'Không quay lại được danh sách đơn; dừng để tránh thao tác trên trang khác.'); }
        try { if (typeof page.waitForNetworkIdle === 'function') await page.waitForNetworkIdle({ idleTime: 350, timeout: 5000 }); } catch {}
        await handleNotifications({ page, expectedShopId: shopId, expectedShopName: shopName, maxDismissals: 0, ignorePassiveBanners: true });
        await verifyShop({ page, expectedShopId: shopId, expectedShopName: shopName });
        const returned = await tableSnapshot(page, { maxRows: Infinity });
        if (!sameOrderSnapshot(returned.values, summary.values)) {
          scanWarning = changedListNotice;
          return result(false);
        }
      }
      const next = await orderPageControl(page, pagesRead);
      if (await next.isDisabled()) {
        if (pagesRead > 1 && next.first && typeof page.waitForFunction === 'function') {
          await progress('Đang đối chiếu lại trang đầu');
          try {
            await next.first();
            await next.waitForPage(1);
          } catch (error) {
            if (error.code !== 'SELLER_CENTER_PAGINATION_UNCERTAIN') throw error;
            scanWarning = changedListNotice;
            return result(true);
          }
          await page.waitForNetworkIdle?.({idleTime:350, timeout:5000}).catch(()=>{});
          await handleNotifications({ page, expectedShopId: shopId, expectedShopName: shopName, maxDismissals: 0, ignorePassiveBanners: true });
          await verifyShop({ page, expectedShopId: shopId, expectedShopName: shopName });
          const first = await tableSnapshot(page);
          if (!sameOrderSnapshot(first.values, firstSnapshot)) {
            scanWarning = changedListNotice;
          }
        }
        await progress(scanWarning ? 'Đã đếm các đơn đọc được' : 'Đã xác nhận hết các trang');
        return result(true);
      }
      if (pagesRead >= pageLimit) throw fail('SELLER_CENTER_PAGE_LIMIT_REACHED', `Đã đạt giới hạn ${pageLimit} trang; chưa xác nhận đã đọc hết.`);
      try { await next.click(); }
      catch { throw fail('SELLER_CENTER_PAGINATION_UNCERTAIN', 'Không chuyển được sang trang tiếp theo.'); }
      if (next.waitForPage) await next.waitForPage(pagesRead + 1);
      try { if (typeof page.waitForNetworkIdle === 'function') await page.waitForNetworkIdle({ idleTime: 350, timeout: 5000 }); } catch {}
      let changed = false;
      for (let attempt = 0; attempt < 20; attempt++) {
        await new Promise(resolve => setTimeout(resolve, 100));
        const current = await tableSnapshot(page, { maxRows: Infinity });
        if (current.values.length && current.values.map(item => `${item.orderId}\u001f${item.status}\u001f${item.placedAt}`).join('\u001e') !== signature) { changed = true; break; }
      }
      if (!changed) throw fail('SELLER_CENTER_PAGINATION_UNCERTAIN', 'Bảng đơn không đổi sau Next; dừng để tránh lặp hoặc bỏ sót.');
    }
    throw fail('SELLER_CENTER_PAGE_LIMIT_REACHED', `Đã đạt giới hạn ${pageLimit} trang; chưa xác nhận đã đọc hết.`);
  }

  async function verifyOrderTable({ page } = {}) {
    await inspectPage(page);
    const snapshot = await tableSnapshot(page);
    return { recognized: true, headerCount: snapshot.headers.length, visibleRowCount: snapshot.values.length };
  }

  async function readOrders({ page, status = '', requireStableLineIds = false, expectedShopId = '', expectedShopName = '' } = {}) {
    await inspectPage(page);
    // The summary list has one row per order and an "Items" count. It cannot
    // supply stable line-item IDs or item quantities for a safe order sync.
    const firstPage = await tableSnapshot(page);
    if (normalize(firstPage.headers[firstPage.indexes.orderId]) === 'order' && (firstPage.indexes.lineId < 0 || firstPage.indexes.quantity < 0)) {
      throw fail('SELLER_CENTER_ORDER_DETAIL_REQUIRED', 'Bảng Order chỉ là danh sách tóm tắt; cần đọc chi tiết từng đơn và line-item ID trước khi đồng bộ.');
    }
    const orders = new Map();
    const pageSignatures = new Set();
    let pagesRead = 0;
    let paginationComplete = false;
    let firstHeaders = [];

    while (true) {
      if (expectedShopName) {
        await handleNotifications({ page, expectedShopId, expectedShopName });
        await verifyShop({ page, expectedShopId, expectedShopName });
      }
      const snapshot = await tableSnapshot(page);
      if (pagesRead === 0) firstHeaders = snapshot.headers;
      const signature = snapshot.values.map(row => `${row.orderId}\u001f${row.lineId}\u001f${row.product}`).join('\u001e');
      if (pageSignatures.has(signature)) throw fail('SELLER_CENTER_PAGINATION_UNCERTAIN', 'Seller Center lặp lại trang đơn; dừng để tránh bỏ sót hoặc đọc trùng.');
      pageSignatures.add(signature);
      pagesRead++;

      for (const row of snapshot.values) {
        const orderId = String(row.orderId || '').trim();
        const rawStatus = String(row.status || '').trim();
        if (!orderId || !rawStatus) throw fail('SELLER_CENTER_LAYOUT_CHANGED', 'Một dòng đơn thiếu Order ID hoặc Status; dừng để nhân viên kiểm tra.');
        const normalizedStatus = normalizedOrderStatus(rawStatus);
        const orderStatus = /awaiting shipment|to ship|ready to ship/.test(normalizedStatus) ? 'awaiting_shipment'
          : /in transit|shipped/.test(normalizedStatus) ? 'in_transit'
            : /delivered/.test(normalizedStatus) ? 'delivered'
              : /cancelled|canceled/.test(normalizedStatus) ? 'cancelled' : 'unknown';
        let order = orders.get(orderId);
        if (!order) {
          order = { orderId, status: orderStatus, statusLabel: rawStatus, placedAt: String(row.placedAt || ''), tracking: String(row.tracking || ''), labelAvailable: row.labelAvailable === true, items: [], needsLineItemReview: false };
          orders.set(orderId, order);
        } else {
          if (order.status !== orderStatus) throw fail('SELLER_CENTER_LAYOUT_CHANGED', 'Các dòng cùng Order ID có trạng thái khác nhau; cần nhân viên kiểm tra.');
          if (row.status && order.statusLabel !== row.status) throw fail('SELLER_CENTER_LAYOUT_CHANGED', 'Các dòng cùng Order ID có nhãn trạng thái khác nhau; cần nhân viên kiểm tra.');
          if (row.tracking && order.tracking && order.tracking !== row.tracking) throw fail('SELLER_CENTER_LAYOUT_CHANGED', 'Các dòng cùng Order ID có tracking khác nhau; cần nhân viên kiểm tra.');
          if (!order.tracking && row.tracking) order.tracking = row.tracking;
          if (row.labelAvailable) order.labelAvailable = true;
        }
        if (row.product || row.sku || row.variant || row.quantity || row.lineId) {
          order.items.push({
            lineId: String(row.lineId || ''),
            sku: String(row.sku || ''),
            product: String(row.product || ''),
            variant: String(row.variant || ''),
            quantity: Number(String(row.quantity || '').replace(/[^\d.-]/g, '')) || 0,
            lineItemReview: !row.lineId
          });
          if (!row.lineId) {
            order.needsLineItemReview = true;
            if (requireStableLineIds) throw fail('SELLER_CENTER_LINE_ITEM_REVIEW_REQUIRED', 'Thiếu line-item ID ổn định; cần đối chiếu trước khi ghi dữ liệu live.');
          }
        }
      }

      for (const order of orders.values()) if (!order.items.length) order.needsLineItemReview = true;
      let next;
      try { next = roleLocator(page, 'button', { name: /^(next|next page)$/i }); }
      catch { throw fail('SELLER_CENTER_LAYOUT_CHANGED', 'Không đọc được nút phân trang theo role/name.'); }
      const nextCount = await next.count();
      if (nextCount === 0) {
        paginationComplete = false;
        break;
      }
      if (nextCount !== 1) throw fail('SELLER_CENTER_PAGINATION_UNCERTAIN', 'Có nhiều nút Next; không thể xác định nút chuyển trang an toàn.');
      if (await next.isDisabled()) { paginationComplete = true; break; }
      await next.click();
      const previous = signature;
      let changed = false;
      for (let attempt = 0; attempt < 20; attempt++) {
        await new Promise(resolve => setTimeout(resolve, 100));
        const current = await tableSnapshot(page);
        if (current.values.map(row => `${row.orderId}\u001f${row.lineId}\u001f${row.product}`).join('\u001e') !== previous) { changed = true; break; }
      }
      if (!changed) throw fail('SELLER_CENTER_PAGINATION_UNCERTAIN', 'Bảng đơn không đổi sau khi chuyển trang; dừng để nhân viên kiểm tra.');
    }
    if (!paginationComplete) throw fail('SELLER_CENTER_PAGINATION_UNVERIFIED', 'Không xác minh được trạng thái phân trang; dừng để tránh báo thiếu đơn.');

    let result = [...orders.values()];
    if (status) result = result.filter(order => normalize(order.status) === normalize(status) || normalizedOrderStatus(order.statusLabel) === normalizedOrderStatus(status));
    return { orders: result, headers: firstHeaders, pagesRead, paginationComplete: true, source: 'seller-center-ui' };
  }

  return {
    enabled,
    status() {
      return {
        integrated: true,
        enabled,
        live: true,
        authorizationVerified: authorizationVerified === true,
        localReadTest: localReadTest === true,
        allowedHosts: hosts,
        capabilities: { verifyShop: enabled, readOrders: enabled, write: false },
        message: enabled
          ? 'Seller Center UI read chỉ hoạt động cho host đã cho phép; các thao tác ghi vẫn bị tắt.'
          : 'Seller Center UI adapter đã nối vào server nhưng đang khóa chờ quyền bằng văn bản và danh sách host được xác minh.'
      };
    },
    verifyShop,
    handleNotifications,
    verifyOrderTable,
    readOrderPreview,
    readOrderDetailPreview,
    openOrderAndReadDetailPreview,
    readAllOrderDetails,
    readOrders,
    performAction() { throw fail('PLATFORM_UI_DISABLED', 'Gửi tin, đăng listing, mua Label và thay đổi đơn thật đang bị khóa.'); }
  };
}
