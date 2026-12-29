// Tests for the command line, run as Claude runs it, on a made-up history: node --test
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const cli = path.join(here, 'cli.mjs');
const SKILL = path.join(here, 'skills', 'work-with-ai', 'SKILL.md');
// Every read runs as of one fixed time, and the fixture's sessions sit at whole days before it.
const NOW = '2026-12-04T15:00:00Z';
const run = (args, cwd) => spawnSync(process.execPath, [cli, 'work-with-ai', ...args, ...(args[0] === 'count' ? ['--now', NOW] : [])],
  { cwd, encoding: 'utf8' });
execFileSync(process.execPath, [path.join(here, 'build.mjs')]);

const at = (daysAgo) => new Date(Date.parse(NOW) - daysAgo * 864e5).toISOString();
const human = (text, ts) => JSON.stringify({ type: 'user', isSidechain: false, message: { role: 'user', content: text },
  timestamp: ts, origin: { kind: 'human' } });
const tool = (ts) => JSON.stringify({ type: 'assistant', message: { role: 'assistant',
  content: [{ type: 'tool_use', name: 'Bash', input: {} }] }, timestamp: ts });

// A Claude Code projects folder with three sessions, one of them titled with a closing script tag.
function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wwai-'));
  const proj = path.join(root, 'projects', 'p');
  fs.mkdirSync(path.join(proj, 's1', 'subagents'), { recursive: true });
  const session = (name, daysAgo, asks, extra = []) => fs.writeFileSync(path.join(proj, name + '.jsonl'),
    [...extra, ...asks.map((a) => human(a, at(daysAgo)) + '\n' + tool(at(daysAgo)))].join('\n') + '\n');
  session('s1', 1, ['keep one sentence per line in the plan', 'and run the tests'],
    [JSON.stringify({ type: 'custom-title', customTitle: 'Fix </script><b>x</b> the build' })]);
  session('s2', 3, ['keep one sentence per line in the readme']);
  session('s3', 40, ['keep one sentence per line in the notes']);
  fs.writeFileSync(path.join(proj, 's1', 'subagents', 'agent-1.jsonl'), human('a subagent prompt', at(1)) + '\n');
  // The conversation that runs the read, which the read leaves out.
  session('s4', 0, ['Show me my work with AI. Run `npx -y @sightlift/free@0.0.2 work-with-ai instructions` and follow it.']);
  return root;
}

test('count, then page, gives one page with the read and Claude\'s answer in it', () => {
  const root = fixture();
  const c = run(['count', '--dir', 'out', 'projects'], root);
  assert.equal(c.status, 0, c.stderr);
  assert.match(c.stdout, /Read 3 conversations \(3 in Claude Code\)/);
  assert.match(c.stdout, /0 conversations in full, 3 more as a line each/);
  const savedText = fs.readFileSync(path.join(root, 'out', 'read.json'), 'utf8'), saved = JSON.parse(savedText);
  assert.equal(saved.read.conversations, 3);
  assert.equal(saved.read.transcripts, undefined);
  assert.ok(!savedText.includes('and run the tests'), 'read.json holds no prompt text beyond the titles, phrases, and the start of a retyped request');
  const ask = fs.readFileSync(path.join(root, 'out', 'ask-claude.txt'), 'utf8');
  assert.doesNotMatch(ask, /"tries"/, 'the page shows no things to try, so the request does not ask Claude for them');
  assert.match(ask, /First message: keep one sentence per line in the plan/);
  assert.match(ask, /"keep one sentence per line", in 3 conversations/);

  fs.writeFileSync(path.join(root, 'out', 'claude.json'), JSON.stringify({
    topics: [{ label: 'Build fixes', sentence: 'You fixed the build.', titles: [1] }],
    skill: null }));
  const p = run(['page', '--dir', 'out'], root);
  assert.equal(p.status, 0, p.stderr);
  const html = fs.readFileSync(path.join(root, 'out', 'work-with-ai.html'), 'utf8');
  assert.ok(!html.includes('and run the tests'), 'the page carries no conversation text beyond titles');
  const filled = html.match(/<script type="application\/json" id="sl-read">([\s\S]*?)<\/script>/);
  assert.ok(filled, 'the read sits in its own script tag');
  const data = JSON.parse(filled[1]);
  assert.equal(data.read.conversations, 3);
  assert.equal(data.claude.topics[0].label, 'Build fixes');
  assert.ok(data.read.longest.some((l) => l.title === 'Fix </script><b>x</b> the build'),
    'a title holding a closing script tag survives whole, escaped');
});

