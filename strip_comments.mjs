// Strips the HTML, CSS and JS comments from the pages SightLift publishes, and checks that none survive.
//
// The source keeps its comments for the people who read it; the pages ship without them, since a
// comment is notes for us that any visitor can read with View Source.
// Two repositories hold this same file, and a fix to one belongs in the other:
// - sightlift-ai/sightlift-site, tools/strip_comments.mjs: deploy-site.yml strips the staged copy of
//   sightlift.ai (/tmp/marketing-public) and then checks it, so a comment that survives fails the deploy
//   before anything uploads; publish-allowlist.yml does the same on every pull request.
// - sightlift-ai/sightlift-free, strip_comments.mjs: build.mjs strips the page it builds and fails the
//   build if a comment survives in any of dist/.
//
// Usage:
//   node strip_comments.mjs <directory>          strip every .html, .css, .js, .mjs, .svg and .xml file in place
//   node strip_comments.mjs <directory> --check  change nothing; report each comment left
// Exit 0 is clean, 3 is a finding or a file it cannot read safely.
//
// What it reads:
// - Markup (.html, .svg, .xml): <!-- --> comments, and the scripts and styles inside it.
//   A script whose type is JSON (application/json, application/ld+json, importmap, speculationrules)
//   is left alone: JSON cannot hold a comment, and the check proves each one parses as JSON.
//   Every other script is read as JavaScript.
// - CSS: /* */ comments, outside strings.
// - JavaScript: // and /* */ comments, outside strings, template literals and regular expressions,
//   and the <!-- and --> line comments a classic script also accepts.
// What it keeps: Cloudflare's <!--email_off--> and <!--/email_off--> markers, which tell
// Cloudflare to leave the email addresses between them alone (sightlift-free's build.mjs explains why).
//
// It never guesses.
// Each script must parse before and after, or it stops, so a misread regular expression
// cannot ship a broken page.
// A CSS comment between two words, where taking it out would join them, stops it too.
// A line left empty by a comment goes, so a comment on its own line inside a <pre> takes its line with it;
// every other line keeps its place.

import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const KEEP = new Set(['<!--email_off-->', '<!--/email_off-->']);
const MARKUP = new Set(['.html', '.htm', '.svg', '.xml']);
const EXTENSIONS = new Set([...MARKUP, '.css', '.js', '.mjs']);
const JSON_TYPES = /^(application\/(ld\+)?json|importmap|speculationrules|[\w.+-]+\/[\w.+-]*\+json)$/i;
// Stands where a comment was until the end, so a line left with nothing else on it can go.
const GAP = '\u0000';

// ---- The lexers: each returns the comments it finds, as { start, end, lang }. ----

// Words after which a slash starts a regular expression, not a division.
const BEFORE_EXPRESSION = new Set(['return', 'typeof', 'instanceof', 'in', 'of', 'new', 'delete', 'void', 'throw', 'case', 'do', 'else', 'yield', 'await', 'extends']);

