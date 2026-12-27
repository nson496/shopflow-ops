const clean = value => String(value ?? '').trim().toUpperCase();
const positive = value => Number.isFinite(Number(value)) && Number(value) > 0;
const amount = value => value !== null && value !== undefined && String(value).trim() !== '' && Number.isFinite(Number(value)) && Number(value) >= 0;
const dimensions = value => Array.isArray(value) && value.length === 3 && value.every(positive)
  ? value.map(Number).join('x') : '';

// Rows must come from the read-only Shipping column of an existing order Sheet.
// This module only decides whether a fee may proceed; it never changes the Sheet.
export function assessShippingCost({ current, history = [], lookbackDays = 90, at = new Date() } = {}) {
  if (!Number.isInteger(lookbackDays) || lookbackDays < 1) return { allowed: false, reason: 'LOOKBACK_NOT_CONFIGURED' };
  if (!current || !amount(current.fee) || !positive(current.weightGrams) || !dimensions(current.dimensionsCm)
    || !clean(current.market) || !clean(current.carrier) || !clean(current.service) || !clean(current.currency)) {
    return { allowed: false, reason: 'CURRENT_FEE_DETAILS_INCOMPLETE' };
  }
  const now = new Date(at).getTime();
  if (!Number.isFinite(now)) return { allowed: false, reason: 'INVALID_COMPARISON_TIME' };
  const earliest = now - lookbackDays * 86_400_000;
  const comparable = history.filter(row => row?.source === 'order-sheet-history'
    && clean(row.market) === clean(current.market)
    && clean(row.carrier) === clean(current.carrier)
    && clean(row.service) === clean(current.service)
    && clean(row.currency) === clean(current.currency)
    && Number(row.weightGrams) === Number(current.weightGrams)
    && dimensions(row.dimensionsCm) === dimensions(current.dimensionsCm)
    && Number.isFinite(new Date(row.placedAt).getTime())
    && new Date(row.placedAt).getTime() >= earliest
    && new Date(row.placedAt).getTime() <= now);
  if (!comparable.length) return { allowed: false, reason: 'NO_EQUIVALENT_HISTORY' };
  if (comparable.some(row => !amount(row.shipping))) return { allowed: false, reason: 'HISTORY_SHIPPING_INCOMPLETE' };
  const historicalMaximum = Math.max(...comparable.map(row => Number(row.shipping)));
  if (Number(current.fee) > historicalMaximum) return { allowed: false, reason: 'FEE_EXCEEDS_EQUIVALENT_HISTORY', historicalMaximum, comparableCount: comparable.length };
  return { allowed: true, reason: 'WITHIN_EQUIVALENT_HISTORY', historicalMaximum, comparableCount: comparable.length };
}
