const seedOrderIds = new Set([
  'ord-18372', 'ord-18371', 'ord-18370', 'ord-18369',
  'ord-18368', 'ord-18367', 'ord-18366'
]);
const seedMessageIds = new Set(['msg-1', 'msg-2', 'msg-3', 'msg-4']);
const seedProductIds = new Set(['prd-1', 'prd-2', 'prd-3', 'prd-4']);
const seedShopIds = new Set(['shop-us', 'shop-uk', 'shop-th']);

function filtered(values, predicate) {
  if (!Array.isArray(values)) return { values, removed: 0 };
  const kept = values.filter(item => !predicate(item));
  return { values: kept, removed: values.length - kept.length };
}

/** Remove only records that are positively identified as local demo fixtures. */
export function cleanDemoState(source) {
  if (!source || typeof source !== 'object' || Array.isArray(source)) {
    throw new TypeError('ShopFlow state must be an object.');
  }
  const state = { ...source };
  const removed = {};
  const clear = (key, predicate) => {
    const result = filtered(state[key], predicate);
    if (Array.isArray(state[key])) state[key] = result.values;
    removed[key] = result.removed;
  };

  clear('orders', item => seedOrderIds.has(item?.id) || item?.sourceSystem === 'seller-center-demo');
  clear('messages', item => seedMessageIds.has(item?.id) || item?.sourceSystem === 'seller-center-demo');
  clear('products', item => seedProductIds.has(item?.id));
  clear('labelFiles', item => item?.source === 'seller-center-demo');
  const referencedShopIds = new Set([
    ...(Array.isArray(state.adsPower?.profiles) ? state.adsPower.profiles.map(profile => profile?.shopId) : []),
    ...(Array.isArray(state.orders) ? state.orders.map(order => order?.shopId) : []),
    ...(Array.isArray(state.messages) ? state.messages.map(message => message?.shopId) : []),
    ...(Array.isArray(state.products) ? state.products.flatMap(product => product?.shopIds || []) : []),
    ...(Array.isArray(state.labelFiles) ? state.labelFiles.map(label => label?.shopId) : [])
  ].filter(Boolean));
  clear('shops', item => seedShopIds.has(item?.id) && !referencedShopIds.has(item.id));
  clear('audit', item => {
    const action = String(item?.action || '').toLowerCase();
    const detail = String(item?.detail || '').toLowerCase();
    return (item?.actor === 'Admin demo' && action === 'khởi tạo workspace')
      || action.includes('simulator') || detail.includes('local simulator');
  });
  if (state.settings?.sheetMode === 'demo') state.settings.sheetMode = 'setup';

  for (const key of ['demoRuns', 'demoActionRequests', 'demoPackageSuggestions']) {
    if (Array.isArray(state[key])) removed[key] = state[key].length;
    state[key] = [];
  }
  return { state, removed };
}

/** Build an empty first-run workspace from the existing schema defaults. */
export function createSetupState(seed) {
  const { state } = cleanDemoState(seed);
  state.shops = [];
  state.orders = [];
  state.messages = [];
  state.products = [];
  state.audit = [];
  state.demoRuns = [];
  state.demoActionRequests = [];
  state.demoPackageSuggestions = [];
  if (state.adsPower && typeof state.adsPower === 'object') {
    state.adsPower = { ...state.adsPower, mode: 'adspower_api', profiles: [], jobs: [], platformLiveEnabled: false };
  }
  return state;
}
