/** Match a candidate URL byte-for-byte against ShopFlow's known order lines. */
export function findExactOrderLinkMatches(orders, linkMockup) {
  const exactLink = String(linkMockup ?? '');
  if (!exactLink) return [];
  const matches = [];
  for (const order of Array.isArray(orders) ? orders : []) {
    for (const item of Array.isArray(order?.items) ? order.items : []) {
      const links = [item?.linkMockup, item?.productUrl].filter(value => typeof value === 'string');
      if (!links.some(value => value === exactLink)) continue;
      matches.push({
        orderId: String(order.orderId || ''),
        shopId: String(order.shopId || ''),
        lineItemId: String(item.lineId || item.lineItemId || '')
      });
    }
  }
  return matches;
}

/** Inspect only the order URL columns; never return buyer or other row data. */
export function inspectExactOrderSheetLinks({ headers, values, linkMockup }) {
  const exactLink = String(linkMockup ?? '');
  const headerList = Array.isArray(headers) ? headers : [];
  const linkColumns = headerList
    .map((header, index) => ({ header: String(header ?? ''), index }))
    .filter(item => item.header === 'Link mockup' || item.header === 'Link SP');
  if (!exactLink || linkColumns.length === 0) {
    return { available: false, status: 'needs_review', columns: [], matches: [], matchCount: 0 };
  }

  const rows = Array.isArray(values) ? values : [];
  const orderIdColumn = headerList.indexOf('ID Order');
  const isExactLink = cell => {
    if (cell && typeof cell === 'object') {
      const candidates = [cell.hyperlink, cell.value, cell.effectiveValue?.stringValue, cell.userEnteredValue?.stringValue];
      return candidates.some(value => typeof value === 'string' && value === exactLink);
    }
    return String(cell ?? '') === exactLink;
  };
  const matches = [];
  for (let index = 1; index < rows.length; index++) {
    const row = Array.isArray(rows[index]) ? rows[index] : [];
    if (!linkColumns.some(column => isExactLink(row[column.index]))) continue;
    matches.push({ row: index + 1, orderId: orderIdColumn < 0 ? '' : String(row[orderIdColumn] ?? '') });
  }
  return {
    available: true,
    status: matches.length ? 'matched' : 'no_exact_match',
    columns: linkColumns.map(item => item.header),
    matches,
    matchCount: matches.length,
    coverage: 'not_certified'
  };
}
