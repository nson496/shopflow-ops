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
