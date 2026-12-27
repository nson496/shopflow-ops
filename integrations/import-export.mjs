import { inflateRawSync } from 'node:zlib';

const MAX_FILE_BYTES = 10_000_000;
const MAX_ROWS = 10_000;
const MAX_COLUMNS = 100;
const BUILTIN_DATE_FORMATS = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 45, 46, 47, 50, 51, 52, 53, 54, 55, 56, 57, 58]);

function decodeEntities(value) {
  return String(value || '').replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (match, entity) => {
    const key = entity.toLowerCase();
    if (key === 'amp') return '&';
    if (key === 'lt') return '<';
    if (key === 'gt') return '>';
    if (key === 'quot') return '"';
    if (key === 'apos') return "'";
    const number = key.startsWith('#x') ? Number.parseInt(key.slice(2), 16) : Number.parseInt(key.slice(1), 10);
    try { return Number.isFinite(number) ? String.fromCodePoint(number) : match; } catch { return match; }
  });
}

function parseDelimited(source, delimiter) {
  const rows = [];
  let row = [], cell = '', quoted = false;
  for (let i = 0; i < source.length; i++) {
    const ch = source[i];
    if (quoted) {
      if (ch === '"' && source[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === delimiter) { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && source[i + 1] === '\n') i++;
      row.push(cell); rows.push(row); row = []; cell = '';
      if (rows.length > MAX_ROWS + 1) throw new Error('File có quá 10.000 dòng.');
    } else cell += ch;
  }
  if (quoted) throw new Error('CSV có dấu ngoặc kép chưa được đóng.');
  if (cell || row.length) { row.push(cell); rows.push(row); }
  const width = Math.max(0, ...rows.map(line => line.length));
  if (width > MAX_COLUMNS) throw new Error('File có quá 100 cột.');
  return rows.map(line => Array.from({ length: width }, (_, index) => String(line[index] ?? '').trim()));
}

function chooseDelimiter(source) {
  const firstLine = String(source).split(/\r?\n/, 1)[0] || '';
  const options = [',', '\t', ';'];
  return options.map(delimiter => ({ delimiter, count: firstLine.split(delimiter).length })).sort((a, b) => b.count - a.count)[0].delimiter;
}

function xmlText(xml) {
  return [...String(xml || '').matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map(match => decodeEntities(match[1])).join('');
}

function unzipEntries(buffer) {
  let end = -1;
  const lower = Math.max(0, buffer.length - 65_557);
  for (let i = buffer.length - 22; i >= lower; i--) if (buffer.readUInt32LE(i) === 0x06054b50) { end = i; break; }
  if (end < 0) throw new Error('XLSX thiếu cấu trúc ZIP hợp lệ.');
  const count = buffer.readUInt16LE(end + 10);
  const centralOffset = buffer.readUInt32LE(end + 16);
  let offset = centralOffset;
  const entries = new Map();
  for (let index = 0; index < count; index++) {
    if (buffer.readUInt32LE(offset) !== 0x02014b50) throw new Error('XLSX có danh mục ZIP không hợp lệ.');
    const flags = buffer.readUInt16LE(offset + 8);
    const method = buffer.readUInt16LE(offset + 10);
    const compressedSize = buffer.readUInt32LE(offset + 20);
    const nameLength = buffer.readUInt16LE(offset + 28);
    const extraLength = buffer.readUInt16LE(offset + 30);
    const commentLength = buffer.readUInt16LE(offset + 32);
    const localOffset = buffer.readUInt32LE(offset + 42);
    const name = buffer.subarray(offset + 46, offset + 46 + nameLength).toString('utf8');
    offset += 46 + nameLength + extraLength + commentLength;
    if (!name.startsWith('xl/') || name.includes('..')) continue;
    if (flags & 1) throw new Error('XLSX được mã hóa; hãy xuất lại file không đặt mật khẩu.');
    if (method !== 0 && method !== 8) continue;
    if (buffer.readUInt32LE(localOffset) !== 0x04034b50) throw new Error('XLSX có entry ZIP không hợp lệ.');
    const localNameLength = buffer.readUInt16LE(localOffset + 26);
    const localExtraLength = buffer.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLength + localExtraLength;
    const compressed = buffer.subarray(dataStart, dataStart + compressedSize);
    const raw = method === 8 ? inflateRawSync(compressed, { maxOutputLength: MAX_FILE_BYTES }) : compressed;
    if (raw.length > MAX_FILE_BYTES) throw new Error('XLSX giải nén vượt quá giới hạn an toàn.');
    entries.set(name, raw.toString('utf8'));
  }
  return entries;
}

function columnIndex(reference) {
  const letters = String(reference || '').match(/^[A-Z]+/i)?.[0]?.toUpperCase() || '';
  let value = 0;
  for (const letter of letters) value = value * 26 + letter.charCodeAt(0) - 64;
  return value - 1;
}

function xmlAttribute(attributes, name) {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return String(attributes || '').match(new RegExp(`\\b${escaped}="([^"]*)"`))?.[1] || '';
}

function xlsxDateStyles(stylesXml) {
  const formats = new Map();
  const numFmts = stylesXml.match(/<numFmts\b[^>]*>([\s\S]*?)<\/numFmts>/)?.[1] || '';
  for (const match of numFmts.matchAll(/<numFmt\b([^>]*)\/?\s*>/g)) {
    const id = Number(xmlAttribute(match[1], 'numFmtId'));
    if (Number.isFinite(id)) formats.set(id, xmlAttribute(match[1], 'formatCode'));
  }
  const xfs = stylesXml.match(/<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/)?.[1] || '';
  const dateStyles = new Set();
  let styleIndex = 0;
  for (const match of xfs.matchAll(/<xf\b([^>]*)\/?\s*>/g)) {
    const formatId = Number(xmlAttribute(match[1], 'numFmtId') || 0);
    const formatCode = formats.get(formatId) || '';
    const cleaned = formatCode.replace(/"(?:[^"]|"")*"/g, '').replace(/\\./g, '').replace(/_.|\*./g, '').replace(/\[[^\]]*\]/g, '').toLowerCase();
    if (BUILTIN_DATE_FORMATS.has(formatId) || /[ydhs]/.test(cleaned) || /m{1,4}/.test(cleaned)) dateStyles.add(styleIndex);
    styleIndex++;
  }
  return dateStyles;
}

function formatExcelSerial(raw, date1904) {
  const serial = Number(raw);
  if (!Number.isFinite(serial) || serial < 0 || serial > 2_958_465) return { error: true };
  let days = Math.floor(serial);
  let milliseconds = Math.round((serial - days) * 86_400_000);
  if (milliseconds >= 86_400_000) { days++; milliseconds = 0; }
  if (!date1904 && days === 60) return { error: true };
  if (!date1904 && days > 60) days--;
  const base = date1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, 31);
  const value = new Date(base + days * 86_400_000 + milliseconds);
  if (!Number.isFinite(value.getTime()) || value.getUTCFullYear() > 9999) return { error: true };
  const date = `${String(value.getUTCFullYear()).padStart(4, '0')}-${String(value.getUTCMonth() + 1).padStart(2, '0')}-${String(value.getUTCDate()).padStart(2, '0')}`;
  if (!milliseconds) return { value: date };
  const time = `${String(value.getUTCHours()).padStart(2, '0')}:${String(value.getUTCMinutes()).padStart(2, '0')}:${String(value.getUTCSeconds()).padStart(2, '0')}`;
  const fraction = value.getUTCMilliseconds() ? `.${String(value.getUTCMilliseconds()).padStart(3, '0')}` : '';
  return { value: `${date}T${time}${fraction}` };
}

