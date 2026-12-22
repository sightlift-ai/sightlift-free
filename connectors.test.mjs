// Tests for the connector list and the script that builds it, on a made-up directory page: node --test connectors.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { itemsOf, nameOf, rowsOf, fileOf, problemWith } from './connectors.mjs';

const require = createRequire(import.meta.url);
require('./connectors.js');
const rows = globalThis.SLConnectors.rows, { OWN_SIGNS, siteOf } = globalThis.SLCount;
const text = (p) => fs.readFileSync(new URL(p, import.meta.url), 'utf8');
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const item = (n, title, site, o = {}) => ({ _id: 'x' + n, slug: 's' + n, title, rank: n, authorUrl: 'https://www.' + site, directoryUrl: 'https://claude.ai/directory/' + id(n), oneLiner: 'Has "quotes" and [brackets]', ...o });
// The page's data comes in pieces that split anywhere, as the real page's does.
function page(items) {
  const data = '1:["x",{"items":' + JSON.stringify(items) + ',"more":[]}]', cut = Math.floor(data.length / 2);
  return '<html>' + [data.slice(0, cut), data.slice(cut)].map((p) => `<script>self.__next_f.push([1,${JSON.stringify(p)}])</script>`).join('') + '</html>';
}

test('the items are read out of the page, wherever its data is split', () => {
  const items = [item(1, 'Acme', 'acme.com'), item(2, 'Beta', 'beta.io')];
  assert.deepEqual(itemsOf(page(items)), items);
  assert.throws(() => itemsOf('<html></html>'), /layout has changed/);
  assert.throws(() => itemsOf(page(items).replace('"more', '').slice(0, 300)), /layout has changed|middle of its list/);
});

test('a connector is named as a person says it', () => {
  for (const [title, name] of [['Zoom for Claude', 'Zoom'], ['Zendesk MCP Bridge', 'Zendesk'], ['Typefully - Social Media Scheduler', 'Typefully'], ['Fathom – Your Meeting Intelligence Layer', 'Fathom'],
    ['Crustdata: B2B Contacts, Prospecting & Recruiting', 'Crustdata'], ['Metabase (Unofficial — Community)', 'Metabase'], ['monday.com', 'monday.com'], ['Justworks Official MCP Server', 'Justworks']]) assert.equal(nameOf(title), name);
});

test('each site gets one connector, and a retired one, a shared site or a maker with no clear one gets none', () => {
  const list = rowsOf([item(1, 'Acme', 'acme.com'), item(2, 'Acme Whiteboard', 'acme.com'), item(3, '[Retiring] Beta', 'beta.io'), item(4, 'Some Tool', 'github.com'),
    item(5, 'One', 'group.com'), item(6, 'Two', 'group.com'), item(7, 'Shop UK', 'shop.co.uk'), item(8, 'Local', 'local.dev', { directoryUrl: 'https://claude.ai/directory/ant.dir.local' }),
    item(9, 'Shopify', 'shopify.com', { slug: 'shopify' })]);
  assert.deepEqual(list.rows, [`Shopify|=shopify|${id(9)}`, `Acme|acme.com|${id(1)}`, `Shop UK|shop.co.uk|${id(7)}`]);
  assert.equal(list.missing.length, OWN_SIGNS.length - 1);
});

test('a list that comes back short, or without the best-known products, is refused', () => {
  const many = (n) => Array.from({ length: n }, (_, i) => 'x' + i);
  assert.match(problemWith({ rows: many(50), missing: [] }, 0), /only 50/);
  assert.match(problemWith({ rows: many(700), missing: [] }, 1000), /down from 1000/);
  assert.match(problemWith({ rows: many(1000), missing: ['Gmail', 'Slack', 'Notion', 'Figma'] }, 1000), /no longer lists Gmail/);
  assert.equal(problemWith({ rows: many(950), missing: ['Gong'] }, 1000), '');
});

test('the shipped list holds every product with a sign of its own, one row for each connector, and no link', () => {
  assert.ok(rows.length >= 400);
  for (const r of rows) assert.match(r, /^[^|]{1,40}\|(=[\w-]+|[a-z0-9.-]+\.[a-z]{2,})\|[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
  assert.equal(new Set(rows.map((r) => r.split('|')[2])).size, rows.length);
  const own = rows.filter((r) => r.includes('|=')).map((r) => r.split('|')[1].slice(1));
  assert.ok(OWN_SIGNS.filter((s) => !own.includes(s.slug)).length <= 3);
  assert.doesNotMatch(text('connectors.js'), /https?:|\u2014/);
  assert.equal(fileOf(rows, globalThis.SLConnectors.built), text('connectors.js'), 'the file is as the script writes it');
  assert.equal(siteOf('admin.shopify.com'), 'shopify.com');
  assert.equal(siteOf('app.shop.co.uk'), 'shop.co.uk');
});

test('every npm release builds the list again, before the package is built', () => {
  const steps = [...text('.github/workflows/publish.yml').matchAll(/^\s*- run: (.+)$/gm)].map((m) => m[1]);
  const at = (s) => steps.findIndex((x) => x.startsWith(s));
  assert.ok(at('node connectors.mjs') >= 0 && at('node connectors.mjs') < at('node build.mjs') && at('node build.mjs') < at('node --test'), steps.join(' > '));
  assert.ok(JSON.parse(text('package.json')).files.includes('connectors.js'));
});
