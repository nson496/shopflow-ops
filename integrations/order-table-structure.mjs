// Runs in the Orders tab. Return DOM handles for just the selected table's rows.
export function locateOrdersTable({ aliases, statusNames, limit = null }) {
  const tablesSelector = 'table,[role="table"],[role="grid"],[role="treegrid"]';
  const widgetSelector = '.core-table,.arco-table,.ant-table,.pulse-table,.custom_scroll_table,[data-testid="orders-table"]';
  const normalize = value => String(value || '').normalize('NFKC').toLowerCase()
    .replace(/[_-]+/g, ' ').replace(/\s*[:.?]+\s*$/, '').replace(/\s+/g, ' ').trim();
  const visible = node => node.getClientRects().length > 0
    && !node.closest('[hidden],[aria-hidden="true"]')
    && !['hidden','collapse'].includes(getComputedStyle(node).visibility);
  const label = node => node.innerText || node.textContent || '';
  const headerOptions = node => [node.getAttribute('aria-label'), node.getAttribute('title'),
    label(node),label(node).split(/\r?\n/)[0]].map(normalize).filter(Boolean);
  const roleRows = 'tr,[role="row"]';
  const own = (root, selector, ownerSelector) =>
    Array.from(root.querySelectorAll(selector)).filter(node => node.closest(ownerSelector) === root && visible(node));
  const locateOrderCards = () => {
    const acceptedStatuses = new Set(statusNames.map(normalize));
    const idPattern = /(?<!\d)\d{15,24}(?!\d)/g;
    const elements = Array.from(document.querySelectorAll('body *')).filter(visible);
    const rows = new Map();
    for (const leaf of elements) {
      if (leaf.children.length || !/(?<!\d)\d{15,24}(?!\d)/.test(label(leaf))) continue;
      const leafIds = [...String(label(leaf)).matchAll(idPattern)].map(match => match[0]);
      if (new Set(leafIds).size !== 1) continue;
      const orderId = leafIds[0];
      let selected = null;
      for (let root = leaf; root && root !== document.body; root = root.parentElement) {
        if (!visible(root)) continue;
        const text = String(label(root)).trim();
        const uniqueIds = [...new Set([...text.matchAll(idPattern)].map(match => match[0]))];
        if (uniqueIds.length !== 1 || uniqueIds[0] !== orderId) continue;
        const statuses = [...new Set(text.split(/\r?\n/).map(value => value.trim()).filter(Boolean)
          .filter(value => acceptedStatuses.has(normalize(value))))];
        if (statuses.length !== 1) continue;
        const statusElement = [root, ...root.querySelectorAll('*')].find(node => visible(node) && normalize(label(node)) === normalize(statuses[0])) || root;
        const dateMatch = text.match(/\b(\d{1,2})\/(\d{1,2})\/(\d{4})(?:\s+\d{1,2}:\d{2}(?::\d{2})?\s*(?:AM|PM)?)?/i);
        const placedAt = dateMatch ? `${dateMatch[3]}-${dateMatch[1].padStart(2, '0')}-${dateMatch[2].padStart(2, '0')}` : '';
        const trackingMatches = [...text.matchAll(/\bUSPS[\s,]+(\d{22})(?![\d.…])/gi)].map(match => match[1]);
        selected = {
          row: root, cells: [leaf.closest('a,[role="link"]') || leaf, statusElement], orderId, status: statuses[0], placedAt,
          tracking: [...new Set(trackingMatches)].length === 1 ? trackingMatches[0] : '',
          labelAvailable: /\b(?:print documents|shipping label)\b/i.test(text)
        };
        break;
      }
      if (selected) rows.set(orderId, selected);
      if (Number.isFinite(limit) && rows.size >= limit) break;
    }
    return [...rows.values()];
  };

  const tables = Array.from(document.querySelectorAll(tablesSelector)).filter(visible).map(node => {
    const rows = own(node, roleRows, tablesSelector);
    const headerRows = rows.map(row => own(row, 'th,[role="columnheader"]', roleRows)
      .filter(cell => (cell.getAttribute('colspan') || '1') === '1'));
    const headerCandidates = headerRows.flatMap(cells => {
      if (!cells.length) return [];
      const options=cells.map(headerOptions);
      const indexes = {};
      for (const [field, names] of Object.entries(aliases)) {
        const matches = options.flatMap((values, index) => values.some(value => names.includes(value)) ? [index] : []);
        indexes[field] = matches.length === 1 ? matches[0] : -1;
      }
      if (indexes.orderId < 0 || indexes.status < 0 || indexes.orderId === indexes.status) return [];
      const headers = cells.map((cell, index) => {
        const field = Object.keys(indexes).find(name => indexes[name] === index);
        const matched = field && options[index].find(value => aliases[field].includes(value));
        return matched || label(cell).trim() || options[index][0] || '';
      });
      return [{ headers, indexes }];
    });
    const data = rows.map(row => ({ row, cells: own(row, 'td,[role="cell"],[role="gridcell"]', roleRows) }))
      .filter(item => item.cells.some(cell => label(cell).trim()));
    return { widget: node.closest(widgetSelector) || node.parentElement, headerCandidates, data };
  });

  const choices = [];
  const empty = [];
  for (const source of tables) {
    for (const { headers, indexes } of source.headerCandidates) {
      const bodies = source.data.length ? [source] : tables.filter(table => table !== source
        && table.widget === source.widget && !table.headerCandidates.length && table.data.length);
      if (!bodies.length) {
        empty.push({ headers, indexes });
        continue;
      }
      for (const body of bodies) {
        // For a split header, corroborate the association from actual Order ID and status values.
        const matches = body.data.every(item => {
          if (item.cells.length !== headers.length) return false;
          const id = label(item.cells[indexes.orderId]);
          const status = normalize(label(item.cells[indexes.status]).split(/\r?\n/).find(line => line.trim()));
          return /(?<!\d)\d{15,24}(?!\d)/.test(id) && (body === source ? Boolean(status) : statusNames.includes(status));
        });
        if (!matches) continue;
        const key = JSON.stringify([headers.map(normalize), indexes]);
        if (!choices.some(item => item.body === body && item.key === key)) {
          choices.push({ body, key, headers, indexes });
        }
      }
    }
  }
  if (choices.length === 1) {
    const { headers, indexes, body } = choices[0];
    return { info: { headers, indexes }, rows: limit === null ? body.data : body.data.slice(0, limit) };
  }
  // Allow the existing zero-orders verifier to check the empty table afterwards.
  if (!choices.length && empty.length === 1) return { info: empty[0], rows: [] };
  // TikTok can render Manage orders as responsive order cards instead of a
  // semantic table. Each card groups an Order ID and a standalone status,
  // but has no column headers to match. Read only those two verified fields
  // plus non-sensitive operational metadata from the smallest unique card.
  if (!choices.length && !empty.length && tables.every(table => !table.headerCandidates.length)) {
    const cardRows = locateOrderCards();
    if (cardRows.length) return {
      info: { cardRows: true, headers: ['Order', 'Order status'], indexes: { orderId: 0, status: 1 }, tableCount: tables.length },
      rows: cardRows
    };
  }
  return {
    info: {
      problem: choices.length > 1 ? 'ambiguous' : 'missing',
      tableCount: tables.length,
      matchedHeaders: tables.reduce((sum, table) => sum + table.headerCandidates.length, 0),
      matchedBodies: choices.length
    },
    rows: []
  };
}
