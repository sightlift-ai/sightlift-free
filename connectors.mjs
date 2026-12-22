// Rebuilds connectors.js, the connectors a read can suggest, from Claude's own directory.
// Every npm release runs it before the build (.github/workflows/publish.yml), so each version ships the directory as it stands that day
// (Michael, 2026-12-22). Run it by hand with `node connectors.mjs`, or `node connectors.mjs FILE` on a saved copy of the page.
// The directory's list page holds every entry as data, so this makes one request.
// Neither the command line nor the page ever does: they read the list that shipped.
// It stops, and writes nothing, when the page changes shape or the list comes back much shorter than the one it replaces.
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const PAGE = 'https://claude.com/marketplace/plugins';
const OUT = new URL('connectors.js', import.meta.url);
createRequire(import.meta.url)('./count.js');
const { OWN_SIGNS, siteOf } = globalThis.SLCount;

// Sites that many makers share, or whose maker has several products: a link there does not say which connector fits.
// Their products need a sign of their own in count.js (OWN_SIGNS).
const SHARED = new Set(('github.com github.io gitlab.com google.com microsoft.com apple.com amazon.com adobe.com zoho.com intuit.com salesforce.com zoom.com ' +
  'anthropic.com claude.com claude.ai modelcontextprotocol.io linkedin.com x.com youtube.com medium.com notion.site vercel.app netlify.app ' +
  'herokuapp.com workers.dev pages.dev npmjs.com huggingface.co').split(' '));
// The build refuses a page that holds these, so a name or a site with one is left out rather than stopping a release.
const REFUSED = /\b(fetch|sendBeacon|XMLHttpRequest|WebSocket|EventSource)\b/;
const ID = /^https:\/\/claude\.ai\/directory\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/;
const MIN_ROWS = 400;      // fewer than this is a page read wrong, not a directory that shrank
const MIN_SHARE = 0.8;     // of the rows the last list held
const MAX_MISSING = 3;     // of the products with a sign of their own

// The page's own data comes as pieces of one long string, which holds the list as "items":[{...}].
export function itemsOf(html) {
  let text = '';
  for (const [, piece] of html.matchAll(/self\.__next_f\.push\(\[1,("(?:[^"\\]|\\.)*")\]\)/g)) text += JSON.parse(piece);
  const start = text.indexOf('"items":[{"_id"');
  if (start < 0) throw new Error('the directory page holds no list of items: its layout has changed');
  const from = start + '"items":'.length;
  let depth = 0, quoted = false;
  for (let i = from; i < text.length; i++) {
    const ch = text[i];
    if (quoted) { if (ch === '\\') i += 1; else if (ch === '"') quoted = false; continue; }
    if (ch === '"') quoted = true;
    else if (ch === '[' || ch === '{') depth += 1;
    else if (ch === ']' || ch === '}') { depth -= 1; if (!depth) return JSON.parse(text.slice(from, i + 1)); }
  }
  throw new Error('the directory page ends in the middle of its list');
}

// A connector's name as a person says it: "Zoom for Claude" is Zoom, and what follows a dash, a colon or a bar is a tagline.
export function nameOf(title) {
  return String(title || '').replace(/\s+(?:[-–—|]\s.*|\(.*\)\s*)$/, '').replace(/:\s.*$/, '')
    .replace(/\s+for Claude$/i, '').replace(/\s+(?:official\s+)?MCP(?:\s+(?:server|bridge))?$/i, '').replace(/\s+connector$/i, '').replace(/[|—]/g, ' ').replace(/\s+/g, ' ').trim();
}

const plain = (s) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
const hostOf = (url) => { try { return new URL(url).hostname.toLowerCase(); } catch { return ''; } };

export function rowsOf(items) {
  const live = items.filter((x) => x && ID.test(x.directoryUrl || '') && x.title && !/\bretir(?:ing|ed)\b|\bdeprecated\b/i.test(x.title));
  const byRank = (a, b) => (a.rank || 1e9) - (b.rank || 1e9);
  const idOf = (x) => ID.exec(x.directoryUrl)[1];
  const own = [], missing = [], taken = new Set();
  // The products with a sign of their own, by their place in the directory, or by name when that has moved.
  for (const s of OWN_SIGNS) {
    const x = live.find((y) => y.slug === s.slug) || live.filter((y) => nameOf(y.title) === s.name).sort(byRank)[0];
    if (!x) { missing.push(s.name); continue; }
    own.push(`${s.name}|=${s.slug}|${idOf(x)}`);
    taken.add(siteOf(hostOf(x.authorUrl)));
  }
  // Every other connector, by its maker's website. A maker with several gets the one named for the site, or none.
  const bySite = new Map();
  for (const x of live) {
    const site = siteOf(hostOf(x.authorUrl));
    if (!site || SHARED.has(site) || taken.has(site) || REFUSED.test(site) || REFUSED.test(x.title)) continue;
    bySite.set(site, (bySite.get(site) || []).concat(x));
  }
  const rest = [];
  for (const [site, xs] of bySite) {
    const label = plain(site.split('.')[0]);
    const x = xs.length === 1 ? xs[0] : xs.filter((y) => plain(nameOf(y.title)).startsWith(label)).sort(byRank)[0];
    const name = x && nameOf(x.title);
    if (name && name.length <= 40) rest.push(`${name}|${site}|${idOf(x)}`);
  }
  rest.sort((a, b) => (a.toLowerCase() < b.toLowerCase() ? -1 : 1));
  return { rows: own.concat(rest), missing };
}

export function fileOf(rows, day) {
  return `// Built by connectors.mjs from Claude's own directory, ${PAGE.replace('https://', '')}. Do not edit it: every npm release builds it again.\n` +
    '// Each row is a connector\'s name, its maker\'s website (or = and the sign in count.js that tells it), and its id in Claude\'s directory.\n' +
    `(function (root) {\n  root.SLConnectors = { built: ${JSON.stringify(day)}, rows: [\n` +
    rows.map((r) => '    ' + JSON.stringify(r)).join(',\n') + '\n  ] };\n})(typeof self !== \'undefined\' ? self : globalThis);\n';
}

// What is wrong with a new list, or nothing.
export function problemWith({ rows, missing }, before) {
  if (rows.length < MIN_ROWS) return `only ${rows.length} connectors came back, and the directory holds far more`;
  if (before && rows.length < MIN_SHARE * before) return `${rows.length} connectors came back, down from ${before}`;
  if (missing.length > MAX_MISSING) return `the directory no longer lists ${missing.join(', ')}`;
  return '';
}

async function main(file) {
  let html;
  if (file) html = fs.readFileSync(file, 'utf8');
  else {
    const res = await fetch(PAGE, { signal: AbortSignal.timeout(60000) });
    if (!res.ok) throw new Error(`${PAGE} answered ${res.status}`);
    html = await res.text();
  }
  const list = rowsOf(itemsOf(html));
  const before = fs.existsSync(OUT) ? (fs.readFileSync(OUT, 'utf8').match(/^    "/gm) || []).length : 0;
  const problem = problemWith(list, before);
  if (problem) throw new Error(problem + '. connectors.js is unchanged.');
  fs.writeFileSync(OUT, fileOf(list.rows, new Date().toISOString().slice(0, 10)));
  console.log(`connectors.js: ${list.rows.length} connectors` + (before ? `, ${before} before` : '') +
    (list.missing.length ? `. No longer in the directory, so left out: ${list.missing.join(', ')}` : ''));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main(process.argv[2]).catch((err) => { console.error('The connector list was not rebuilt: ' + err.message); process.exit(1); });
}