export function jsComments(src, base = 0) {
  const found = [];
  const n = src.length;
  let i = 0;
  let prev = null; // the last token that was not a comment: { type, value }
  let lineStart = true; // only blanks and comments since the last newline, for the --> comment
  const templates = []; // one brace count per ${ we are inside
  if (src.startsWith('#!')) while (i < n && src[i] !== '\n') i++;
  const regexAllowed = () => !prev
    || (prev.type === 'punc' && !/^[)\]}]$|^\+\+$|^--$/.test(prev.value))
    || (prev.type === 'word' && BEFORE_EXPRESSION.has(prev.value));
  const lineComment = () => { const s = i; while (i < n && src[i] !== '\n' && src[i] !== '\r') i++; found.push({ start: base + s, end: base + i, lang: 'js' }); };
  // Reads template text from i (just past ` or }) to the closing ` or the next ${.
  const templateText = () => {
    while (i < n) {
      const c = src[i];
      if (c === '\\') { i += 2; continue; }
      if (c === '`') { i++; return; }
      if (c === '$' && src[i + 1] === '{') { i += 2; templates.push(0); return; }
      i++;
    }
    throw new Error('a template literal never closes');
  };
  while (i < n) {
    const c = src[i];
    if (c === '\n' || c === '\r') { lineStart = true; i++; continue; }
    if (c === ' ' || c === '\t' || c === '\f' || c === '\v' || c === '\u00a0' || c === '\ufeff' || c === '\u2028' || c === '\u2029') { i++; continue; }
    if (c === '/' && src[i + 1] === '/') { lineComment(); continue; }
    if (c === '/' && src[i + 1] === '*') {
      const end = src.indexOf('*/', i + 2);
      if (end < 0) throw new Error('a /* comment never closes');
      found.push({ start: base + i, end: base + end + 2, lang: 'js' });
      if (/[\n\r]/.test(src.slice(i, end))) lineStart = true;
      i = end + 2;
      continue;
    }
    if (src.startsWith('<!--', i)) { lineComment(); continue; }
    if (lineStart && src.startsWith('-->', i)) { lineComment(); continue; }
    lineStart = false;
    if (c === '"' || c === "'") {
      i++;
      while (i < n && src[i] !== c) {
        if (src[i] === '\\') i++;
        else if (src[i] === '\n') throw new Error('a string runs past the end of its line');
        i++;
      }
      if (i >= n) throw new Error('a string never closes');
      i++;
      prev = { type: 'str' };
      continue;
    }
    if (c === '`') { i++; templateText(); prev = { type: 'str' }; continue; }
    if (c === '{') { if (templates.length) templates[templates.length - 1]++; i++; prev = { type: 'punc', value: c }; continue; }
    if (c === '}') {
      if (templates.length && templates[templates.length - 1] === 0) { templates.pop(); i++; templateText(); prev = { type: 'str' }; continue; }
      if (templates.length) templates[templates.length - 1]--;
      i++;
      prev = { type: 'punc', value: c };
      continue;
    }
    if (c === '/' && regexAllowed()) {
      let j = i + 1;
      let inClass = false;
      let ok = false;
      while (j < n && src[j] !== '\n' && src[j] !== '\r') {
        const d = src[j];
        if (d === '\\') { j += 2; continue; }
        if (d === '[') inClass = true;
        else if (d === ']') inClass = false;
        else if (d === '/' && !inClass) { ok = true; break; }
        j++;
      }
      if (!ok) throw new Error('a regular expression never closes');
      i = j + 1;
      while (i < n && /[\w$]/.test(src[i])) i++;
      prev = { type: 'regex' };
      continue;
    }
    const word = /^(?:#?[A-Za-z_$\u0080-\uffff][\w$\u0080-\uffff]*)/.exec(src.slice(i, i + 200));
    if (word && !/^\d/.test(c)) { i += word[0].length; prev = { type: 'word', value: word[0] }; continue; }
    const num = /^(?:0[xXbBoO][\da-fA-F_]+n?|(?:\d[\d_]*\.?[\d_]*|\.\d[\d_]*)(?:[eE][+-]?\d[\d_]*)?n?)/.exec(src.slice(i, i + 200));
    if (num && num[0] !== '.') { i += num[0].length; prev = { type: 'num' }; continue; }
    if ((c === '+' || c === '-') && src[i + 1] === c) { i += 2; prev = { type: 'punc', value: c + c }; continue; }
    i++;
    prev = { type: 'punc', value: c };
  }
  if (templates.length) throw new Error('a template literal never closes');
  return found;
}

export function cssComments(src, base = 0) {
  const found = [];
  const n = src.length;
  let i = 0;
  while (i < n) {
    const c = src[i];
    if (c === '/' && src[i + 1] === '*') {
      const end = src.indexOf('*/', i + 2);
      if (end < 0) throw new Error('a /* comment never closes');
      found.push({ start: base + i, end: base + end + 2, lang: 'css' });
      i = end + 2;
      continue;
    }
    if (c === '"' || c === "'") {
      i++;
      while (i < n && src[i] !== c && src[i] !== '\n') { if (src[i] === '\\') i++; i++; }
      i++;
      continue;
    }
    if (c === '\\') { i += 2; continue; }
    i++;
  }
  return found;
}

const attr = (tag, name) => {
  const m = new RegExp('\\s' + name + '\\s*=\\s*(?:"([^"]*)"|\'([^\']*)\'|([^\\s>]+))', 'i').exec(tag);
  return m ? (m[1] ?? m[2] ?? m[3]) : null;
};