function normalizeXlsxDate(raw) {
  const text = decodeEntities(raw).trim();
  const match = text.match(/^(\d{4}-\d{2}-\d{2})(?:T(\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?)(Z|[+-]\d{2}:\d{2})?)?$/i);
  return match ? { value: `${match[1]}${match[2] ? `T${match[2]}${match[3] || ''}` : ''}` } : { error: true };
}

function parseXlsx(buffer) {
  const entries = unzipEntries(buffer);
  const sheetPath = [...entries.keys()].filter(name => /^xl\/worksheets\/sheet\d+\.xml$/.test(name)).sort()[0];
  if (!sheetPath) throw new Error('XLSX không có worksheet có thể đọc.');
  const styles = xlsxDateStyles(entries.get('xl/styles.xml') || '');
  const workbook = entries.get('xl/workbook.xml') || '';
  const date1904 = /<workbookPr\b[^>]*\bdate1904="(?:1|true)"/i.test(workbook);
  const shared = entries.get('xl/sharedStrings.xml') || '';
  const strings = [...shared.matchAll(/<si(?:\s[^>]*)?>([\s\S]*?)<\/si>/g)].map(match => xmlText(match[1]));
  const sheet = entries.get(sheetPath) || '';
  const rows = [], rowNumbers = [], dateCells = [], dateErrors = [];
  for (const rowMatch of sheet.matchAll(/<row(?:\s[^>]*)?>([\s\S]*?)<\/row>/g)) {
    const rowTag = rowMatch[0].slice(0, rowMatch[0].indexOf('>') + 1);
    const rowNumber = Number(xmlAttribute(rowTag, 'r')) || rows.length + 1;
    const row = [];
    for (const cellMatch of rowMatch[1].matchAll(/<c\b([^>]*)>([\s\S]*?)<\/c>|<c\b([^>]*)\/>/g)) {
      const attrs = cellMatch[1] || cellMatch[3] || '';
      const content = cellMatch[2] || '';
      const ref = attrs.match(/\br="([A-Z]+\d+)"/i)?.[1] || '';
      const index = columnIndex(ref);
      if (index < 0 || index >= MAX_COLUMNS) continue;
      const type = attrs.match(/\bt="([^"]+)"/)?.[1] || '';
      const raw = content.match(/<v>([\s\S]*?)<\/v>/)?.[1] || '';
      let value = raw;
      if (type === 's') value = strings[Number(raw)] || '';
      else if (type === 'inlineStr') value = xmlText(content);
      else if (type === 'd') {
        const converted = normalizeXlsxDate(raw);
        if (converted.error) dateErrors.push({ row: rowNumber, columnIndex: index, reason: 'Invalid XLSX date value.' });
        else { value = converted.value; dateCells.push({ row: rowNumber, columnIndex: index }); }
      } else {
        value = decodeEntities(raw);
        const styleIndex = Number(xmlAttribute(attrs, 's') || 0);
        if ((type === '' || type === 'n') && raw && styles.has(styleIndex)) {
          const converted = formatExcelSerial(raw, date1904);
          if (converted.error) dateErrors.push({ row: rowNumber, columnIndex: index, reason: 'Invalid Excel date serial.' });
          else { value = converted.value; dateCells.push({ row: rowNumber, columnIndex: index }); }
        }
      }
      row[index] = value;
    }
    rows.push(Array.from({ length: Math.max(0, ...row.map((_, index) => index + 1)) }, (_, index) => String(row[index] ?? '').trim()));
    rowNumbers.push(rowNumber);
    if (rows.length > MAX_ROWS + 1) throw new Error('File có quá 10.000 dòng.');
  }
  const width = Math.max(0, ...rows.map(row => row.length));
  return {
    rows: rows.map(row => Array.from({ length: width }, (_, index) => row[index] ?? '')),
    rowNumbers,
    dateCells,
    dateErrors
  };
}

