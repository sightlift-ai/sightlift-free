#!/usr/bin/env node
// SightLift Free for Claude: the command Claude runs, in chat's code sandbox, in Cowork, or in Claude Code.
// Each free tool is a command of its own; the first, work-with-ai, reads one person's
// Claude history where it already is and shows the read as one page.
// It reads only the files it is given, writes only into its output folder, and sends nothing anywhere.
//
//   sightlift-free work-with-ai <step>, where the steps are:
//   work-with-ai instructions        what Claude follows, step by step
//   work-with-ai skill               the skill that runs the read again on request, for Claude to propose
//   work-with-ai find                where this computer keeps Claude Code's and Cowork's history
//   work-with-ai count [--dir DIR] [--chats FILE] [--saved FILE] [--page-code N] [--now TIME] PATH...
//                                    reads the history, writes read.json, ask-claude.txt, and saved-read.json
//   work-with-ai page                fills the page with the read and Claude's answer
//   work-with-ai start               writes the page with no read, where the person drops their Claude folder for the page to read
//
// Output folder: --dir (default ./work-with-ai). --chats names a list of past chats Claude pulled with its own tool:
// a JSON array, or one object per line, each with a title, a url (claude.ai/chat/<id>), and an updated_at time.
// --saved names the saved-read.json an earlier read left beside its page: a read with no chats of its own, as in Claude Code,
// keeps the chats it saved. --page-code gives the Claude Code conversations the page being updated holds, when its saved read says so.
// saved-read.json holds each chat's title, day, and count of turns, under a key made from its address: no message text and no address.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const VERSION = JSON.parse(fs.readFileSync(path.join(here, 'package.json'), 'utf8')).version;
// The connectors a read can suggest, then the count that reads the list.
const require = createRequire(import.meta.url);
require('./connectors.js');
require('./count.js');
const C = globalThis.SLCount;
const SKIP = new Set(C.SKIP_DIRS);
function fail(message) {
  process.stderr.write(message + '\n');
  process.exit(1);
}

function parse(argv) {
  const flags = {}, rest = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      if (eq > 0) flags[a.slice(2, eq)] = a.slice(eq + 1);
      else flags[a.slice(2)] = argv[++i];
    } else rest.push(a);
  }
  return { flags, rest };
}

function home(...parts) { return path.join(os.homedir(), ...parts); }

function coworkRoot() {
  if (process.platform === 'darwin') return home('Library', 'Application Support', 'Claude', 'local-agent-mode-sessions');
  if (process.platform === 'win32') return path.join(process.env.APPDATA || home('AppData', 'Roaming'), 'Claude', 'local-agent-mode-sessions');
  return home('.config', 'Claude', 'local-agent-mode-sessions');
}

// Lists a root's files the read wants, named by their path below the root's parent,
// so a session file reads as /projects/<project>/<session>.jsonl wherever the root sits.
// It follows no link below the root, so nothing outside the root is read.
// The root itself may be a link, as ~/.claude often is with a dotfile manager.
function listFiles(root) {
  const out = [];
  let st;
  try { st = fs.statSync(root); } catch { return out; }
  if (st.isFile()) {
    const name = '/' + path.basename(root);
    if (C.wanted(name)) out.push({ path: name, abs: root, size: st.size });
    return out;
  }
  if (!st.isDirectory()) return out;
  (function walk(dir, rel) {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const abs = path.join(dir, e.name), r = rel + '/' + e.name;
      if (e.isDirectory()) { if (!SKIP.has(e.name)) walk(abs, r); }
      else if (e.isFile() && C.wanted(r)) out.push({ path: r, abs, size: fs.statSync(abs).size });
    }
  })(root, '/' + path.basename(root));
  return out;
}

// Claude Code keeps its folder at ~/.claude unless CLAUDE_CONFIG_DIR moves it.
// People who keep work apart, or who switch accounts, often have more than one, such as ~/.claude-work.
// Each folder is listed once, however many names point at it, with the one in use now first.
// "use" says which is which: Claude reads the one in use and asks before reading the others,
// since another folder can hold work for another company.
function claudeCodeFolders() {
  const seen = new Set(), out = [];
  const add = (p, use) => {
    let real;
    try { real = fs.realpathSync(p); } catch { real = path.resolve(p); }
    if (seen.has(real)) return;
    seen.add(real);
    out.push({ history: 'Claude Code', path: p, use });
  };
  const set = process.env.CLAUDE_CONFIG_DIR;
  if (set) add(set.replace(/^~(?=$|[\\/])/, os.homedir()), 'in use now');
  add(home('.claude'), set ? 'other' : 'in use now');
  let entries = [];
  try { entries = fs.readdirSync(os.homedir(), { withFileTypes: true }); } catch {}
  for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (/^\.claude[-.]./.test(e.name) && fs.existsSync(home(e.name, 'projects'))) add(home(e.name), 'other');
  }
  return out;
}