// Markup: returns the comments, and each script and style it holds, as { start, end, type }.
export function markupComments(src, { xml = false } = {}) {
  const found = [];
  const blocks = [];
  const n = src.length;
  let i = 0;
  while (i < n) {
    const lt = src.indexOf('<', i);
    if (lt < 0) break;
    i = lt;
    if (src.startsWith('<!--', i)) {
      // <!--> and <!---> end at once, as a browser reads them.
      let end;
      if (src.startsWith('>', i + 4)) end = i + 5;
      else if (src.startsWith('->', i + 4)) end = i + 6;
      else {
        const a = src.indexOf('-->', i + 4);
        const b = xml ? -1 : src.indexOf('--!>', i + 4);
        if (a < 0 && b < 0) throw new Error('a <!-- comment never closes');
        end = a >= 0 && (b < 0 || a < b) ? a + 3 : b + 4;
      }
      found.push({ start: i, end, lang: 'html' });
      i = end;
      continue;
    }
    if (src.startsWith('<![CDATA[', i)) {
      const end = src.indexOf(']]>', i);
      if (end < 0) throw new Error('a CDATA section never closes');
      i = end + 3;
      continue;
    }
    if (src[i + 1] === '!' || src[i + 1] === '?') { const end = src.indexOf('>', i); i = end < 0 ? n : end + 1; continue; }
    const name = /^<\/?([A-Za-z][\w:-]*)/.exec(src.slice(i, i + 64));
    if (!name) { i++; continue; }
    // The tag runs to the first > outside a quoted attribute value.
    let j = i + name[0].length;
    let quote = null;
    while (j < n && (quote || src[j] !== '>')) {
      if (quote) { if (src[j] === quote) quote = null; }
      else if (src[j] === '"' || src[j] === "'") quote = src[j];
      j++;
    }
    const tag = src.slice(i, j + 1);
    i = j + 1;
    if (tag.startsWith('</') || tag.endsWith('/>')) continue;
    const tagName = name[1].toLowerCase();
    const raw = tagName === 'script' || tagName === 'style' || (!xml && (tagName === 'textarea' || tagName === 'title'));
    if (!raw) continue;
    const close = new RegExp('</' + tagName + '[\\s>/]', 'i');
    const m = close.exec(src.slice(i));
    if (!m) throw new Error(`a <${tagName}> never closes`);
    const start = i;
    const end = i + m.index;
    if (tagName === 'script') blocks.push({ start, end, type: (attr(tag, 'type') || '').trim(), tag });
    if (tagName === 'style') blocks.push({ start, end, type: 'css', tag });
    i = end;
  }
  return { found, blocks };
}

// ---- Reading a whole file ----

const isJson = (type) => JSON_TYPES.test(type);
const isModule = (type) => type.toLowerCase() === 'module';

