import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const projectRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const source = await readFile(path.join(projectRoot, 'public', 'ideas.js'), 'utf8');
const match = source.match(/function manualEtsySearchTarget\([\s\S]*?\r?\n}\r?\n/);
assert.ok(match, 'manual Etsy search helper exists in the Idea page');
const context = { URL, ideaSearchValues: { source: 'etsy' } };
runInNewContext(`globalThis.searchTarget = (${match[0].trim()});`, context);

test('manual Etsy search builds a normal browser search URL from the keyword', () => {
  const result = context.searchTarget({ keyword: 'press-on nails & floral', sourceUrl: '' });
  const url = new URL(result);
  assert.equal(url.origin, 'https://www.etsy.com');
  assert.equal(url.pathname, '/search');
  assert.equal(url.searchParams.get('q'), 'press-on nails & floral');
});

test('manual Etsy search opens only an HTTPS Etsy listing or an Etsy keyword search', () => {
  assert.equal(context.searchTarget({ keyword: 'ignored', sourceUrl: 'https://www.etsy.com/listing/123/example' }), 'https://www.etsy.com/listing/123/example');
  assert.equal(context.searchTarget({ keyword: 'safe query', sourceUrl: 'https://example.invalid/listing/123' }), 'https://www.etsy.com/search?q=safe+query');
  assert.equal(context.searchTarget({ keyword: '', sourceUrl: 'https://example.invalid/listing/123' }), '');
  context.ideaSearchValues.source = 'manual';
  assert.equal(context.searchTarget({ keyword: 'safe query', sourceUrl: '' }), '');
});