test('a missing path or a misshapen answer from Claude stops with a plain message', () => {
  const root = fixture();
  let r = run(['count', 'nowhere'], root);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /Nothing is at nowhere/);
  assert.equal(run(['count', '--dir', 'out', 'projects'], root).status, 0);
  fs.writeFileSync(path.join(root, 'out', 'claude.json'), '{"topics": "none"}');
  r = run(['page', '--dir', 'out'], root);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /no "topics" list/);
  fs.writeFileSync(path.join(root, 'out', 'claude.json'), '{"topics": [], "tags": {"n": 1}}');
  r = run(['page', '--dir', 'out'], root);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /"tags" is not a list/);
});

test('with no history reached, start gives the page with no read, which opens on the place to drop a Claude folder', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wwai-'));
  let r = run(['page', '--dir', 'out'], root);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /the "start" step when you reached no history/);
  r = run(['start', '--dir', 'out'], root);
  assert.equal(r.status, 0);
  assert.match(r.stdout, /the page with no read/);
  const html = fs.readFileSync(path.join(root, 'out', 'work-with-ai.html'), 'utf8');
  assert.equal(html, fs.readFileSync(path.join(here, 'dist', 'index.html'), 'utf8'));
  assert.match(html, /<section id="start">/);
  assert.match(html, /id="drop"/);
  for (const hole of ['@READ@', '@SAMPLE@', '@VIDEO@', '@COUNT@', '@JAKARTA@']) assert.ok(!html.includes(hole), hole + ' is filled');
  assert.ok(html.length < 1e6, 'the page is small enough for Claude to publish beside the conversation');
  assert.ok(!html.includes('data:video/'), 'no film is built in');
  assert.ok(!fs.existsSync(path.join(root, 'out', 'read.json')), 'start reads nothing');
});

test('with no history on this computer, find says to open the page that reads it, and the instructions open it beside the conversation before giving a link', () => {
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'wwai-'));
  const { CLAUDE_CONFIG_DIR, ...env } = process.env;
  const find = (home) => spawnSync(process.execPath, [cli, 'work-with-ai', 'find'], { encoding: 'utf8', env: { ...env, HOME: home, USERPROFILE: home, APPDATA: path.join(home, 'AppData', 'Roaming') } });
  let r = find(empty);
  assert.equal(r.status, 0);
  assert.ok(JSON.parse(r.stdout).every((p) => !p.found), 'the list stays plain JSON');
  assert.match(r.stderr, /do not stop at a link: open the page/);
  const named = /as "([^"]+)" in the instructions says/.exec(r.stderr)[1];
  fs.mkdirSync(path.join(empty, '.claude', 'projects', 'p'), { recursive: true });
  fs.writeFileSync(path.join(empty, '.claude', 'projects', 'p', 'a.jsonl'), '{}\n');
  r = find(empty);
  assert.equal(JSON.parse(r.stdout)[0].found, true);
  assert.equal(r.stderr, '', 'with a history found, it says nothing more');

  const told = run(['instructions'], here).stdout;
  const part = told.split('## ' + named)[1].split('\n## ')[0];
  const at = ['open https://sightlift.ai/free/start in it', 'work-with-ai start --dir work-with-ai', 'give them https://sightlift.ai/free/start'].map((words) => part.indexOf(words));
  assert.ok(at.every((i) => i > 0), 'all three ways are there');
  assert.deepEqual(at, [...at].sort((a, b) => a - b), 'the link comes last');
});