// Whether the script parses: a classic script compiles in V8, a module goes to node --check.
function parses(code, module) {
  if (!module) {
    try { new vm.Script(code); return null; } catch (err) { return err.message; }
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'strip-comments-'));
  try {
    const file = path.join(dir, 'm.mjs');
    fs.writeFileSync(file, code);
    const r = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
    return r.status === 0 ? null : (r.stderr.trim().split('\n').find((l) => /Error/.test(l)) || 'does not parse');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// Every comment in a file, as { start, end, lang }, and the problems that stop the strip.
export function readFile(text, ext) {
  if (ext === '.css') return { comments: cssComments(text), scripts: [] };
  if (ext === '.js' || ext === '.mjs') return { comments: jsComments(text), scripts: [{ start: 0, end: text.length, type: ext === '.mjs' ? 'module' : '' }] };
  const { found, blocks } = markupComments(text, { xml: ext === '.svg' || ext === '.xml' });
  const comments = [...found];
  const scripts = [];
  for (const b of blocks) {
    const body = text.slice(b.start, b.end);
    if (b.type === 'css') { comments.push(...cssComments(body, b.start)); continue; }
    if (isJson(b.type)) {
      if (body.trim()) try { JSON.parse(body); } catch (err) { throw new Error(`a ${b.type} script does not parse as JSON (${err.message}), so it may hold a comment`); }
      continue;
    }
    comments.push(...jsComments(body, b.start));
    scripts.push(b);
  }
  comments.sort((a, b) => a.start - b.start);
  return { comments, scripts };
}

const lineOf = (text, at) => text.slice(0, at).split('\n').length;

// What stands in a comment's place.
function replacement(text, c) {
  const body = text.slice(c.start, c.end);
  if (c.lang === 'html') return KEEP.has(body) ? body : GAP;
  const left = text[c.start - 1] ?? '\n';
  const right = text[c.end] ?? '\n';
  const blank = (ch) => /\s/.test(ch);
  if (c.lang === 'css') {
    // CSS reads a comment as nothing, not as a space, so taking it out keeps the meaning unless it would join two words.
    if ((/[\w-]/.test(left) && /[\w-]/.test(right)) || (left === '/' && right === '*')) {
      throw new Error(`line ${lineOf(text, c.start)}: a CSS comment stands between ${JSON.stringify(left)} and ${JSON.stringify(right)}, and taking it out would join them; move it`);
    }
    return GAP;
  }
  // JS reads a /* */ comment as a space, or as a line break when it holds one, which can end a statement.
  if (/[\n\r\u2028\u2029]/.test(body)) {
    const before = text.slice(text.lastIndexOf('\n', c.start - 1) + 1, c.start);
    const nl = text.slice(c.end).search(/[\n\r]/);
    const after = text.slice(c.end, nl < 0 ? text.length : c.end + nl);
    if (before.trim() && after.trim()) return '\n';
    return GAP;
  }
  if (!blank(left) && !blank(right)) return ' ';
  return GAP;
}

// Takes the comments out of one file's text. Throws, naming the line, when that cannot be done safely.
export function strip(text, ext) {
  if (text.includes(GAP)) throw new Error('the file holds a NUL character');
  const { comments, scripts } = readFile(text, ext);
  const before = scripts.map((s) => ({ ...s, error: parses(text.slice(s.start, s.end), isModule(s.type)) }));
  for (const s of before) if (s.error) throw new Error(`line ${lineOf(text, s.start)}: a script does not parse before stripping (${s.error}), so its comments cannot be told apart`);
  let out = '';
  let at = 0;
  for (const c of comments) {
    out += text.slice(at, c.start) + replacement(text, c);
    at = c.end;
  }
  out += text.slice(at);
  // A line left with nothing but where comments were goes; a gap after code takes the blanks before it.
  // A gap between two blanks takes the blanks before it, so "a; /* why */ }" reads "a; }".
  out = out.replace(/^[ \t]*(?:\u0000[ \t]*)+(?:\r?\n|$)/gm, '').replace(/[ \t]*\u0000(?=[ \t]*(?:\r?\n|$))/g, '')
    .replace(/[ \t]+\u0000(?=[ \t])/g, '').replaceAll(GAP, '');
  // Each script still parses.
  const again = readFile(out, ext);
  for (const s of again.scripts) {
    const error = parses(out.slice(s.start, s.end), isModule(s.type));
    if (error) throw new Error(`line ${lineOf(out, s.start)}: a script no longer parses after stripping (${error})`);
  }
  if (again.scripts.length !== scripts.length) throw new Error('stripping changed how many scripts the file holds');
  return out;
}

// The comments left in one file's text, each as "line N: ...".
export function leftover(text, ext) {
  const { comments } = readFile(text, ext);
  return comments
    .filter((c) => !(c.lang === 'html' && KEEP.has(text.slice(c.start, c.end))))
    .map((c) => `line ${lineOf(text, c.start)}: ${c.lang} comment ${JSON.stringify(text.slice(c.start, Math.min(c.end, c.start + 60)))}`);
}

function* files(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) yield* files(p);
    else if (e.isFile() && EXTENSIONS.has(path.extname(e.name).toLowerCase())) yield p;
  }
}

function main() {
  const args = process.argv.slice(2);
  const check = args.includes('--check');
  const dir = args.find((a) => !a.startsWith('--'));
  if (!dir || !fs.statSync(dir, { throwIfNoEntry: false })?.isDirectory()) {
    console.error('usage: node strip_comments.mjs <directory> [--check]');
    process.exit(2);
  }
  let bad = 0;
  let changed = 0;
  let removed = 0;
  let count = 0;
  for (const file of files(dir)) {
    count++;
    const rel = path.relative(dir, file);
    const ext = path.extname(file).toLowerCase();
    const text = fs.readFileSync(file, 'utf8');
    try {
      if (check) {
        for (const l of leftover(text, ext)) { console.log(`::error file=${rel}::${rel} ${l}`); bad++; }
      } else {
        const out = strip(text, ext);
        if (out !== text) {
          removed += leftover(text, ext).length;
          changed++;
          fs.writeFileSync(file, out);
        }
      }
    } catch (err) {
      console.log(`::error file=${rel}::${rel} ${err.message}`);
      bad++;
    }
  }
  if (check) console.log(bad ? `${bad} comment(s) or unreadable file(s) in ${count} files` : `no comments in ${count} files`);
  else console.log(`stripped ${removed} comment(s) from ${changed} of ${count} files` + (bad ? `; ${bad} file(s) could not be stripped` : ''));
  process.exit(bad ? 3 : 0);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) main();