function find() {
  const places = [
    // All of each Claude Code folder: its conversations, its scheduled tasks, and its skills. Settings and keys are never opened.
    ...claudeCodeFolders(),
    { history: 'Cowork', path: coworkRoot() },
  ];
  for (const p of places) {
    const files = listFiles(p.path);
    p.found = files.length > 0;
    p.files = files.length;
    p.megabytes = Math.round(files.reduce((n, f) => n + f.size, 0) / 1e6);
  }
  process.stdout.write(JSON.stringify(places, null, 2) + '\n');
  // Said here too, where Claude is looking when it learns there is nothing to read: a chat has no history on its own computer (beta feedback, 2026-12-22).
  if (!places.some((p) => p.found)) {
    process.stderr.write('Neither history is on the computer this command runs on. If you have no past chats to read either, do not stop at a link: ' +
      'open the page that reads the history in the person\'s browser, as "When a history is out of reach" in the instructions says.\n');
  }
}

async function count(flags, paths) {
  if (!paths.length && !flags.chats && !flags.saved) {
    fail('Name at least one folder to read, such as ~/.claude or the folder CLAUDE_CONFIG_DIR names, ' +
      'or give --chats with the list of conversations your tool for past chats returned.');
  }
  let listed = [];
  if (flags.chats) {
    if (!fs.existsSync(flags.chats)) fail(`Nothing is at ${flags.chats}.`);
    const text = fs.readFileSync(flags.chats, 'utf8').trim();
    try {
      listed = text.startsWith('[') ? JSON.parse(text) : text.split('\n').filter(Boolean).map((l) => JSON.parse(l));
    } catch (err) {
      fail(`${flags.chats} is not a JSON list or one JSON object per line: ${err.message}`);
    }
  }
  let saved = null;
  if (flags.saved) {
    if (!fs.existsSync(flags.saved)) fail(`Nothing is at ${flags.saved}.`);
    try { saved = JSON.parse(fs.readFileSync(flags.saved, 'utf8')); } catch (err) { fail(`${flags.saved} is not JSON: ${err.message}`); }
    if (!saved || !Array.isArray(saved.chats)) fail(`${flags.saved} is not a saved read: it has no "chats" list.`);
  }
  // A read with chats of its own lists them all afresh; one without, as in Claude Code, keeps the chats an earlier read saved.
  const carried = saved && !flags.chats ? saved.chats.map((r) => ({ ...r, saved: true })) : [];
  if (carried.length) listed = carried;
  const heldCode = Number(flags['page-code']) > 0 ? Math.round(Number(flags['page-code'])) : (saved && saved.code && saved.code.conversations) || 0;
  const dir = path.resolve(flags.dir || 'work-with-ai');
  const list = [];
  for (const p of paths) {
    if (!fs.existsSync(p)) fail(`Nothing is at ${p}.`);
    list.push(...listFiles(path.resolve(p)));
  }
  const jobs = C.pickFiles(list.map((f) => ({ ...f, file: null })));
  if (!jobs.length && paths.length) {
    fail('Those paths hold no Claude Code or Cowork session files. ' +
      "Name Claude Code's folder, ~/.claude or the folder CLAUDE_CONFIG_DIR names, or Cowork's local-agent-mode-sessions folder.");
  }
  const abs = new Map(list.map((f) => [f.path, f.abs]));
  const store = C.newStore(), dec = new TextDecoder(), started = Date.now();
  let failed = 0;
  for (const j of jobs) {
    try {
      const buf = fs.readFileSync(abs.get(j.path));
      const data = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
      await C.readJob(store, { ...j, bytes: data }, dec);
    } catch {
      failed += 1;
    }
  }
  C.addListed(store, listed);
  if (listed.length && !store.listed && !jobs.length && !carried.length) {
    fail(`None of the ${listed.length} rows in ${flags.chats} has a chat address (claude.ai/chat/<id>) and an updated_at time.`);
  }
  // --now pins the day the read runs to, so a test's answer does not depend on the day it runs.
  const now = flags.now ? Date.parse(flags.now) : Date.now();
  if (!(now > 0)) fail(`--now ${flags.now} is not a date.`);
  const read = C.finish(store, now);
  if (!read.conversations) fail('Those files hold no conversations the person typed in.');
  fs.mkdirSync(dir, { recursive: true });
  // The conversations' text goes to Claude alone: read.json fills the page, which a person may pass on.
  // So do the retyped requests' full wordings, which the page shows by their start, cut as a title is, and the examples of tasks asked for again.
  const { transcripts, links, retypedExamples, tasks, ...kept } = read;
  kept.phrases = read.phrases.map(({ excerpts, ...phrase }) => phrase);
  // The page gets each task as counts alone: in how many conversations, and which of the listed ones.
  kept.tasks = tasks.map(({ conversations, titles }) => ({ conversations, titles }));
  const ask = C.promptFor(read) + '\n';
  fs.writeFileSync(path.join(dir, 'read.json'), JSON.stringify({ read: kept, failed }, null, 1));
  // What the next read keeps: the chats, by key, and how many Claude Code conversations the page holds.
  const keyOf = (link) => crypto.createHash('sha256').update(link).digest('hex').slice(0, 16);
  const code = read.sources.code ? { conversations: read.sources.code, at: new Date(now).toISOString() }
    : heldCode ? { conversations: heldCode, at: (saved && saved.code && saved.code.at) || null } : null;
  fs.writeFileSync(path.join(dir, 'saved-read.json'), JSON.stringify({ v: 1, at: new Date(now).toISOString(), code,
    chats: C.savedChats(store).map(({ link, ...r }) => (link ? { ...r, key: keyOf(link) } : r)) }));
  // A read in chat cannot read Claude Code, so it leaves a page that holds Claude Code as it is, and saves its chats for the next read there.
  const keepPage = !read.sources.code && heldCode > 0;
  fs.writeFileSync(path.join(dir, 'ask-claude.txt'), ask);
  const whole = transcripts.filter(Boolean).length;
  // A chat to read whole is not in ask-claude.txt in full: Claude reads it with its own tool, so the count says how many there are.
  const toRead = read.titles.filter((t) => t.focus && t.listed && !t.whole).length;
  const by = Object.entries(read.sources).map(([k, n]) => `${n} in ${C.NAMES[k]}`).join(', ');
  process.stdout.write([
    `Read ${read.conversations} conversations (${by}) from ${read.span.from} to ${read.span.to}, ` +
      `in ${((Date.now() - started) / 1000).toFixed(1)} s` + (failed ? `; ${failed} files could not be read` : '') + '.',
    `Wrote ${path.join(dir, 'read.json')}, ${path.join(dir, 'ask-claude.txt')}, and ${path.join(dir, 'saved-read.json')} ` +
      `(${Math.round(ask.length / 1000)} KB: ${whole} conversations in full, ${read.titles.length - whole} more as a line each` +
      (toRead ? `, ${toRead} of them chats for you to read whole` : '') + ').',
    'Read all of ask-claude.txt, in parts if your file tool shows only some of it.',
    ...(carried.length ? [`${read.sources.chat || 0} chats came from the page's saved read, by title and count: none of them is read whole here.`] : []),
    ...(keepPage ? [`The page you update holds ${heldCode} Claude Code conversations, which only Claude Code reads: ` +
      'publish only saved-read.json to it, leave its page as it is, and tell the person in one line that running this same prompt in Claude Code adds these chats to it.'] : []),
    ...(!carried.length && (read.listed || read.listedOut && (read.listedOut.empty || read.listedOut.runs)) ? [`${read.listed} conversations came from your tool for past chats` +
      (read.listedOut && (read.listedOut.empty || read.listedOut.runs) ? ', leaving out ' + [read.listedOut.empty ? read.listedOut.empty + ' empty' : '',
        read.listedOut.runs ? read.listedOut.runs + ' that ran this read' : ''].filter(Boolean).join(' and ') : '') + ': ' +
      (toRead ? `read whole with that tool only the ${toRead === 1 ? 'one' : toRead} marked to read whole, as ask-claude.txt says.`
        : 'none is marked to read whole, so read none of them with that tool.')] : []),
    `Next: answer the request in ask-claude.txt yourself, save your JSON answer as ${path.join(dir, 'claude.json')}, ` +
      'then run this command\'s "page" step with the same --dir.',
  ].join('\n') + '\n');
}