export function parseOrderImportFile(name, base64) {
  const filename = String(name || '').slice(0, 180);
  const extension = filename.toLowerCase().split('.').at(-1);
  if (!['csv', 'tsv', 'xlsx'].includes(extension)) throw new Error('Chỉ nhận file CSV, TSV hoặc XLSX.');
  const content = Buffer.from(String(base64 || ''), 'base64');
  if (!content.length || content.length > MAX_FILE_BYTES) throw new Error('File rỗng hoặc lớn hơn 10 MB.');
  const parsed = extension === 'xlsx'
    ? parseXlsx(content)
    : { rows: parseDelimited(content.toString('utf8').replace(/^\uFEFF/, ''), extension === 'tsv' ? '\t' : chooseDelimiter(content.toString('utf8'))), dateCells: [], dateErrors: [] };
  const sourceRows = parsed.rowNumbers || parsed.rows.map((_, index) => index + 1);
  const clean = parsed.rows.map((row, index) => ({ row, sourceRow: sourceRows[index] })).filter(({ row }) => row.some(cell => String(cell || '').trim() !== ''));
  if (clean.length < 2) throw new Error('File cần có header và ít nhất một dòng dữ liệu.');
  const headers = clean[0].row.map(value => String(value || '').trim().slice(0, 200));
  if (!headers.length || headers.some(header => !header)) throw new Error('Tất cả cột cần có header để nhân viên xác nhận mapping.');
  const dataRows = clean.slice(1);
  const rowIndexes = new Map(dataRows.map((item, index) => [item.sourceRow, index]));
  return {
    filename,
    headers,
    rows: dataRows.map(({ row }) => Array.from({ length: headers.length }, (_, index) => String(row[index] ?? '').slice(0, 4000))),
    sourceRows: dataRows.map(item => item.sourceRow),
    dateCells: parsed.dateCells.filter(cell => rowIndexes.has(cell.row)).map(cell => ({ rowIndex: rowIndexes.get(cell.row), columnIndex: cell.columnIndex })),
    dateErrors: parsed.dateErrors.filter(cell => rowIndexes.has(cell.row)).map(cell => ({ rowIndex: rowIndexes.get(cell.row), sourceRow: cell.row, columnIndex: cell.columnIndex, reason: cell.reason }))
  };
}