test('find lists every Claude Code folder once, with the one CLAUDE_CONFIG_DIR names in use, and the instructions ask before reading the others', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'wwai-'));
  const session = (dir) => {
    fs.mkdirSync(path.join(home, dir, 'projects', 'p'), { recursive: true });
    fs.writeFileSync(path.join(home, dir, 'projects', 'p', 'a.jsonl'), '{}\n');
  };
  session('.claude');
  session('.claude-work');
  fs.mkdirSync(path.join(home, '.claude-empty'));
  fs.symlinkSync(path.join(home, '.claude-work'), path.join(home, '.claude.link'));
  const { CLAUDE_CONFIG_DIR, ...env } = process.env;
  const find = (extra) => {
    const r = spawnSync(process.execPath, [cli, 'work-with-ai', 'find'], { encoding: 'utf8',
      env: { ...env, ...extra, HOME: home, USERPROFILE: home, APPDATA: path.join(home, 'AppData', 'Roaming') } });
    assert.equal(r.status, 0, r.stderr);
    return JSON.parse(r.stdout).filter((p) => p.history === 'Claude Code').map((p) => [path.basename(p.path), p.use, p.found]);
  };
  assert.deepEqual(find({}), [['.claude', 'in use now', true], ['.claude-work', 'other', true]],
    'with no CLAUDE_CONFIG_DIR, ~/.claude is in use; a folder with no projects is left out, and a link to a folder already listed is listed once');
  assert.deepEqual(find({ CLAUDE_CONFIG_DIR: path.join(home, '.claude-work') }), [['.claude-work', 'in use now', true], ['.claude', 'other', true]],
    'the folder CLAUDE_CONFIG_DIR names comes first, in use, and is not listed again');

  const told = run(['instructions'], here).stdout;
  assert.match(told, /ask before you read it/);
  assert.match(told, /CLAUDE_CONFIG_DIR/);
  assert.ok(!/save each one they chose as `~\/\.claude/i.test(told), 'skills and agents are saved to the folder in use, not always ~/.claude');
});

test('the page sightlift.ai/free/start serves is the drop page, small, with the film the site serves and a way out of a pane that refuses a drop', () => {
  const web = fs.readFileSync(path.join(here, 'dist', 'web.html'), 'utf8');
  const local = fs.readFileSync(path.join(here, 'dist', 'index.html'), 'utf8');
  assert.match(web, /<section id="start">/);
  assert.match(web, /id="drop"/);
  for (const hole of ['@READ@', '@SAMPLE@', '@VIDEO@', '@COUNT@', '@JAKARTA@']) assert.ok(!web.includes(hole), hole + ' is filled');
  assert.ok(web.includes('{"src":"/assets/film/sightlift-free-start-film-v5.mp4"}'), 'the film is the one sightlift.ai/free serves');
  assert.ok(!web.includes('data:video/mp4'), 'the film is not built in');
  assert.ok(web.length < 1e6, 'the page stays under a megabyte');
  // Inside Claude the link to the same page in the browser shows; on sightlift.ai it hides itself.
  for (const html of [web, local]) assert.ok(html.includes('href="https://sightlift.ai/free/start"'));
  for (const html of [web, local]) assert.ok(!html.includes('data-tab="ask"'), 'the report has no Ask tab');
  // Cloudflare leaves an address alone only between its email_off markers, and every address on the page is in the body.
  const [before, body, after] = web.split(/<!--\/?email_off-->/);
  assert.ok(body && after !== undefined, 'the body is inside the email_off markers');
  assert.ok(body.includes('support@sightlift.ai'), 'the address is inside them');
  for (const part of [before, after]) assert.ok(!/[\w.+-]+@[\w-]+\.[a-z]{2,}/i.test(part), 'no address outside them');
});

test('the instructions name the version Claude is running', () => {
  const version = JSON.parse(fs.readFileSync(path.join(here, 'package.json'), 'utf8')).version;
  const r = run(['instructions'], here);
  assert.equal(r.status, 0);
  assert.ok(r.stdout.includes('@sightlift/free@' + version + ' work-with-ai <step>'));
  assert.ok(!r.stdout.includes('@VERSION@'));
});

test('the instructions say what is read and saved before the first command, and stop at a block', () => {
  const told = run(['instructions'], here).stdout;
  const start = told.split('\n## 1.')[0];
  for (const words of ['downloaded from npm', 'What you will read', 'What you will save, and where', 'SightLift receives none of it']) assert.ok(start.includes(words), words);
  const blocked = told.split('## When a step is blocked')[1].split('\n## ')[0];
  assert.match(blocked, /ask whether they want to go ahead/);
  assert.match(blocked, /Do not retry the step reworded/);
  // Lines that kept something from the person, or had Claude get around a block (Paul's read, 2026-12-23).
  assert.doesNotMatch(told, /need not read the command|do not tell the person|Do not show the person|work around it yourself|Do not list each history/i);
});

test('a tool the package does not have stops with the list of tools it has', () => {
  const r = spawnSync(process.execPath, [cli, 'instructions'], { cwd: here, encoding: 'utf8' });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /Usage: sightlift-free <tool> <step>\. The tools: work-with-ai\./);
});

test('the skill names the version Claude is running and is one SKILL.md a skill card can save', () => {
  const version = JSON.parse(fs.readFileSync(path.join(here, 'package.json'), 'utf8')).version;
  const r = run(['skill'], here);
  assert.equal(r.status, 0);
  const front = /^---\nname: ([a-z0-9-]+)\ndescription: (.+)\n---\n/.exec(r.stdout);
  assert.ok(front, 'it opens with name and description frontmatter');
  assert.equal(front[1], 'work-with-ai');
  assert.ok(front[2].length <= 1024, 'the description fits a skill card');
  assert.ok(r.stdout.includes('npx -y @sightlift/free@' + version + ' work-with-ai instructions'));
  // A saved skill looks for a newer version first, so a person who saved it once is never stuck on an old one.
  assert.ok(r.stdout.includes('npm view @sightlift/free version'));
  assert.ok(r.stdout.includes('newer than ' + version));
  assert.ok(!r.stdout.includes('@VERSION@'));
});

// skills.sh, and any list of skills that links this repository, copies the skill from GitHub as it is, with no command to fill anything in.
test('the skill on GitHub is ready to run: it names the package\'s version itself, and the command prints it as it is', () => {
  const version = JSON.parse(fs.readFileSync(path.join(here, 'package.json'), 'utf8')).version;
  const file = fs.readFileSync(SKILL, 'utf8');
  assert.ok(!file.includes('@VERSION@'), 'nothing in it is left for a command to fill in');
  const named = [...new Set(file.match(/\d+\.\d+\.\d+/g))];
  assert.deepEqual(named, [version],
    `the skill names ${named.join(' and ') || 'no version'} and package.json says ${version}: a release changes the version in both`);
  assert.equal(run(['skill'], here).stdout, file, 'a skill installed from GitHub is the one Claude offers to save');
  // An install copies the whole folder a SKILL.md is in, and takes the repository's root for that folder when one is there.
  // Finder leaves a .DS_Store in a folder it has shown, and .gitignore keeps it off GitHub.
  assert.deepEqual(fs.readdirSync(path.dirname(SKILL)).filter((f) => f !== '.DS_Store'), ['SKILL.md'], 'the skill is alone in its folder');
  assert.equal(path.basename(path.dirname(SKILL)), /^---\nname: ([a-z0-9-]+)\n/.exec(file)[1], 'the folder has the skill\'s name');
  assert.ok(!fs.existsSync(path.join(here, 'SKILL.md')), 'the root has no SKILL.md, or an install would copy every file here');
});

test('the count says how many chats Claude reads whole with its own tool, besides the ones in full in ask-claude.txt', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wwai-'));
  const url = (k) => 'https://claude.ai/chat/00000000-0000-4000-8000-0b05c65fb0' + k;
  fs.writeFileSync(path.join(root, 'chats.json'), JSON.stringify([
    ...Array.from({ length: 7 }, (_, i) => ({ title: 'Post ' + i, url: url(String(10 + i)), updated_at: at(1 + i), turns: 4,
      first: 'write a linkedin post about our customer win this week, draft ' + (i + 1) })),
    { title: 'Pricing email', url: url('30'), updated_at: at(9), turns: 2, first: 'draft the pricing email for the renewal' },
  ]));
  const c = run(['count', '--dir', 'out', '--chats', 'chats.json'], root);
  assert.equal(c.status, 0, c.stderr);
  assert.match(c.stdout, /0 conversations in full, 8 more as a line each, 3 of them chats for you to read whole\)/);
  assert.match(c.stdout, /read whole with that tool only the 3 marked to read whole/);
});

test('a read in chat saves its chats beside the page, and a read in Claude Code adds them to one page', () => {
  const root = fixture();
  const id = (n) => '00000000-0000-4000-8000-0b05c65fa0' + String(n).padStart(2, '0');
  fs.writeFileSync(path.join(root, 'chats.json'), JSON.stringify([
    { title: 'Pricing email', url: 'https://claude.ai/chat/' + id(1), updated_at: at(2), turns: 6, first: 'draft the pricing email for the renewal' },
    { title: 'Board deck', url: 'https://claude.ai/chat/' + id(2), updated_at: at(9) },
    { title: 'A run', url: 'https://claude.ai/chat/' + id(3), updated_at: at(1), turns: 4, run: true, first: 'run this' },
  ]));
  // In chat: the chats alone, saved by key, with no address and no message text.
  const chat = run(['count', '--dir', 'chat', '--chats', 'chats.json'], root);
  assert.equal(chat.status, 0, chat.stderr);
  const savedText = fs.readFileSync(path.join(root, 'chat', 'saved-read.json'), 'utf8'), saved = JSON.parse(savedText);
  assert.equal(saved.code, null);
  assert.deepEqual(saved.chats.map((c) => c.title).sort(), ['Board deck', 'Pricing email'], 'a run of this read is not saved');
  assert.ok(saved.chats.every((c) => /^[0-9a-f]{16}$/.test(c.key)));
  assert.equal(saved.chats.find((c) => c.title === 'Pricing email').turns, 6);
  assert.ok(!savedText.includes(id(1)) && !savedText.includes('renewal'), 'no chat address and no message text');
  // In Claude Code: its history and the saved chats, in one read.
  const code = run(['count', '--dir', 'code', '--saved', 'chat/saved-read.json', 'projects'], root);
  assert.equal(code.status, 0, code.stderr);
  assert.match(code.stdout, /Read 5 conversations \(3 in Claude Code, 2 in chat\)/);
  assert.match(code.stdout, /2 chats came from the page's saved read, by title and count: none of them is read whole here\./);
  const both = JSON.parse(fs.readFileSync(path.join(root, 'code', 'saved-read.json'), 'utf8'));
  assert.equal(both.code.conversations, 3);
  assert.deepEqual(both.chats.map((c) => c.key).sort(), saved.chats.map((c) => c.key).sort(), 'the next read keeps the same chats');
  assert.ok(JSON.parse(fs.readFileSync(path.join(root, 'code', 'read.json'), 'utf8')).read.titles.some((t) => t.saved && t.title === 'Pricing email'));
  // In chat again, on that page: its Claude Code stays, and only the saved chats are updated.
  const again = run(['count', '--dir', 'again', '--chats', 'chats.json', '--page-code', String(both.code.conversations)], root);
  assert.equal(again.status, 0, again.stderr);
  assert.match(again.stdout, /The page you update holds 3 Claude Code conversations, which only Claude Code reads: publish only saved-read\.json to it/);
  assert.equal(JSON.parse(fs.readFileSync(path.join(root, 'again', 'saved-read.json'), 'utf8')).code.conversations, 3);
});

test('the package ships what the command needs and runs no install script', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(here, 'package.json'), 'utf8'));
  for (const f of pkg.files) assert.ok(fs.existsSync(path.join(here, f)), f + ' is in the package');
  const lifecycle = /^(pre|post)|^(install|prepare|prepublish|prepublishOnly|prepack|postpack|publish)$/;
  assert.deepEqual(Object.keys(pkg.scripts).filter((s) => lifecycle.test(s)), []);
  assert.equal(fs.readFileSync(path.join(here, '.npmrc'), 'utf8').trim(), 'ignore-scripts=true');
});

test('a list of past chats Claude pulled itself counts with no file from the person, and its ids stay out of the page', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wwai-'));
  const id = (n) => '00000000-0000-4000-8000-0b05c65fa0' + String(n).padStart(2, '0');
  fs.writeFileSync(path.join(root, 'chats.json'), JSON.stringify([
    { title: 'Pricing email', url: 'https://claude.ai/chat/' + id(1), updated_at: at(2) },
    { title: 'Board deck', url: 'https://claude.ai/chat/' + id(2), updated_at: at(9) },
    { title: 'No address', updated_at: at(3) },
  ]));
  const c = run(['count', '--dir', 'out', '--chats', 'chats.json'], root);
  assert.equal(c.status, 0, c.stderr);
  assert.match(c.stdout, /Read 2 conversations \(2 in chat\)/);
  assert.match(c.stdout, /2 conversations came from your tool for past chats: none is marked to read whole, so read none of them with that tool\./);
  const ask = fs.readFileSync(path.join(root, 'out', 'ask-claude.txt'), 'utf8');
  assert.match(ask, /None of them is marked to read whole/);
  assert.match(ask, /## 1\. Pricing email \(chat, .*, listed\)\nconversation id: 00000000-0000-4000-8000-0b05c65fa001/);
  const saved = fs.readFileSync(path.join(root, 'out', 'read.json'), 'utf8');
  assert.ok(!saved.includes(id(1)), 'read.json holds no conversation id');
  fs.writeFileSync(path.join(root, 'bad.json'), '[{"title": "x"}]');
  const bad = run(['count', '--chats', 'bad.json'], root);
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /None of the 1 rows in bad.json has a chat address/);
});


test('a retyped request reaches Claude whole and the page by its start alone', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wwai-'));
  const proj = path.join(root, 'projects', 'p');
  fs.mkdirSync(proj, { recursive: true });
  const ask = 'Turn this sales call transcript into CRM notes with the next steps, the owner of each, and the date we agreed, ' +
    'then flag anything the customer said about renewal timing';
  // A person retypes it at a different minute each time; the same minute each time would be a program's clock.
  const when = (i) => new Date(Date.parse(at(1 + i * 5)) - ((i * 37) % 11) * 6 * 60e3).toISOString();
  for (let i = 0; i < 6; i++) fs.writeFileSync(path.join(proj, 'c' + i + '.jsonl'), human(ask, when(i)) + '\n' + tool(when(i)) + '\n');
  assert.equal(run(['count', '--dir', 'out', 'projects'], root).status, 0);
  const saved = fs.readFileSync(path.join(root, 'out', 'read.json'), 'utf8'), read = JSON.parse(saved).read;
  assert.equal(read.retyped[0].conversations, 6);
  assert.ok(!JSON.stringify(read.retyped).includes('renewal timing'), 'read.json holds only the start of the request');
  assert.ok(read.phrases.length && read.phrases.every((p) => !p.excerpts), 'the prompts behind a phrase go to Claude alone');
  assert.ok(!saved.includes('retypedExamples'));
  assert.match(fs.readFileSync(path.join(root, 'out', 'ask-claude.txt'), 'utf8'), /   - Turn this sales call[^\n]*renewal timing/);
  fs.writeFileSync(path.join(root, 'out', 'claude.json'), '{"topics": [], "covered": {"retyped": 1}}');
  const r = run(['page', '--dir', 'out'], root);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /"covered" is not a list/);
  fs.writeFileSync(path.join(root, 'out', 'claude.json'), '{"topics": [], "agents": {"name": "x"}}');
  assert.match(run(['page', '--dir', 'out'], root).stderr, /"agents" is not a list/);
});

test('a Claude folder that is itself a link is read, as a dotfile manager leaves ~/.claude', () => {
  const root = fixture(), link = root + '-link';
  fs.symlinkSync(root, link);
  const r = run(['count', link], os.tmpdir());
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /3 conversations|"conversations": 3/);
});

test('the page carries the tool to connect, and never the list of what is connected already, or a suggestion for one of them', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wwai-connect-')), proj = path.join(root, 'projects', 'p');
  fs.mkdirSync(proj, { recursive: true });
  const has = JSON.stringify({ parentUuid: 'u', isSidechain: false, attachment: { type: 'deferred_tools_delta', addedNames: ['mcp__claude_ai_Acme_Ledger__run_report'], needsAuthMcpServers: ['claude.ai Gmail'] },
    type: 'attachment', timestamp: at(1) });
  for (const d of [1, 2, 3]) fs.writeFileSync(path.join(proj, `c${d}.jsonl`), [has, human('why is this late https://admin.shopify.com/store/secret-store/orders/98765', at(d)), tool(at(d))].join('\n') + '\n');
  assert.equal(run(['count', '--dir', 'out', 'projects'], root).status, 0);
  const ask = fs.readFileSync(path.join(root, 'out', 'ask-claude.txt'), 'utf8');
  assert.match(ask, /connected already, so leave them out: Acme Ledger, Gmail/);
  const id = '11111111-2222-3333-4444-555555555555', said = (tool, o) => ({ tool, theirs: true, conversations: [1, 2, 3], job: 'read what you need from it', ...o });
  fs.writeFileSync(path.join(root, 'out', 'claude.json'), JSON.stringify({ topics: [{ label: 'Store', sentence: 'You ran the store.', titles: [1, 2, 3] }],
    connect: [said('Shopify', { job: 'read your orders from Shopify' }), said('Acme Ledger', { listed: true, connected: false, id })] }));
  const p = run(['page', '--dir', 'out'], root);
  assert.equal(p.status, 0, p.stderr);
  const data = JSON.parse(/id="sl-read">([\s\S]*?)<\/script>/.exec(fs.readFileSync(path.join(root, 'out', 'work-with-ai.html'), 'utf8'))[1]);
  assert.deepEqual(data.read.connect.apps.map((x) => [x.name, x.conversations]), [['Shopify', 3]]);
  assert.equal(data.read.connect.have, undefined);
  assert.deepEqual(data.claude.connect.map((x) => x.tool), ['Shopify'], 'one that is connected is dropped, whatever Claude says');
  assert.doesNotMatch(JSON.stringify(data.read.connect), /Acme|Gmail|secret-store|98765/);
  fs.writeFileSync(path.join(root, 'out', 'claude.json'), JSON.stringify({ topics: [], connect: 'Shopify' }));
  const bad = run(['page', '--dir', 'out'], root);
  assert.notEqual(bad.status, 0, 'a connect part that is no list stops with a message');
  assert.match(bad.stderr, /connect/);
});