// Claude's answer is checked for its shape, so a slip shows as a message rather than a broken page.
function checkClaude(c) {
  if (!c || typeof c !== 'object' || !Array.isArray(c.topics)) return 'it has no "topics" list';
  for (const k of ['tags', 'wins', 'skills', 'covered', 'agents', 'connect', 'moments', 'questions']) {
    if (c[k] != null && !Array.isArray(c[k])) return `"${k}" is not a list`;
  }
  return '';
}

function page(flags) {
  const dir = path.resolve(flags.dir || 'work-with-ai');
  const readFile = path.join(dir, 'read.json');
  if (!fs.existsSync(readFile)) fail(`No read is at ${readFile}. Run the "count" step first, or the "start" step when you reached no history.`);
  const filled = JSON.parse(fs.readFileSync(readFile, 'utf8'));
  const claudeFile = path.join(dir, 'claude.json');
  if (fs.existsSync(claudeFile)) {
    let c;
    try { c = JSON.parse(fs.readFileSync(claudeFile, 'utf8')); } catch (err) { fail(`claude.json is not JSON: ${err.message}`); }
    const problem = checkClaude(c);
    if (problem) fail(`claude.json does not have the shape ask-claude.txt asks for: ${problem}.`);
    // Tags come as short lines, which the page reads as the objects they stand for.
    if (Array.isArray(c.tags)) c.tags = C.expandTags(c.tags);
    filled.claude = c;
  }
  // Every connector the person has is told to Claude, so it suggests none of them, and stays off the page, which a person may pass on.
  // Claude's own suggestions are checked against it here, while it is still at hand.
  if (filled.read && filled.read.connect) {
    const have = filled.read.connect.have || [];
    if (filled.claude && Array.isArray(filled.claude.connect)) {
      filled.claude.connect = filled.claude.connect.filter((x) => x && !have.some((h) => C.sameTool(h, x.tool)));
    }
    delete filled.read.connect.have;
  }
  const template = fs.readFileSync(path.join(here, 'dist', 'page.html'), 'utf8');
  // The read goes inside a script tag, so nothing in a title can close the tag.
  const json = JSON.stringify(filled).replace(/[<\u2028\u2029]/g, (ch) => '\\u' + ch.charCodeAt(0).toString(16).padStart(4, '0'));
  const out = path.resolve(flags.out || path.join(dir, 'work-with-ai.html'));
  fs.writeFileSync(out, template.replace('@READ@', () => json));
  process.stdout.write(`Wrote ${out}. Show it to the person.\n`);
}

// The page with no read opens on its start: the film when the build has one, the three choices, and the place to drop a Claude folder.
// The page reads a dropped folder itself, in the person's browser, so this is the read when Claude reaches no history.
function start(flags) {
  const dir = path.resolve(flags.dir || 'work-with-ai');
  fs.mkdirSync(dir, { recursive: true });
  const out = path.resolve(flags.out || path.join(dir, 'work-with-ai.html'));
  fs.copyFileSync(path.join(here, 'dist', 'index.html'), out);
  process.stdout.write(`Wrote ${out}, the page with no read. Show it to the person beside this conversation: they drop their Claude folder on it, and the page reads it there.\n`);
}

const TOOLS = ['work-with-ai'];
const [tool, command, ...args] = process.argv.slice(2);
const { flags, rest } = parse(args);
const major = Number(process.versions.node.split('.')[0]);
if (major < 18) fail(`This needs Node 18 or later; this computer has Node ${process.versions.node}.`);
// Both name the exact version running, so a saved skill fetches the code the person first ran.
// The instructions get it here. The skill is committed with it, since skills.sh copies the file from GitHub as it is, and a test holds it to package.json's.
// It is alone in its folder, since skills.sh copies the whole folder.
if (!TOOLS.includes(tool)) fail(`Usage: sightlift-free <tool> <step>. The tools: ${TOOLS.join(', ')}.`);
else if (command === 'instructions' || command === 'skill') {
  const file = command === 'skill' ? 'skills/work-with-ai/SKILL.md' : 'INSTRUCTIONS.md';
  process.stdout.write(fs.readFileSync(path.join(here, file), 'utf8').replaceAll('@VERSION@', VERSION));
}
else if (command === 'find') find();
else if (command === 'count') await count(flags, rest);
else if (command === 'page') page(flags);
else if (command === 'start') start(flags);
else fail('Usage: sightlift-free work-with-ai instructions | skill | find | count [--dir DIR] [--chats FILE] PATH... | page [--dir DIR] [--out FILE] | start [--dir DIR] [--out FILE]');
