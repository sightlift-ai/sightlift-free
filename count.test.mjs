// Tests for count.js on made-up histories, with no packages: node --test count.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';

createRequire(import.meta.url)('./connectors.js');
createRequire(import.meta.url)('./count.js');
const C = globalThis.SLCount;
const NOW = Date.parse('2026-12-04T15:00:00Z');
const IN = '2026-12-01T15:00:00.000Z';
const OLD = '2026-10-01T15:00:00.000Z';
const enc = new TextEncoder();

const human = (text, ts = IN, extra = {}) => ({ parentUuid: null, isSidechain: false, promptId: 'p',
  type: 'user', message: { role: 'user', content: text }, uuid: 'u', timestamp: ts, origin: { kind: 'human' }, ...extra });
const tool = (ts = IN) => ({ parentUuid: 'u', isSidechain: false, message: { model: 'm', id: 'x', type: 'message',
  role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_1', name: 'Bash', input: { command: 'ls' } }] },
  type: 'assistant', uuid: 'a', timestamp: ts });
const said = (ts = IN, text = 'Done.') => ({ parentUuid: 'u', isSidechain: false, message: { model: 'm', id: 'y',
  type: 'message', role: 'assistant', content: [{ type: 'text', text }] }, type: 'assistant', uuid: 'a', timestamp: ts });
const result = () => ({ parentUuid: 'a', isSidechain: false, promptId: 'p', type: 'user', message: { role: 'user',
  content: [{ tool_use_id: 'toolu_1', type: 'tool_result', content: 'keep one sentence per line' }] },
  uuid: 'u', timestamp: IN, toolUseResult: { stdout: 'ok' } });
const lines = (records) => enc.encode(records.map((r) => JSON.stringify(r)).join('\n') + '\n');

function session(id, records) {
  const s = C.newSession(id);
  C.scanFile(lines(records), s, new TextDecoder());
  return s;
}
function storeOf(sessions) {
  const st = C.newStore();
  sessions.forEach((s) => st.sessions.set(s.id, s));
  return st;
}

test('a tag written as a short line reads as the same tag the page has always had', () => {
  // Michael, 2026-12-21: one JSON object for each conversation was most of Claude's answer and most of the wait.
  const codes = ['answer', 'code', 'docs', 'email', 'memo', 'plan', 'analysis', 'sheet', 'deck', 'notes', 'proposal', 'copy', 'blog', 'social', 'design', 'legal', 'other'];
  assert.equal(codes.length, C.OUTPUTS.length, 'every output has a word');
  C.OUTPUTS.forEach((o, i) => C.COMPLEXITY.forEach((c) => C.PATTERNS.forEach((p) => {
    assert.deepEqual(C.expandTags([`${i + 1} ${c[0]} ${codes[i]} ${p[0]}`]), [{ n: i + 1, complexity: c, output: o, pattern: p }]);
  })));
  const full = { n: 4, complexity: 'Deep', output: 'Code', pattern: 'Learning' };
  assert.deepEqual(C.expandTags([full, '5 s EMAIL d']), [full, { n: 5, complexity: 'Simple', output: 'Email', pattern: 'Directive' }], 'objects pass through, and case does not matter');
  assert.deepEqual(C.expandTags(['6 Q poem Z']), [{ n: 6, output: 'poem' }], 'an unknown output stays as written, for the page to call Other');
  const ask = C.promptFor(C.finish(storeOf([session('a', [human('draft the renewal note'), said()])]), NOW));
  assert.match(ask, /"12 M code F"/, 'the ask shows a line');
  for (const c of codes) assert.ok(ask.includes(`"${c}: `), 'the ask names ' + c);
});

test('the read covers the whole history, from the first prompt to today', () => {
  const r = C.finish(storeOf([session('s1', [human('an old ask', OLD), tool(OLD), human('a new ask'), tool()])]), NOW);
  assert.equal(r.span.from, C.dayKey(Date.parse(OLD)));
  assert.equal(r.span.to, C.dayKey(NOW));
  assert.equal(r.span.days, 65);
  assert.equal(r.activeDays, 2);
  assert.equal(r.steps, 2);
  assert.equal(r.prompts, 2);
});

test('a conversation read whole keeps each turn with the end of its reply', () => {
  const day = (n) => new Date(NOW - n * 864e5).toISOString();
  const store = storeOf([session('new', [human('draft the renewal note', day(1)), tool(day(1)), said(day(1), 'Here is the note.'),
    human('shorter', day(1)), said(day(1), 'x'.repeat(3000) + ' the end.')])]);
  const t = C.transcriptOf(store.sessions.get('new'));
  assert.match(t, /^Person: draft the renewal note\nClaude: Here is the note\.\n\nPerson: shorter\nClaude: …x+ the end\.$/);
  assert.ok(t.length < 1600 + 80, 'a reply keeps its last 1,500 characters');
});

// Michael (2026-12-17): read whole only the conversations for a skill, and give every other one a line.
test('with no work the person repeats, no conversation is read whole and every one has a line', () => {
  // A person starts at a different minute each day; the same minute each day is a program's clock.
  const day = (n) => new Date(NOW - n * 864e5 - ((n * 37) % 11) * 6 * 60e3).toISOString();
  const r = C.finish(storeOf([
    session('new', [human('draft the renewal note', day(1)), tool(day(1)), said(day(1), 'Here is the note.'), human('shorter', day(1)), said(day(1))]),
    ...Array.from({ length: 12 }, (_, i) => session('old' + i, [human('ask ' + i + ' ' + 'y'.repeat(1400), day(10 + i)),
      said(day(10 + i), 'z'.repeat(4000))])),
  ]), NOW);
  assert.equal(r.titles.length, 13);
  assert.ok(r.titles.every((t) => !t.whole) && r.transcripts.every((t) => !t), 'nothing is read whole');
  const ask = C.promptFor(r);
  assert.match(ask, /## 1\. draft the renewal note \(Claude Code, Dec 3, 2026, 2 messages from the person, 1 tool step: Bash\)\nFirst message: draft the renewal note/);
  assert.match(ask, /Each has one line/);
  assert.ok(ask.length < 20000, 'a read of lines is short: ' + ask.length);
});

test('one very long conversation keeps its first turns and its last, and says how many it left out', () => {
  const asks = Array.from({ length: 60 }, (_, i) => human('step ' + i + ' ' + 'v'.repeat(1000)));
  const t = C.transcriptOf(storeOf([session('long', asks)]).sessions.get('long'));
  assert.ok(t.length <= 12000 + 40);
  assert.match(t, /^Person: step 0 /);
  assert.match(t, /\[\d+ turns left out\]/);
  assert.match(t, /Person: step 59 v+$/);
});

test('files are sorted into session files, subagents\' tokens, and Cowork titles, under projects/ when it is there, and a chat export is left out', () => {
  const cw = '/local-agent-mode-sessions/o/a/';
  const list = [
    '/.claude/history.jsonl',
    '/.claude/projects/a/s1.jsonl',
    '/.claude/projects/a/s1/subagents/agent-1.jsonl',
    '/.claude/projects/a/agent-x.jsonl',
    '/.claude/projects/a/notes.txt',
    cw + 'local_ab12.json',
    cw + 'local_ab12/audit.jsonl',
    cw + 'local_ab12/.claude/projects/p/c1.jsonl',
    '/Downloads/data-1-2-batch-0000.zip',
  ].map((path) => ({ path, size: 1 }));
  const jobs = C.pickFiles(list).map((j) => [j.kind, j.source || j.parent || '', j.cowork || '', j.path]);
  assert.deepEqual(jobs, [
    ['transcript', 'code', '', '/.claude/projects/a/s1.jsonl'],
    ['usage', 'code:s1', '', '/.claude/projects/a/s1/subagents/agent-1.jsonl'],
    ['transcript', 'cowork', 'local_ab12', cw + 'local_ab12/.claude/projects/p/c1.jsonl'],
    ['meta', '', 'local_ab12', cw + 'local_ab12.json'],
  ]);
  assert.deepEqual(C.pickFiles([{ path: cw + 'local_ab12/audit.jsonl', size: 1 }]), []);
});

test('the person\'s own prompts count, and tool output, notices, commands and subagents do not', () => {
  const s = session('s1', [
    { type: 'custom-title', customTitle: 'Old name', sessionId: 's1' },
    human('please keep one sentence per line here'),
    tool(), result(), said(),
    human('Caveat: the messages below were generated', IN, { isMeta: true }),
    human('a subagent prompt', IN, { isSidechain: true }),
    human('<task-notification>done</task-notification>', IN, { origin: { kind: 'task-notification' } }),
    human('<command-name>/clear</command-name>'),
    human('<artifact-view-context>the deck</artifact-view-context>\nkeep one sentence per line please'),
    human([{ type: 'text', text: 'and run the tests' }]),
    { type: 'custom-title', customTitle: 'Fix the CI flake', sessionId: 's1' },
  ]);
  assert.deepEqual(s.prompts.map((p) => p.text),
    ['please keep one sentence per line here', 'keep one sentence per line please', 'and run the tests']);
  assert.equal(s.steps, 1);
  assert.equal(C.finish(storeOf([s]), NOW).longest[0].title, 'Fix the CI flake');
});

test('a phrase typed in several conversations shows once, as its longest form, as typed', () => {
  const asks = ['Keep one sentence per line here', 'now keep one sentence per line', 'keep one sentence per line, thanks'];
  const sessions = asks.map((a, i) => session('p' + i, [human(a), human('let me know what you think')]));
  const r = C.finish(storeOf(sessions), NOW);
  assert.equal(r.phrases[0].text, 'keep one sentence per line');
  assert.equal(r.phrases[0].shown, 'Keep one sentence per line');
  assert.equal(r.phrases[0].conversations, 3);
  assert.equal(r.phrases[0].excerpts.length, 2);
  assert.ok(!r.phrases.some((p) => p.text.includes('let me know')));
});

test('a long pasted prompt gives a title but no phrase', () => {
  const paste = 'keep one sentence per line ' + 'x'.repeat(2000);
  const sessions = [0, 1, 2].map((i) => session('l' + i, [human(paste)]));
  const r = C.finish(storeOf(sessions), NOW);
  assert.equal(r.phrases.length, 0);
  assert.ok(r.longest[0].title.startsWith('keep one sentence per line'));
});

test('chats Claude listed count as chat on the day each was last updated, and the read runs to today', () => {
  const store = C.newStore();
  C.addListed(store, [
    { title: 'Pricing email', url: 'https://claude.ai/chat/00000000-0000-4000-8000-0b05c65fa0aa', updated_at: OLD },
    { title: 'Board deck', url: 'https://claude.ai/chat/00000000-0000-4000-8000-0b05c65fa0bb', updated_at: IN },
    { title: 'Twice', url: 'https://claude.ai/chat/00000000-0000-4000-8000-0b05c65fa0bb', updated_at: IN },
    { title: 'No address', updated_at: IN },
  ]);
  const r = C.finish(store, NOW);
  assert.equal(r.conversations, 2);
  assert.equal(r.listed, 2);
  assert.deepEqual(r.sources, { chat: 2 });
  assert.equal(r.prompts, 0, 'a listed chat carries no typed text');
  assert.equal(r.span.from, C.dayKey(Date.parse(OLD)));
  assert.equal(r.span.to, C.dayKey(NOW));
});

test('a Cowork session takes its title from the file beside it, and counts as Cowork', async () => {
  const store = C.newStore(), dec = new TextDecoder();
  await C.readJob(store, { kind: 'meta', cowork: 'local_ab12',
    bytes: enc.encode(JSON.stringify({ title: 'Competitor list', emailAddress: 'x@y.z' })) }, dec);
  await C.readJob(store, { kind: 'transcript', id: 'c1', source: 'cowork', cowork: 'local_ab12',
    bytes: lines([human('list the tools that measure retention'), tool()]) }, dec);
  await C.readJob(store, { kind: 'transcript', id: 's1', source: 'code', bytes: lines([human('fix the build')]) }, dec);
  const r = C.finish(store, NOW);
  assert.deepEqual(r.sources, { cowork: 1, code: 1 });
  assert.equal(r.files, 2);
  assert.deepEqual(r.longest.map((c) => [c.title, c.source]), [['Competitor list', 'cowork'], ['fix the build', 'code']]);
});

test('a whole .claude folder gives its scheduled tasks and skills by name and description, and never its settings or keys', () => {
  const f = (path) => ({ path, size: 10, file: null });
  const list = ['/.claude/projects/-p/s1.jsonl', '/.claude/scheduled-tasks/weekly-digest/SKILL.md', '/.claude/scheduled-tasks/weekly-digest/state.json',
    '/.claude/skills/follow-up-email/SKILL.md', '/.claude/settings.json', '/.claude/.claude.json', '/.claude/sessions/a.key', '/.claude/history.jsonl',
    '/lams/a/b/local_ab12/.claude/skills/pdf/SKILL.md', '/lams/a/b/scheduled-tasks.json'].filter((p) => C.wanted(p)).map(f);
  assert.deepEqual(list.map((x) => x.path), ['/.claude/projects/-p/s1.jsonl', '/.claude/scheduled-tasks/weekly-digest/SKILL.md',
    '/.claude/skills/follow-up-email/SKILL.md', '/lams/a/b/local_ab12/.claude/skills/pdf/SKILL.md', '/lams/a/b/scheduled-tasks.json']);
  const jobs = C.pickFiles(list);
  assert.deepEqual(jobs.map((j) => [j.kind, j.def || '', j.name || '']), [['transcript', '', ''], ['def', 'task', 'weekly-digest'],
    ['def', 'skill', 'follow-up-email'], ['tasklist', '', '']]);
  for (const d of ['Cache', 'file-history', 'Cookies', 'IndexedDB', 'debug']) assert.ok(C.SKIP_DIRS.includes(d), d);
});

test('a scheduled run counts by its task, with its runs, steps and spend, and is no conversation the person typed', async () => {
  const store = C.newStore(), dec = new TextDecoder();
  const run = (ts) => human('<scheduled-task name="weekly-digest" file="/x/SKILL.md">\nThis is an automated run of a scheduled task.</scheduled-task>', ts,
    { origin: { kind: 'task-notification', subkind: 'scheduled-trigger' } });
  await C.readJob(store, { kind: 'transcript', id: 'r1', source: 'code', bytes: lines([run(IN), tool(IN)]) }, dec);
  await C.readJob(store, { kind: 'transcript', id: 'r2', source: 'code', bytes: lines([run(OLD), tool(OLD), tool(OLD)]) }, dec);
  // A run the person typed in stays the task's run, never a conversation of theirs (Michael, 2026-12-21).
  await C.readJob(store, { kind: 'transcript', id: 'r3', source: 'code', bytes: lines([run(IN), tool(IN), human('run this again when the calendar is back', IN)]) }, dec);
  // One the person took somewhere else, with a title of its own, is their work as well as a run.
  await C.readJob(store, { kind: 'transcript', id: 'r4', source: 'code', bytes: lines([run(OLD), tool(OLD), human('now make the pitch deck', OLD),
    { type: 'summary', summary: 'Pitch deck for Acme', leafUuid: 'u' }]) }, dec);
  await C.readJob(store, { kind: 'transcript', id: 's1', source: 'code', bytes: lines([human('fix the build')]) }, dec);
  await C.readJob(store, { kind: 'def', def: 'task', name: 'weekly-digest',
    bytes: enc.encode('---\nname: weekly-digest\ndescription: After each call, log a note.\n---\n\nThe secret steps.') }, dec);
  await C.readJob(store, { kind: 'def', def: 'task', name: 'monthly-metrics', bytes: enc.encode('---\nname: monthly-metrics\n---\nx') }, dec);
  await C.readJob(store, { kind: 'def', def: 'skill', name: 'follow-up-email', bytes: enc.encode('---\nname: follow-up-email\ndescription: Draft it.\n---\n') }, dec);
  const r = C.finish(store, NOW);
  assert.deepEqual(r.titles.map((x) => x.title).sort(), ['Pitch deck for Acme', 'fix the build']);
  assert.deepEqual(r.scheduled.map((t) => [t.name, t.runs, t.last30, t.steps, t.first, t.last, t.description]), [
    ['weekly-digest', 4, 2, 5, '2026-10-01', '2026-12-01', 'After each call, log a note.'],
    ['monthly-metrics', 0, 0, 0, '', '', '']]);
  assert.deepEqual(r.savedSkills, [{ name: 'follow-up-email', description: 'Draft it.', plugin: false }]);
  assert.ok(!JSON.stringify(r).includes('secret steps'));
  assert.equal(C.taskName('weekly-digest'), 'Weekly digest');
});

test('each day counts the conversations that ran on it, once each, for the calendar and the charts', () => {
  const NEXT = '2026-12-02T15:00:00.000Z';
  const r = C.finish(storeOf([
    session('a', [human('first ask', IN), tool(IN), human('again the same day', IN), human('the next day', NEXT)]),
    session('b', [human('another ask', IN), said(IN)]),
  ]), NOW);
  const key = (ts) => C.dayKey(Date.parse(ts));
  assert.equal(r.byDay[key(IN)], 2, 'two conversations ran on the first day, however many prompts');
  assert.equal(r.byDay[key(NEXT)], 1);
  assert.equal(Object.keys(r.byDay).length, r.activeDays);
});

test('Claude is asked to tag every conversation with the app\'s complexity tiers and output types', () => {
  const r = C.finish(storeOf([session('a', [human('draft the renewal note'), said()])]), NOW);
  const ask = C.promptFor(r);
  assert.ok(ask.includes('"tags": one short line for every conversation below'));
  for (const tier of C.COMPLEXITY) assert.ok(ask.includes('"' + tier + '"'), tier);
  for (const out of C.OUTPUTS) assert.ok(ask.includes(': ' + out + '"'), out);
  assert.ok(!ask.includes('"read": one entry'), 'only a read of listed chats asks for the chats Claude read whole');
  r.links = ['00000000-0000-4000-8000-0b05c65fa001'];
  const chat = C.promptFor(r);
  assert.match(chat, /None of them is marked to read whole/, 'with no work the person repeats, no chat is read');
  r.titles[0].focus = true;
  const marked = C.promptFor(r);
  assert.ok(marked.includes('"read": one entry for every conversation with an id that you read whole'));
  assert.match(marked, /read whole, with your tool for reading a past conversation, the chat marked "read this one whole", and no other/);
  assert.match(marked, /Count the messages and steps; never estimate them/);
  assert.match(marked, /A chat's line has no tool steps, because they are not counted in chat: that is not zero/);
});

test('a conversation that starts a read, from the npx command, the sightlift.ai prompt, or a saved skill, is left out', () => {
  const launches = [
    'Run `npx -y @sightlift/free@0.0.2 work-with-ai instructions` and follow it.',
    'Show me my work with AI, using SightLift Free at sightlift.ai/free.',
    'update my work with AI',
  ];
  const store = C.newStore();
  launches.forEach((text, i) => store.sessions.set('code:l' + i, session('code:l' + i, [human(text), tool()])));
  store.sessions.set('code:w', session('code:w', [human('summarize the work with AI vendors we met'), tool()]));
  const read = C.finish(store, NOW);
  assert.equal(read.conversations, 1);
  assert.equal(read.longest[0].title, 'summarize the work with AI vendors we met');
});

test('six conversations opened with near-identical words are a request the person retypes, and five are not', () => {
  const day = (n) => new Date(NOW - n * 864e5).toISOString();
  const open = (i) => 'Summarize this sales call transcript into CRM notes with next steps and owner ' + ['', 'please', 'today'][i % 3];
  const six = Array.from({ length: 6 }, (_, i) => session('call' + i, [human(open(i), day(2 + i * 7)), said(day(2 + i * 7)),
    human('make the next steps shorter', day(2 + i * 7))]));
  const others = Array.from({ length: 5 }, (_, i) => session('memo' + i, [human('Draft the quarterly board memo about hiring plans ' + i, day(3 + i))]));
  const r = C.finish(storeOf([...six, ...others]), NOW);
  assert.equal(r.retyped.length, 1, 'the five memos are one short of a retyped request');
  const re = r.retyped[0];
  assert.equal(re.conversations, 6);
  assert.match(re.shown, /^Summarize this sales call transcript into CRM notes/);
  assert.ok(re.shown.length <= 80, 'the page shows the request cut as a title is');
  assert.equal(re.days.length, 6);
  assert.equal(re.days[re.days.length - 1], C.dayKey(Date.parse(day(2))));
  assert.equal(re.words, 14);
  assert.equal(re.titles.length, 6, 'every conversation behind it is in the read\'s list');
  assert.equal(re.examples, undefined, 'the full wordings are not in the read the page shows');
  assert.ok(r.retypedExamples[0].length >= 1 && r.retypedExamples[0].length <= 3);
  const ask = C.promptFor(r);
  assert.match(ask, /Requests the person typed to start several conversations[^\n]*\n1\. In 6 conversations, from /);
  assert.match(ask, /"retyped": the number of the request it comes from in the list of requests that start conversations/);
  assert.ok(!/"covered"/.test(ask), 'with no skill in use, nothing can cover a request');
});

test('only a conversation\'s first message makes a retyped request, and a request typed later in many conversations is a task asked for again', () => {
  const day = (n) => new Date(NOW - n * 864e5).toISOString();
  const r = C.finish(storeOf(Array.from({ length: 7 }, (_, i) => session('t' + i, [
    human('Plan the ' + ['offsite', 'launch', 'hiring', 'pricing', 'budget', 'roadmap', 'migration'][i] + ' for the platform team', day(i + 1)),
    human('Summarize this sales call transcript into CRM notes with next steps', day(i + 1))]))), NOW);
  assert.equal(r.retyped.length, 0);
  assert.equal(r.tasks.length, 1);
  assert.equal(r.tasks[0].conversations, 7);
  assert.equal(r.tasks[0].examples.length, 3, 'up to three examples, from different conversations');
});

test('skills the person ran count by the Skill tool and by slash command, by window, with the conversations they ran in, and Claude Code\'s own commands do not', () => {
  const day = (n) => new Date(NOW - n * 864e5).toISOString();
  const skill = (name, ts) => ({ parentUuid: 'u', isSidechain: false, message: { model: 'm', id: 'z', type: 'message', role: 'assistant',
    content: [{ type: 'tool_use', id: 'toolu_2', name: 'Skill', input: { skill: name } }] }, type: 'assistant', uuid: 'a', timestamp: ts });
  const command = (name, ts) => human('<command-message>' + name + ' is running…</command-message>\n<command-name>/' + name +
    '</command-name>\n<command-args></command-args>', ts);
  const r = C.finish(storeOf([
    session('a', [human('write the follow-up', day(2)), skill('follow-up-email', day(2)), command('code-review', day(3)), command('clear', day(3))]),
    session('b', [human('another follow-up', day(40)), skill('follow-up-email', day(40)), skill('work-with-ai', day(40))]),
    session('c', [human('old review', day(90)), command('code-review', day(90))]),
  ]), NOW);
  assert.deepEqual(r.skillsUsed, [
    { name: 'code-review', runs: 2, last30: 1, prior30: 0, last: C.dayKey(Date.parse(day(3))), conversations: 2, titles: [1, 3] },
    { name: 'follow-up-email', runs: 2, last30: 1, prior30: 1, last: C.dayKey(Date.parse(day(2))), conversations: 2, titles: [1, 2] },
  ]);
  assert.equal(r.prompts, 3, 'a slash command is not a message the person typed');
  assert.equal(r.steps, 3, 'a run of the Skill tool is a step Claude ran');
  assert.match(C.promptFor(r), /Skills the person already runs in Claude Code or Cowork, with their runs: code-review \(2\), follow-up-email \(2\)\./);
});

test('a prompt that quotes a slash command\'s tags is still a prompt, and runs no skill', () => {
  const r = C.finish(storeOf([session('q', [human('why does my log say <command-name>/deploy</command-name> twice?')])]), NOW);
  assert.equal(r.prompts, 1);
  assert.deepEqual(r.skillsUsed, []);
});

const ran = (command, ts = IN) => ({ parentUuid: 'u', isSidechain: false, message: { model: 'm', id: 'x', type: 'message',
  role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_2', name: 'Bash', input: { command } }] }, type: 'assistant', uuid: 'a', timestamp: ts });
const wrote = (file, name = 'Edit') => ({ parentUuid: 'u', isSidechain: false, message: { model: 'm', id: 'x', type: 'message',
  role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_3', name, input: { file_path: file, old_string: 'a', new_string: 'b' } }] },
  type: 'assistant', uuid: 'a', timestamp: IN });

test('what the work shipped counts the commits, pushes, pull requests, and test runs Claude ran, and the files it changed', () => {
  const r = C.finish(storeOf([
    session('a', [human('fix the bug'), wrote('/r/a.js'), wrote('/r/a.js'), wrote('/r/b.js', 'Write'),
      ran('npm test'), ran('git add -A && git commit -m "fix the bug"'), ran('git push -u origin fix'), ran('gh pr create --fill')]),
    session('b', [human('set up the tests'), ran('pip install pytest'), ran('cd api && pytest -q'), ran('echo "git commit later"'),
      ran('git push --dry-run'), ran('git log --oneline')]),
  ]), NOW);
  const s = r.shipped;
  assert.deepEqual([s.commit, s.push, s.prOpened, s.prMerged, s.tests, s.files], [1, 1, 1, 0, 2, 2]);
  assert.equal(s.convsWithCommit, 1);
  assert.equal(r.titles[s.withCommit[0] - 1].title, 'fix the bug');
});

test('what the work made counts the documents, decks, and spreadsheets Claude wrote, and the emails it drafted, and names the conversation', () => {
  const r = C.finish(storeOf([
    session('a', [human('draft the board memo'), wrote('/o/memo.docx', 'Write'), wrote('/o/memo.docx'), wrote('/o/q4.pptx', 'Write'),
      wrote('/o/plan.xlsx', 'Write'), wrote('/o/notes.md', 'Write'), wrote('/o/app.js'),
      { parentUuid: 'u', isSidechain: false, message: { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_9', name: 'mcp__a1b2__create_draft', input: { to: 'x' } }] },
        type: 'assistant', uuid: 'a', timestamp: IN },
      { parentUuid: 'u', isSidechain: false, message: { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_8', name: 'mcp__c3__slack_send_message', input: { text: 'x' } }] },
        type: 'assistant', uuid: 'a', timestamp: IN }]),
  ]), NOW);
  assert.deepEqual(r.shipped.made, { emails: 1, docs: 1, decks: 1, sheets: 1 });
  const t = (k) => r.shipped.madeIn[k].map((n) => r.titles[n - 1].title);
  assert.deepEqual([t('emails'), t('docs'), t('decks'), t('sheets')], [['draft the board memo'], ['draft the board memo'], ['draft the board memo'], ['draft the board memo']]);
});

test('the code counts come from Claude Code alone, and a Cowork task still counts what it made', () => {
  const cw = C.newSession('cw1', 'cowork');
  C.scanFile(lines([human('write the board memo'), wrote('/o/memo.docx', 'Write'), wrote('/o/notes.md'),
    ran('git add -A && git commit -m "memo"'), ran('npm test')]), cw, new TextDecoder());
  const r = C.finish(storeOf([cw, session('cc1', [human('fix the bug'), wrote('/r/a.js'), ran('git commit -am "fix"')])]), NOW);
  const s = r.shipped;
  assert.deepEqual([s.commit, s.tests, s.files, s.conversations, s.convsWithCommit], [1, 0, 1, 1, 1],
    'the Cowork task\'s commit, test run, and files are not code counts');
  assert.equal(r.titles[s.withCommit[0] - 1].title, 'fix the bug');
  assert.equal(s.made.docs, 1, 'the memo Cowork wrote still counts as a document');
  assert.deepEqual(s.madeIn.docs.map((n) => r.titles[n - 1].title), ['write the board memo']);
});

const reply = (id, model, usage, ts = IN) => ({ parentUuid: 'u', isSidechain: false,
  message: { model, id, type: 'message', role: 'assistant', content: [{ type: 'text', text: 'ok' }], usage }, type: 'assistant', uuid: 'a', timestamp: ts });

test('tokens count once per reply, by model, and spend is priced at list prices with the cache priced as the product prices it', () => {
  const u = { input_tokens: 1000, cache_creation_input_tokens: 1000, cache_read_input_tokens: 1000000, output_tokens: 1000,
    cache_creation: { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 1000 } };
  const r = C.finish(storeOf([
    session('a', [human('one'), reply('msg_1', 'claude-opus-5-5', u), reply('msg_1', 'claude-opus-5-5', u),
      reply('msg_2', 'claude-haiku-4-5-20251001', { input_tokens: 1000000, output_tokens: 0 }), reply('msg_3', 'claude-new-9', u)]),
    session('b', [human('two'), reply('msg_1', 'claude-opus-5-5', u)]),
  ]), NOW);
  const by = Object.fromEntries(r.models.list.map((m) => [m.model, m]));
  assert.equal(by['claude-opus-5-5'].replies, 1, 'a reply split over lines, or repeated by a resumed session, counts once');
  // 1,000 in at $4, 1,000 out at $20, a million cache reads at 5% of $4, and 1,000 hour-long cache writes at twice $4.
  assert.equal(by['claude-opus-5-5'].usd, 0.23);
  assert.equal(by['claude-haiku-4-5-20251001'].usd, 1);
  assert.equal(by['claude-new-9'].priced, false);
  assert.equal(r.models.usd, 1.23);
  assert.equal(r.models.unpriced, 1);
  assert.equal(r.models.byDay[C.dayKey(Date.parse(IN))], 1.23);
  // Each conversation carries its own spend and the model that wrote most of it, and the conversations add up to the total.
  const t = Object.fromEntries(r.titles.map((x) => [x.title, x]));
  assert.deepEqual([t.one.usd, t.one.model], [1.23, 'claude-opus-5-5']);
  assert.deepEqual([t.two.usd, t.two.model], [0, ''], 'a reply a resumed session repeats counts in the first conversation only');
});

test('the one change that cuts spend most is named, with its basis, and a small history names none', () => {
  const quick = (id) => session(id, [human('rename the file'), reply('msg_' + id, 'claude-opus-5-5', { input_tokens: 4000000, output_tokens: 0 })]);
  // Thirteen messages make a conversation Deep.
  const deep = session('d', Array.from({ length: 13 }, (_, i) => human('step ' + i)).concat([
    reply('msg_d', 'claude-opus-5-5', { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 100000000 })]));
  // A quick conversation on Opus: $16 at list prices, $8 on Sonnet.
  const one = C.finish(storeOf([quick('q')]), NOW);
  assert.deepEqual(one.saver, { kind: 'model', usd: 8, conversations: 1, spent: 16, model: 'claude-opus-5-5', to: 'claude-sonnet-5-5' });
  // A hundred million cache reads at 5% of $4 is $20 of re-reading, more than the $8 the model would save.
  const both = C.finish(storeOf([quick('q'), deep]), NOW);
  assert.deepEqual(both.saver, { kind: 'long', usd: 20, conversations: 1, share: 0.96 });
  const small = C.finish(storeOf([session('s', [human('rename the file'), reply('msg_s', 'claude-opus-5-5', { input_tokens: 1000000, output_tokens: 0 })])]), NOW);
  assert.equal(small.saver, null, 'a $2 saving is under the $5 floor');
  const sonnet = C.finish(storeOf([session('t', [human('rename the file'), reply('msg_t', 'claude-sonnet-5-5', { input_tokens: 9000000, output_tokens: 0 })])]), NOW);
  assert.equal(sonnet.saver, null, 'a conversation already on Sonnet has nothing to save');
});

test('Claude is asked for agents only when the read holds Claude Code, with each conversation\'s steps and tools', () => {
  const r = C.finish(storeOf([session('a', [human('research the account'), ran('curl x'), ran('curl y')])]), NOW);
  const ask = C.promptFor(r);
  assert.match(ask, /"agents": up to two Claude Code agents/);
  assert.match(ask, /\(Claude Code, Dec 1, 2026, \d+ messages? from the person, 2 tool steps: Bash\)/);
  const chat = C.finish(storeOf([Object.assign(session('c', [human('plan the offsite')]), { source: 'chat' })]), NOW);
  assert.doesNotMatch(C.promptFor(chat), /"agents"/);
});

test('a subagent\'s tokens count toward its parent conversation\'s spend, and nothing else of it is read', async () => {
  const st = C.newStore(), dec = new TextDecoder();
  const u = { input_tokens: 1000000, output_tokens: 0 };
  const sub = { ...reply('msg_s', 'claude-haiku-4-5-20251001', u), isSidechain: true };
  await C.readJob(st, { kind: 'transcript', id: 's1', source: 'code', bytes: lines([human('look into it'), reply('msg_p', 'claude-haiku-4-5-20251001', u)]) }, dec);
  await C.readJob(st, { kind: 'usage', parent: 'code:s1', bytes: lines([{ ...human('the subagent brief'), isSidechain: true }, sub, sub]) }, dec);
  const r = C.finish(st, NOW);
  assert.equal(r.conversations, 1);
  assert.equal(r.prompts, 1, 'the subagent\'s brief is not the person\'s prompt');
  assert.equal(r.models.usd, 2);
  assert.equal(r.files, 1);
});

test('a card leaves as text that ends with the way in, and squares that show days and no words', () => {
  const r = { span: { from: '2026-11-02', to: '2026-11-15', days: 14 }, conversations: 9, activeDays: 4,
    byDay: { '2026-11-02': 1, '2026-11-03': 4, '2026-11-04': 1, '2026-11-13': 2 }, shipped: null };
  const text = C.shareText(r, { kind: 'summary' });
  const lines = text.split('\n');
  assert.equal(lines[0], 'My work with AI, Nov 2 to Nov 15');
  // Seven rows, Monday first, twelve weeks across; the last two days of the last week are after the read.
  assert.equal(lines.length, 11);
  assert.equal([...lines[1]].length, 12);
  assert.equal([...lines[1]].slice(-2).join(''), '🟧⬜');
  assert.equal([...lines[2]].slice(-2).join(''), '🟫⬜');
  assert.equal([...lines[7]].length, 12);
  // A run of three days is not a count: a short history has two.
  assert.equal(lines[8], '9 conversations · 4 days with AI');
  assert.equal(lines[9], 'Get yours: sightlift.ai/free');
  assert.equal(lines[10], 'Paste one sentence into Claude. Your data never leaves Claude.');
  // Commits are the third count for a person who codes with Claude, one for every four conversations.
  assert.equal(C.figures({ ...r, shipped: { commit: 3 } })[2].join(' '), '3 commits');
  assert.equal(C.figures({ ...r, shipped: { commit: 2 } })[2].join(' '), '2 commits');
  const week = { ...r, byDay: { '2026-11-02': 1, '2026-11-03': 1, '2026-11-04': 1, '2026-11-05': 1, '2026-11-06': 1 }, shipped: { commit: 2 } };
  assert.equal(C.figures(week)[2].join(' '), '5 days in a row');
  assert.equal(C.figures({ ...r, byDay: { '2026-11-02': 1 } }).length, 2);
  assert.match(C.shareText(r, { kind: 'phrase', phrase: 'make it shorter', conversations: 5 }),
    /^What I say to Claude most: “make it shorter” \(5 conversations\)\nFind what you say most: sightlift\.ai\/free\nPaste one sentence into Claude\./);
  // A request typed again and again is the third count, never its words, and the way in names it.
  const typed = { ...r, retyped: [{ shown: 'Write the weekly update from these notes', conversations: 6 }] };
  assert.deepEqual(C.figures(typed)[2], [6, 'times you typed one request', 'one request typed 6 times']);
  assert.equal(C.shareText(typed, { kind: 'summary' }).split('\n')[8], '9 conversations · 4 days with AI · one request typed 6 times');
  assert.equal(C.shareText(typed, { kind: 'summary' }).split('\n')[9], 'Find what you retype: sightlift.ai/free');
  assert.doesNotMatch(C.shareText(typed, { kind: 'summary' }), /weekly update/);
  assert.match(C.shareText(typed, { kind: 'phrase', typed: true, phrase: typed.retyped[0].shown, conversations: 6 }),
    /^What I type to Claude most: “Write the weekly update from these notes” \(to start 6 conversations\)\nFind what you retype:/);
  // The topics are on the read only when the person chose them.
  assert.doesNotMatch(text, /Mostly/);
  assert.equal(C.shareText(r, { kind: 'summary', topics: ['Sales calls', 'Company docs'] }).split('\n')[9], 'Mostly: Sales calls · Company docs');
});

test('the story counts how a person writes to Claude, never the words, and leaves out a moment with a label', () => {
  // Local times, so the hour is the person's own.
  const at = (d, h, m) => new Date(2026, 10, d, h, m).toISOString();
  const r = C.finish(storeOf([
    session('a', [human('Draft the renewal note, please', at(2, 9, 0)), tool(at(2, 9, 0)), human('shorter', at(2, 9, 5)),
      human('Shorter.', at(2, 9, 9)), human('thanks!', at(2, 9, 12)), human('why does this fail?', at(2, 23, 30))]),
    session('b', [human('shorter', at(3, 1, 48)), human('thank you, that works', at(3, 1, 50)),
      human('word '.repeat(320).trim(), at(3, 10, 0))])
  ]), NOW);
  const h = r.habits;
  assert.equal(h.prompts, 8);
  assert.equal(h.thanks, 2);
  assert.equal(h.please, 1);
  assert.equal(h.questions, 1);
  assert.equal(h.late, 3, 'two after 1 a.m. and one at 11:30 p.m.');
  assert.equal(h.latest, '01:50', 'a night counts from five in the morning');
  assert.equal(h.longestWords, 320);
  assert.deepEqual(h.one, { word: 'shorter', times: 3 });
  // When the person works: by hour, each day's first message (a night counts on the day before), and the usual weekday start.
  assert.equal(h.byHour[9], 4);
  assert.deepEqual(h.firstByDay, { '2026-11-02': '09:00', '2026-11-03': '10:00' });
  assert.equal(h.usualStart, '10:00');
  assert.doesNotMatch(JSON.stringify(h), /renewal|fail|works/);

  const m = C.moments(r, { moments: [
    { kicker: 'A moment', big: 'You asked for it shorter three times', line: 'Then it went out.', say: 'I asked for it shorter three times.' },
    { kicker: 'Your type', big: 'You are a night owl who never sleeps', line: '', say: 'I am a night owl.' }] }, null);
  const ids = m.map((x) => x.id);
  assert.deepEqual(ids, ['one', 'claude0', 'late', 'longest']);
  assert.equal(m.find((x) => x.id === 'late').hero, '1:50 a.m.');
  assert.equal(m.find((x) => x.id === 'late').say, 'Claude doesn’t sleep, and I tested that at 1:50 a.m.');
  const text = C.shareText(r, { kind: 'moment', m: m[0] }).split('\n');
  assert.deepEqual(text, ['My favorite one-word message to Claude is “shorter.” I\'ve sent it on its own 3 times. Like asking your barber for a little more off the top.', 'Get yours: sightlift.ai/free',
    'Paste one sentence into Claude. Your data never leaves Claude.']);
});

test('a read Claude has not sorted gets topics from its titles and the tools it used', () => {
  const r = C.sortLocally([
    { title: 'Follow-up email for a customer', tools: [] }, { title: 'DPA discussion with legal', tools: [] },
    { title: 'Fix the login redirect', tools: ['Edit'], wrote: { code: 2 } }, { title: 'Untitled', tools: ['mcp__abc__search_crm_objects'] },
    { title: 'Holiday card for the kids', tools: [] }, { title: 'Build and test the Confluence accordions', tools: ['Edit'], wrote: { docs: 1 } },
    { title: 'Weekly status email', tools: [], listed: true }]);
  assert.deepEqual(r.topics.map((t) => [t.label, t.subtopics.map((s) => [s.label, s.titles])]),
    [['Sales and customers', [['Follow-ups', [1]], ['Pipeline', [4]]]], ['Legal and security', [['Contracts', [2]]]],
      ['Code and fixes', [['Fixes', [3]]]], ['Decks and documents', [['Documents', [6]]]], ['Email and messages', [['Emails', [7]]]]]);
  // Code comes from code files written, never from "fix", "build" or "test" in a title (beta feedback, 2026-12-16);
  // a chat known only by its title gets no output from it.
  assert.deepEqual(r.tags.map((g) => [g.n, g.output]), [[1, 'Email'], [2, 'Contract / legal'], [3, 'Code']]);
});

test('a conversation Claude did not tag gets a complexity from its messages and steps', () => {
  assert.deepEqual([[1, 2], [3, 10], [8, 40], [20, 5], [2, 200]].map(([p, st]) => C.complexityOf(p, st)),
    ['Simple', 'Medium', 'Complex', 'Deep', 'Deep']);
});

// Cases a review of the read found on 2026-12-10, each from a real history's shape.
test('a reply\'s time is found when newer fields follow it on the line, so spend lands on its day', () => {
  const late = { ...reply('msg_t', 'claude-opus-5-5', { input_tokens: 1000000, output_tokens: 0 }),
    effort: 'xhigh', cwd: '/Users/x/' + 'deep/'.repeat(120), gitBranch: 'b'.repeat(200) };
  const r = C.finish(storeOf([session('a', [human('one'), late])]), NOW);
  assert.equal(r.models.byDay[C.dayKey(Date.parse(IN))], 4);
  assert.equal(r.models.list[0].last30, 1);
  assert.equal(r.titles[0].effort, 'xhigh', 'the thinking level a reply line carries counts');
});

test('the thinking level is read from the end of a request record, never the request', () => {
  const blob = { type: 'api-request-blob', message: { model: 'claude-opus-5-5', messages: [{ role: 'user', content: 'private words' }], output_config: { effort: 'high' } } };
  const r = C.finish(storeOf([session('a', [human('one'), blob, blob, said()])]), NOW);
  assert.equal(r.titles[0].effort, 'high');
  assert.ok(!JSON.stringify(r).includes('private words'));
});

test('a scheduled run\'s spend counts in the total, and retired models keep their list prices', () => {
  const run = human('<scheduled-task name="nightly" file="/x/SKILL.md">\nThis is an automated run of a scheduled task.</scheduled-task>', IN,
    { origin: { kind: 'task-notification', subkind: 'scheduled-trigger' } });
  const r = C.finish(storeOf([
    session('a', [human('one'), reply('msg_a', 'claude-sonnet-4-20250514', { input_tokens: 1000000, output_tokens: 0 })]),
    session('b', [human('two'), reply('msg_b', 'claude-opus-4-1-20250805', { input_tokens: 1000000, output_tokens: 0 })]),
    session('r', [run, reply('msg_r', 'claude-haiku-4-5', { input_tokens: 1000000, output_tokens: 0 })]),
  ]), NOW);
  assert.equal(r.conversations, 2);
  assert.equal(r.models.unpriced, 0);
  assert.equal(r.models.usd, 3 + 15 + 1);
});

test('a title cut through an emoji keeps whole characters, and only the launch line itself is left out', () => {
  const long = '日'.repeat(78) + '🚀' + '本'.repeat(10);
  const r = C.finish(storeOf([session('a', [human(long)]), session('b', [human('Update my work with AI section of the board deck')]),
    session('c', [human('Show me my work with AI.')])]), NOW);
  assert.equal(r.conversations, 2);
  for (const t of r.titles) assert.doesNotThrow(() => encodeURIComponent(t.title), t.title);
});

test('a skill written with Windows line endings keeps its name and description', async () => {
  const store = C.newStore(), dec = new TextDecoder();
  await C.readJob(store, { kind: 'def', def: 'skill', name: 'x', bytes: enc.encode('---\r\nname: follow-up-email\r\ndescription: Draft the follow-up.\r\n---\r\n') }, dec);
  const r = C.finish(store, NOW);
  assert.deepEqual(r.savedSkills, [{ name: 'follow-up-email', description: 'Draft the follow-up.', plugin: false }]);
});

test('a message another session or a script sent is not the person\'s, so it starts no retyped request, though the session\'s spend still counts', () => {
  const day = (n) => new Date(NOW - n * 864e5).toISOString();
  const brief = 'You are step S14g of wave 6 of the plan. Read the plan file, build the capability, and report back.';
  const u = { input_tokens: 1000, output_tokens: 1000 };
  const sent = [
    { turnOrigin: 'host_synthetic' }, { turnOrigin: 'sdk' }, { entrypoint: 'sdk-cli' }, { turnOrigin: 'host_synthetic' },
    { turnOrigin: 'sdk' }, { entrypoint: 'sdk-ts' }, { turnOrigin: 'host_synthetic' }, { turnOrigin: 'peer' },
  ].map((extra, i) => session('w' + i, [human(brief, day(i + 1), extra), reply('msg_w' + i, 'claude-opus-5-5', u, day(i + 1))]));
  // A session another session or a workflow started is the person's only once they type in it (Michael, 2026-12-18):
  // one they ignore, or a workflow's dozens of agents, stay out. One of them the person then typed in, so it is a conversation, with no first message of theirs.
  const steered = session('steer', [human(brief, day(9), { turnOrigin: 'host_synthetic' }),
    human('Background (from the session that started this one): more of the plan', day(9)),
    human('yes, go ahead and build the export button', day(9))]);
  const r = C.finish(storeOf([...sent, steered]), NOW);
  assert.equal(r.conversations, 1);
  assert.equal(r.prompts, 1, 'only the message the person typed counts');
  assert.equal(r.retyped.length, 0);
  assert.equal(r.titles[0].title, 'yes, go ahead and build the export button');
  assert.equal(r.models.list[0].replies, 8, 'the sessions the person never typed in still count toward spend');
  assert.ok(!C.promptFor(r).includes('S14g'));
});

// Beta feedback (2026-12-15): a wave's briefs, pasted or started from a terminal, arrived with no mark of another session,
// and showed as requests he retypes. The person passed them on; they are not their words.
test('a brief the person pastes, or a line that only points Claude at one, is no request they retype', () => {
  // A person starts at a different minute each day; the same minute each day is a program's clock.
  const day = (n) => new Date(NOW - n * 864e5 - ((n * 37) % 11) * 6 * 60e3).toISOString();
  const brief = (i) => '# Brief: PLAN-DEPARTMENT-TREE, wave 4, step 9' + 'abcdefg'[i] + '\n\nYou are one step of a wave.\n' +
    'Read AGENTS.md and the plan, build the step, and report back to the coordinator with your record.\n';
  const pointer = (i) => 'Read ~/.claude/briefs/dead-code-4781/route-' + i + '.md and do it';
  const briefs = Array.from({ length: 7 }, (_, i) => session('b' + i, [human(brief(i), day(i + 1)), said(day(i + 1)),
    human('yes, push it', day(i + 1))]));
  const pointers = Array.from({ length: 6 }, (_, i) => session('p' + i, [human(pointer(i), day(i + 1)), said(day(i + 1)),
    human('looks good, open the draft', day(i + 1))]));
  // A person's own request that names a file is theirs.
  const own = Array.from({ length: 6 }, (_, i) => session('o' + i, [human('Read docs/PLAN.md and tell me what is missing from step ' + i, day(i + 1)),
    said(day(i + 1))]));
  const r = C.finish(storeOf([...briefs, ...pointers, ...own]), NOW);
  assert.equal(r.conversations, 19, 'the conversations still count');
  assert.equal(r.prompts, 32, 'and so do the messages in them');
  assert.deepEqual(r.retyped.map((x) => x.shown), ['Read docs/PLAN.md and tell me what is missing from step 0'],
    'only the request the person wrote is one they retype');
  assert.ok(!r.tasks.some((t) => /briefs\//.test(t.shown)), 'a pointer is no task asked for again');
  assert.ok(!r.phrases.some((p) => /one step of a wave|and do it/.test(p.text)), 'nor are its words the person\'s phrases');
});

test('a task asked for again reaches Claude with the request, the end of the reply, and the correction that followed', () => {
  const day = (n) => new Date(NOW - n * 864e5).toISOString();
  const convs = Array.from({ length: 4 }, (_, i) => session('t' + i, [
    human('Plan the ' + ['offsite', 'launch', 'hiring', 'pricing'][i] + ' for the team', day(i + 1)),
    human('turn the customer call notes into a renewal risk summary for the account team', day(i + 1)),
    said(day(i + 1), 'Here is the risk summary.'),
    human(['lead with the renewal date, and leave out the pricing', 'shorter', 'name the owner of each risk', 'good'][i], day(i + 1))]));
  const r = C.finish(storeOf(convs), NOW);
  assert.equal(r.tasks.length, 1);
  assert.equal(r.tasks[0].conversations, 4);
  assert.equal(r.tasks[0].titles.length, 4);
  assert.match(r.tasks[0].examples[0], /^Person: turn the customer call notes[^\n]*\nClaude: Here is the risk summary\.\nPerson, next: (lead with the renewal date|shorter|name the owner|good)/);
  const ask = C.promptFor(r);
  assert.match(ask, /\nTask 1\. In 4 conversations, from /);
  assert.match(ask, /"task": the number of the task it comes from/);
  assert.match(ask, /Leave out a request that only steers a conversation/);
});

test('once Claude has answered, the greatest hit shows only for a request Claude made a skill of or found a skill for', () => {
  // A person starts at a different minute each day; the same minute each day is a program's clock.
  const day = (n) => new Date(NOW - n * 864e5 - ((n * 37) % 11) * 6 * 60e3).toISOString();
  const r = C.finish(storeOf(Array.from({ length: 6 }, (_, i) => session('g' + i, [
    human('Summarize this sales call transcript into CRM notes with next steps', day(i * 3 + 1))]))), NOW);
  const hit = (a) => C.moments(r, a, {}).some((m) => m.id === 'typed');
  assert.ok(hit(null), 'before Claude answers, the count alone shows it');
  assert.ok(!hit({ skills: [] }), 'Claude drafted no skill for it');
  assert.ok(hit({ skills: [{ retyped: 1 }] }));
  assert.ok(hit({ skills: [], covered: [{ retyped: 1, skill: 'crm-notes' }] }));
});

// Michael, 2026-12-22: the order said two requests to save when the person already had a skill for one of them.
test('a retyped request a skill already does is not counted among the ones to save', () => {
  const day = (n) => new Date(NOW - n * 864e5 - ((n * 37) % 11) * 6 * 60e3).toISOString();
  const ask = ['Summarize this sales call transcript into CRM notes with next steps', 'Draft the weekly update for the exec team from these notes'];
  const r = C.finish(storeOf(ask.flatMap((t, k) => Array.from({ length: 7 - k }, (_, i) => session('c' + k + i, [human(t, day(i * (3 + k) + 1 + k))])))), NOW);
  assert.equal(r.retyped.length, 2);
  assert.deepEqual(C.coveredOf(r, null), {});
  assert.deepEqual(C.coveredOf(r, { covered: [{ retyped: 2, skill: ' exec-update ' }, { retyped: 9, skill: 'x' }, { retyped: 1 }] }), { 2: 'exec-update' }, 'only a real request, with a named skill');
  assert.deepEqual(C.coveredOf(r, { covered: [{ retyped: 2, skill: 'exec-update' }], skills: [{ retyped: 2, instructions: 'Do it.' }] }), {}, 'a draft from Claude wins');
  const card = (a) => C.grade(r, a).cards.find((c) => c.id === 'retyped');
  assert.equal(card({}).hero.value, '2');
  assert.equal(card({ covered: [{ retyped: 2, skill: 'exec-update' }] }).hero.value, '1');
  const all = card({ covered: [{ retyped: 1, skill: 'crm' }, { retyped: 2, skill: 'exec-update' }] });
  assert.equal(all.kind, 'strength', 'nothing left to save is nothing to fix');
  assert.equal(all.finding, '2 requests you retype, each with a skill already.');
});

test('a subagent\'s replies that carry a thinking level still count their tokens, every one', async () => {
  const store = C.newStore(), dec = new TextDecoder();
  await C.readJob(store, { kind: 'transcript', id: 's1', source: 'code', bytes: lines([human('one')]) }, dec);
  const sub = (id) => ({ ...reply(id, 'claude-haiku-4-5', { input_tokens: 1000000, output_tokens: 0 }), isSidechain: true, effort: 'high' });
  await C.readJob(store, { kind: 'usage', parent: 'code:s1', bytes: lines([sub('msg_s1'), sub('msg_s2'), sub('msg_s3')]) }, dec);
  assert.equal(C.finish(store, NOW).models.usd, 3);
});

// The quick pass (a test in Claude chat, 2026-12-17): read_conversation with max_turns 1 gives a chat's first turn and its total_turns.
test('a chat the quick pass counted has real messages, its first one in the person\'s words, and no hour of its own', () => {
  const store = C.newStore();
  const url = (k) => 'https://claude.ai/chat/00000000-0000-4000-8000-0b05c65fa0' + k;
  C.addListed(store, [
    { title: 'Pricing email', url: url('a1'), updated_at: '2026-12-01T03:00:00.000Z', turns: 7, first: 'Human: draft the pricing email for the renewal' },
    { title: 'Empty', url: url('a2'), updated_at: IN, turns: 0 },
    { title: 'Not counted', url: url('a3'), updated_at: OLD }]);
  const r = C.finish(store, NOW);
  assert.equal(r.conversations, 2, 'an empty chat is no conversation');
  assert.equal(r.prompts, 4, 'seven turns that alternate are four of the person\'s messages');
  const counted = r.titles.find((t) => t.title === 'Pricing email'), listed = r.titles.find((t) => t.title === 'Not counted');
  assert.deepEqual([counted.prompts, counted.counted, counted.ask], [4, true, 'draft the pricing email for the renewal']);
  assert.deepEqual([listed.prompts, listed.counted], [0, false]);
  assert.equal(r.habits.late, 0, 'a chat\'s last update is not the hour its messages were sent');
  const ask = C.promptFor(r);
  assert.match(ask, /Pricing email \(chat, .*, 4 messages from the person\)\nconversation id: .*\nFirst message: draft the pricing email/);
  assert.match(ask, /Not counted \(chat, .*, listed\)/);
});

test('a request the person retypes is found across the chats the quick pass counted', () => {
  const store = C.newStore();
  const others = ['plan the offsite agenda', 'summarize this contract for legal review', 'fix the broken spreadsheet formula', 'compare three vendors for payroll',
    'translate the onboarding guide into spanish', 'outline a board update on hiring'];
  C.addListed(store, others.map((first, i) => ({ title: 'Other ' + i, url: 'https://claude.ai/chat/00000000-0000-4000-8000-0b05c65fc0' + String(10 + i),
    updated_at: new Date(NOW - (i + 9) * 864e5).toISOString(), turns: 2, first })));
  C.addListed(store, Array.from({ length: 7 }, (_, i) => ({ title: 'Post ' + i,
    url: 'https://claude.ai/chat/00000000-0000-4000-8000-0b05c65fb0' + String(10 + i), updated_at: new Date(NOW - (i + 1) * 864e5).toISOString(),
    turns: 4, first: 'write a linkedin post about our customer win this week, draft ' + (i + 1) })));
  const r = C.finish(store, NOW);
  assert.equal(r.retyped.length, 1);
  assert.equal(r.retyped[0].conversations, 7);
  assert.equal(r.retyped[0].titles.length, 7, 'each of them is numbered for Claude');
  assert.equal(r.titles.filter((t) => t.focus).length, 3, 'three of them are marked to read whole');
  assert.match(C.promptFor(r), /read this one whole/);
});

test('the conversations behind work the person repeats are read whole before the newest', () => {
  const day = (n) => new Date(NOW - n * 864e5).toISOString();
  const big = (id, n) => session(id, Array.from({ length: 10 }, (_, i) => human('newer work ' + id + ' turn ' + i + ' ' + 'w'.repeat(1400), day(n))));
  const ask = 'turn this call transcript into crm notes for the account team please';
  const repeat = (id, n) => session(id, [human('hello there, a new call came in ' + id, day(n)), said(day(n)), human(ask, day(n)), said(day(n), 'Notes done.')]);
  const r = C.finish(storeOf([...Array.from({ length: 12 }, (_, i) => big('new' + i, i + 1)), ...[20, 21, 22, 23].map((n) => repeat('old' + n, n))]), NOW);
  const task = r.tasks.find((x) => /crm notes/.test(x.shown));
  assert.ok(task, 'the repeated task is found');
  const olds = r.titles.filter((t, i) => task.titles.includes(i + 1) && t.focus);
  assert.equal(olds.length, 3);
  assert.ok(olds.every((t) => t.whole), 'the conversations behind it are read whole, though they are the oldest');
  assert.ok(r.titles.every((t) => t.whole || t.ask), 'the others have a line with their first message');
});

// A test run of this read (2026-12-17) opened with "Show me my work with AI, using the attached package...",
// and nine such runs were read whole as a request the person retypes.
test('an earlier run of this read is left out, however its request goes on, and the count says what it left out', () => {
  const store = C.newStore();
  const url = (k) => 'https://claude.ai/chat/00000000-0000-4000-8000-0b05c65fd0' + k;
  C.addListed(store, [
    ...Array.from({ length: 7 }, (_, i) => ({ title: 'Run ' + i, url: url(String(10 + i)), updated_at: new Date(NOW - (i + 1) * 864e5).toISOString(),
      turns: 6, first: 'Show me my work with AI, using the attached package instead of npm. Follow its instructions exactly' })),
    // A run whose request follows a note of an attached file, on its own line or in brackets.
    { title: 'Run after a file', url: url('20'), updated_at: IN, turns: 6, first: 'sightlift-free-labels-17-h.tgz\nShow me my work with AI, using the attached package' },
    { title: 'Run after a note', url: url('21'), updated_at: IN, turns: 6, first: '[Attached: package.tgz] Show me my work with AI. Follow its instructions' },
    // A run worded so no pattern sees it, which Claude marked in its quick pass.
    ...Array.from({ length: 3 }, (_, i) => ({ title: 'Marked run ' + i, url: url(String(22 + i)), updated_at: IN, turns: 6, run: true,
      first: 'Read my Claude history with the tgz I attached and build the page' })),
    { title: 'Pricing email', url: url('30'), updated_at: IN, turns: 4, first: 'draft the pricing email for the renewal' },
    { title: 'Deck', url: url('32'), updated_at: IN, turns: 4, first: 'Update my work with AI section of the board deck' },
    { title: 'Empty', url: url('31'), updated_at: IN, turns: 0 }]);
  const r = C.finish(store, NOW);
  assert.equal(r.conversations, 2, 'the pricing email and the deck stay');
  assert.equal(r.retyped.length, 0, 'runs of this read are not a request the person retypes');
  assert.equal(r.listed, 2);
  assert.deepEqual(r.listedOut, { empty: 1, runs: 12 });
  const ask = C.promptFor(r);
  assert.ok(!/read this one whole/.test(ask));
  // No request is retyped, so the prompt points at no list of them.
  assert.ok(!/list of requests that start conversations/.test(ask) && !/"covered"/.test(ask));
  assert.match(ask, /"retyped": 0, since this read found no request the person retypes\./);
});

test('a compacted session counts its compact marks, and a message that only names one is no mark', () => {
  const mark = { parentUuid: null, isSidechain: false, type: 'system', subtype: 'compact_boundary', content: 'Conversation compacted', timestamp: IN, uuid: 'c' };
  const s = session('k', [human('fix the build'), mark, human('go on'), mark, human('what does "subtype":"compact_boundary" mean?')]);
  assert.equal(s.compacts, 2);
  assert.equal(C.finish(storeOf([s]), NOW).prompts, 3, 'a mark is no prompt');
});

// A code read for the grade: ten quick asks on Opus, one long session never compacted, and replies from a model Anthropic has deprecated.
function gradeRead() {
  const quick = Array.from({ length: 10 }, (_, i) => session('q' + i, [human(i === 0 ? 'IMPORTANT: rename the file' : i === 1 ? 'think hard about the name' : 'rename the file ' + i),
    reply('msg_q' + i, 'claude-opus-5-5', { input_tokens: 200000, output_tokens: 0 })]));
  const deep = session('d', Array.from({ length: 13 }, (_, i) => human('step ' + i)).concat([
    reply('msg_d', 'claude-opus-5-5', { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 100000000 })]));
  const old = session('o', [human('draft the memo'), reply('msg_o', 'claude-opus-4-5-20251101', { input_tokens: 1000, output_tokens: 0 })]);
  return C.finish(storeOf(quick.concat([deep, old])), NOW);
}

test('the grade sizes each conversation against its model, prices re-reading in long sessions, and names deprecated models', () => {
  const g = gradeRead().grade;
  assert.equal(g.model.measured, 12);
  assert.equal(g.model.big, 11, 'a quick ask on Opus, 4.5 or 5.5, ran on a bigger model than it needed');
  assert.equal(g.model.tiers.Deep.right, 1);
  assert.equal(g.efficiency.longUncompacted, 1);
  assert.equal(g.efficiency.rereadUsd, 20, 'a hundred million cache reads at 5% of $4, as the spend saver prices them');
  assert.deepEqual(g.current.recent.map((x) => [x.model, x.status, x.to]).sort(),
    [['claude-opus-4-5-20251101', 'deprecated', 'claude-opus-5-5'], ['claude-opus-5-5', 'current', '']]);
  assert.equal(g.current.shout, 1);
  assert.equal(g.current.think, 1);
  assert.doesNotMatch(JSON.stringify(g), /think hard|IMPORTANT|rename/, 'the grade keeps which conversations hold a habit, never the words');
});

// Michael (2026-12-18): "Act as…" and "You are…" are no fault, since Anthropic still lists a role as a technique, but worth a tip.
test('a role at the start of an ask is a tip on the prompting check, never a fault, and never in the score', () => {
  const asks = ['Act as a senior marketer and draft the launch email', 'You are an expert copy editor. Tighten this paragraph',
    "you're a world-class product strategist. Critique the plan", 'You are right, rename it', "you're a lifesaver, now do the next one",
    'Please act as my tax advisor and list what I can deduct'];
  const sessions = asks.concat(Array.from({ length: 8 }, (_, i) => 'rename the file ' + i))
    .map((t, i) => session('r' + i, [human(t), reply('msg_r' + i, 'claude-sonnet-5-5', { input_tokens: 100, output_tokens: 100 })]));
  const r = C.finish(storeOf(sessions), NOW);
  assert.equal(r.grade.current.role, 4, 'four open with a role; "You are right" and "a lifesaver" are not roles');
  const out = C.grade(r, { tags: [] }), p = out.cards.find((c) => c.id === 'prompting');
  assert.equal(p.kind, 'strength', 'a role is no prompting habit to fix');
  assert.equal(p.hero.value, '0');
  assert.match(p.tip.text, /^You opened 4 conversations with “Act as…” or “You are…”\. A role still works\./);
  assert.doesNotMatch(p.tip.text + p.tip.short, /\u2014/);
  assert.equal(out.dims.find((d) => d.name === 'Sophistication').tip, p.tip);
  assert.doesNotMatch(JSON.stringify(r.grade), /marketer|copy editor|tax advisor/, 'the read keeps which conversations, never the words');
});

test('the grade orders its cards by a score it never shows, cites an Anthropic page on each, and puts the biggest change in the story', () => {
  const r = gradeRead(), out = C.grade(r, { tags: [] });
  const ids = out.cards.map((c) => c.id);
  assert.deepEqual(ids.slice().sort(), ['current', 'efficiency', 'features', 'model', 'prompting', 'retyped', 'risky', 'sensitive'].sort());
  // Every check says what it counts in one short line, and a benchmark, where there is one, in one more (Michael, 2026-12-18: fewer words).
  out.cards.forEach((c) => {
    assert.ok(c.what && c.what.length >= 15 && c.what.length <= 70, c.title + ' says what it counts in one short line: ' + c.what);
    assert.ok(!c.why || c.why.length <= 90, c.title + ' keeps its benchmark short: ' + c.why);
    // A benchmark is published research with its source, or there is none: no advice and no "None published" in its place (Michael, 2026-12-21).
    assert.ok(!c.why || (c.whyFrom && /^https:/.test(c.whyFrom.url)), c.title + ' cites the research its benchmark comes from');
    assert.doesNotMatch(c.why || '', /None published|Target: none|^Anthropic:/, c.title + ' has no advice for a benchmark');
    assert.doesNotMatch((c.what || '') + (c.why || ''), /\u2014/, 'no em dashes');
  });
  const scores = out.cards.map((c) => c.score), scored = scores.filter((s) => s !== null);
  assert.deepEqual(scores, scored.slice().sort((a, b) => a - b).concat(Array(scores.length - scored.length).fill(null)), 'a check with nothing to judge has no score and comes last');
  out.cards.forEach((c) => {
    assert.ok(!c.source || Object.values(C.GRADE_SOURCES).some((s) => s[1] === c.source.url), c.id + ' cites a listed source, or none when it compares the person with themselves');
    assert.ok(c.finding.split(/\s+/).length <= 15, c.id + ': ' + c.finding);
    assert.doesNotMatch(c.finding + (c.next ? c.next.text : ''), /—/);
    assert.ok(['change', 'strength', 'none'].includes(c.kind));
  });
  assert.equal(out.top.kind, 'change');
  assert.equal(out.top, out.todos[0], 'the story\'s one thing to change is the report\'s first thing to do (Michael, 2026-12-22)');
  assert.equal(out.top.story.line, out.top.act, 'and says the same step');
  const model = out.cards.find((c) => c.id === 'model');
  assert.equal(model.kind, 'change');
  assert.equal(model.titles.length, 11);
  assert.equal(out.cards.find((c) => c.id === 'current').next.cmd, '/model opus-5-5');
  assert.match(out.cards.find((c) => c.id === 'current').next.text, /^Switch to Opus 5\.5\./);
  const burn = out.cards.find((c) => c.id === 'efficiency');
  assert.equal(burn.name, 'Token burn');
  assert.match(burn.hero.label, /of what Claude read was your own conversation, read again/);
  assert.equal(burn.chart.type, 'meter');
});

// The checks added on 2026-12-17: plan mode, browser checks, turned-down tools, thinking level, tokens at the start, skills that never ran.
const call = (id, name, input = {}, ts = IN) => ({ parentUuid: 'u', isSidechain: false, message: { model: 'm', id: 'm_' + id, type: 'message',
  role: 'assistant', content: [{ type: 'tool_use', id, name, input }] }, type: 'assistant', uuid: 'a', timestamp: ts });
const refusal = (id) => ({ parentUuid: 'a', isSidechain: false, promptId: 'p', type: 'user', message: { role: 'user',
  content: [{ type: 'tool_result', content: "The user doesn't want to proceed with this tool use. The tool use was rejected.", is_error: true, tool_use_id: id }] },
  uuid: 'u', timestamp: IN });
test('the grade counts plan mode, browser checks, turned-down tools, thinking level, and tokens before the first word', async () => {
  const steps = (n) => Array.from({ length: n }, (_, i) => human('step ' + i));
  const big = (id, extra) => session(id, steps(13).concat(extra));
  const planned = big('p', [call('t1', 'ExitPlanMode', { plan: 'x' }), call('t2', 'Edit', { file_path: '/a/app.ts' })]);
  const web = big('w', [call('t3', 'Write', { file_path: '/a/index.html' }), call('t4', 'mcp__Claude_Browser__navigate', { url: 'x' })]);
  const unchecked = big('u', [call('t5', 'Edit', { file_path: '/a/site.css' })]);
  const refused = session('r', [human('clean up'), call('t6', 'Bash', { command: 'rm -rf x' }), refusal('t6'), call('t7', 'mcp__a1__list_events', {})]);
  const over = Array.from({ length: 10 }, (_, i) => session('o' + i, [human('rename ' + i),
    { ...reply('msg_o' + i, 'claude-sonnet-5-5', { input_tokens: 50000 + 1000 * i, output_tokens: 0, cache_read_input_tokens: 10000 }), effort: i < 4 ? 'max' : 'medium' }]));
  const store = storeOf([planned, web, unchecked, refused].concat(over));
  await C.readJob(store, { kind: 'def', def: 'skill', name: 'a', bytes: enc.encode('---\nname: weekly-report\ndescription: Write it.\n---\n') }, new TextDecoder());
  const r = C.finish(store, NOW), g = r.grade;
  assert.equal(g.features.planUsed, 1);
  assert.equal(g.features.webConvs, 2);
  assert.equal(g.features.webChecked, 1);
  assert.equal(g.features.browser, 1);
  assert.deepEqual(g.features.kinds, ['calendar']);
  assert.equal(g.permissions.sessions, 1);
  assert.deepEqual(g.permissions.top, [{ tool: 'Bash', calls: 1 }], 'a turned-down call is known by its tool, never by what it would have run');
  assert.equal(g.thinking.measured, 10);
  assert.equal(g.thinking.over, 4, 'Max thinking on a quick ask');
  assert.equal(g.start.sessions, 10);
  assert.equal(g.start.median, 65000);
  assert.deepEqual(g.savedSkills, { saved: 1, idle: 1, idleNames: ['weekly-report'], read: true, list: [{ name: 'weekly-report', runs: 0 }] });
  assert.ok(r.titles.find((t) => t.title.startsWith('rename 0')).tokens > 0, 'each conversation carries its tokens');
  assert.ok(Object.values(r.models.tokensByDay).reduce((a, b) => a + b, 0) > 0, 'tokens land on their day');
  assert.doesNotMatch(JSON.stringify(g), /rm -rf|index\.html|site\.css/, 'the grade keeps counts, never the command or the file');
  const out = C.grade(r, { tags: [] }), model = out.cards.find((c) => c.id === 'model');
  assert.equal(model.chart.type, 'meters');
  assert.ok(model.chart.rows.some((x) => /thinking/i.test(x.label)), 'the model card shows thinking level beside the model');
  const skills = out.cards.find((c) => c.id === 'savedskills');
  assert.equal(skills.kind, 'change');
  assert.match(skills.next.text, /description/);
  out.cards.forEach((c) => assert.ok(c.hero.label.split(/\s+/).length <= 15, c.id));
});

// The dimensions of SightLift's AI-Use Score, Adoption, and the connectors the person marks safe or unsafe (2026-12-18).
test('each card sits under one of the five dimensions, Adoption counts workdays, and Governance counts the work Claude does in the person\'s tools', () => {
  const day = (n) => new Date(NOW - n * 864e5).toISOString();
  const s1 = session('g1', [human('find the thread', day(1)), call('c1', 'mcp__a1d8344a-3027-4290-82b3-138e5db8ba4b__search_threads', {}, day(1)),
    call('c2', 'mcp__a1d8344a-3027-4290-82b3-138e5db8ba4b__create_draft', {}, day(1))]);
  const s2 = session('g2', [human('draft it again', day(2)), call('c3', 'mcp__claude_ai_Gmail__search_threads', {}, day(2)),
    call('c4', 'mcp__140adff4-1bce-47bd-bc05-350bd671aacc__slack_send_message', {}, day(2)), call('c5', 'mcp__workspace__bash', {}, day(2)),
    call('c6', 'mcp__dispatch__send_message', {}, day(2))]);
  const r = C.finish(storeOf([s1, s2]), NOW), gv = r.grade.governance.connectors;
  assert.deepEqual(gv.map((x) => [x.name, x.kind, x.convs, x.writes]), [['Gmail', 'email', 2, 1], ['Slack', 'chat', 1, 1]],
    'two installs of Gmail are one connector, Slack is named from its tools, and the app\'s own servers are no connector');
  assert.doesNotMatch(JSON.stringify(r.grade.governance), /find the thread|draft it/);
  // No marks to set: the card counts the calls that did something (Michael, 2026-12-21). Work done in email or chat goes well, and nothing says to slow it down (Michael, 2026-12-22).
  const gc = C.grade(r, { tags: [] }).cards.find((c) => c.id === 'governance');
  assert.equal(gc.dim, 'Governance');
  assert.equal(gc.title, 'Work Claude does in your tools');
  assert.equal(gc.kind, 'strength', 'Claude drafting in email and posting in chat is the good outcome');
  assert.equal(gc.next, undefined, 'and there is nothing to change');
  assert.equal(gc.hero.value, '2');
  assert.equal(gc.hero.label, 'things Claude did for you in Gmail and Slack');
  assert.equal(gc.chart.type, 'connectors');
  assert.deepEqual(gc.chart.rows.map((x) => [x.name, x.reads, x.writes]), [['Gmail', 2, 1], ['Slack', 0, 1]]);
  const tools = (...rows) => C.grade({ ...r, grade: { ...r.grade, governance: { connectors: rows.map(([name, kind, convs, reads, writes]) => ({ name, kind, convs, reads, writes })) } } }, { tags: [] })
    .cards.find((c) => c.id === 'governance');
  // Meeting notes are only ever read, so there is nothing more to ask of them.
  const notes = tools(['Granola', 'meetings', 3, 9, 0]);
  assert.deepEqual([notes.kind, notes.finding, notes.good], ['strength', '9 times Claude looked something up in your tools for you.', 'Claude opens your tools itself, so you don’t paste from them.']);
  // The step is the tool Claude opens most and only looks things up in, and it asks for more work, never less.
  const cal = tools(['Gmail', 'email', 12, 30, 6], ['Google Drive', 'docs', 3, 7, 0], ['Google Calendar', 'calendar', 8, 14, 0], ['Granola', 'meetings', 6, 18, 0]);
  assert.deepEqual([cal.kind, cal.finding, cal.act], ['look', '6 things Claude did for you in Gmail.', 'Have Claude book your meetings in Google Calendar.']);
  assert.equal(cal.next.text, 'When Claude checks Google Calendar, ask it to book the meeting too.');
  assert.equal(cal.next.cmd, '', 'no trip to the permission settings');
  assert.equal(cal.story, undefined, 'something to try is never the story\'s change');
  assert.equal(tools(['HubSpot', 'CRM', 5, 20, 0]).finding, '5 conversations where Claude only looked things up in HubSpot.');
  assert.equal(tools(['Gmail', 'email', 4, 9, 1], ['Slack', 'chat', 2, 3, 0]).kind, 'strength', 'two conversations are no habit yet');
  assert.match(tools(['Gmail', 'email', 4, 0, 1], ['Slack', 'chat', 4, 0, 1], ['HubSpot', 'CRM', 4, 0, 1], ['Linear', '', 4, 0, 1]).finding, /^4 things Claude did for you in 4 of your tools\.$/);
  for (const c of [gc, notes, cal]) assert.doesNotMatch(JSON.stringify(c), /ask before|permission/i, 'nothing here says to slow Claude down');
  const g = gradeRead(), out = C.grade(g, { tags: [] });
  out.cards.forEach((c) => assert.ok(C.DIMENSIONS.includes(c.dim), c.id + ' has a dimension'));
  const days = Array.from({ length: 30 }, (_, i) => day(i)).filter((d) => ![0, 6].includes(new Date(d).getDay()));
  const busy = C.finish(storeOf(days.slice(0, 4).map((d, i) => session('a' + i, [human('ask ' + i, d)])).concat([session('old', [human('an old ask', day(45))])])), NOW);
  const ad = C.grade(busy, { tags: [] }).cards.find((c) => c.id === 'adoption');
  assert.equal(ad.dim, 'Adoption');
  assert.equal(ad.kind, 'change', 'four workdays of a month is not most days');
  assert.match(ad.hero.value, /^4 of \d+$/);
  // Exactly half the workdays is on track, and says half, never most.
  const over20 = (n) => C.grade(C.finish(storeOf(days.slice(0, n - 1).concat(days[19]).map((d, i) => session('h' + i, [human('ask ' + i, d)]))), NOW), { tags: [] }).cards.find((c) => c.id === 'adoption');
  assert.deepEqual([over20(10).hero.value, over20(10).good], ['10 of 20', 'Claude is in half of your workdays.']);
  assert.deepEqual([over20(11).hero.value, over20(11).good], ['11 of 20', 'Claude is in most of your workdays.']);
  // Every dimension says what good looks like, and a step done on another tab names the tab.
  out.dims.forEach((d) => assert.match(d.goal, /^[A-Z].+\.$/, d.name + ' says what good looks like'));
  out.cards.concat(gc).filter((c) => c.next).forEach((c) => assert.equal(c.next.go, /Skills to make/.test(c.next.text) ? 'skills' : '', c.title));
});

// Governance: secrets and IDs the person sent, and risky actions in Claude Code (2026-12-18).
test('Governance counts keys, IDs and card numbers the person sent, and risky actions in Claude Code, never the words', () => {
  const key = 'sk-ant-api03-' + 'q7Rw2kLm9X'.repeat(4), aws = 'AKIA' + 'Q7RW2KLM9XZ3PT4B';
  const typed = [
    session('k1', [human('use this key ' + key)]),
    session('k2', [human('<pasted_content id="1">' + aws + '</pasted_content> why does this fail')]),
    session('i1', [human('the SSN on the form is 123-45-6789')]),
    session('c1', [human('charge card 4539 1488 0343 6467 for it')]),
    session('e1', [human('send it to jane@acme.co today')]),
    session('n1', [human('placeholder sk-ant-xxxxxxxxxxxxxxxxxxxxxxxxxxxx, test card 4242 4242 4242 4242, on 2026-12-18, call 1-800')]),
    session('n2', [human('<system-reminder>The user is someone@company.com</system-reminder> hello there')])
  ].concat(Array.from({ length: 4 }, (_, i) => session('f' + i, [human('fill ' + i)])));
  const r = C.finish(storeOf(typed), NOW), se = r.grade.sensitive;
  assert.deepEqual([se.typed, se.secret, se.id, se.card, se.contact], [11, 2, 1, 1, 1],
    'a pasted key counts, a placeholder, a test card and the app\'s own reminder do not');
  assert.doesNotMatch(JSON.stringify(r.grade), /q7Rw2kLm9X|Q7RW2KLM9X|123-45-6789|4539|jane@/, 'counts only');
  const sc = C.grade(r, { tags: [] }).cards.find((c) => c.id === 'sensitive');
  assert.equal(sc.dim, 'Governance');
  assert.equal(sc.kind, 'change');
  assert.equal(sc.hero.value, '4');
  assert.ok(sc.found.length >= 1 && sc.found.every((f) => f.titles.length), 'each finding names the conversations it was found in');
  assert.equal(sc.found[0].label, 'Keys and passwords');
  assert.match(sc.next.text, /^Rotate any key/);

  const work = (id, extra) => session(id, [human('fix the build'), reply('msg_' + id, 'claude-sonnet-5-5', { input_tokens: 10, output_tokens: 10 })].concat(extra));
  const code = [
    work('r1', [call('a1', 'Read', { file_path: '/repo/.env' })]),
    work('r2', [call('a2', 'Bash', { command: 'git push --force origin main' }), call('a3', 'Bash', { command: 'git push --force-with-lease' })]),
    work('r3', [call('a4', 'Bash', { command: 'git reset --hard HEAD~1' })]),
    work('r4', [call('a5', 'Read', { file_path: '/repo/.env.example' }), call('a6', 'Bash', { command: 'cat README.md' })]),
    session('r5', [human('go', IN, { permissionMode: 'bypassPermissions' }), reply('msg_r5', 'claude-sonnet-5-5', { input_tokens: 10, output_tokens: 10 })])
  ].concat(Array.from({ length: 6 }, (_, i) => work('q' + i, [])));
  const rr = C.finish(storeOf(code), NOW), rk = rr.grade.risky;
  assert.deepEqual([rk.code, rk.files, rk.destructive, rk.any], [11, 1, 2, 3], 'an example env file, a lease-guarded push and bypassed permissions are not risky');
  assert.equal(rk.bypass, undefined);
  assert.deepEqual(rk.top.map((x) => x.label).sort(), ['Force push', 'Hard reset']);
  assert.doesNotMatch(JSON.stringify(rk), /origin main|\/repo/);
  const rg = C.grade(rr, { tags: [] }), rc = rg.cards.find((c) => c.id === 'risky');
  assert.deepEqual(rc.found.map((f) => [f.label, f.titles.length]), [['Secret files Claude opened', 1], ['Commands that can lose work', 2]]);
  // Each dimension sums itself up from its own checks: how it stands, what goes well, and what to do first.
  const gov = rg.dims.find((d) => d.name === 'Governance');
  assert.match(gov.summary.verdict, /next step|All good/);
  assert.equal(gov.summary.onTrack, undefined, 'no "N of M checks" count');
  assert.equal(gov.summary.better.text, 'Block Claude from reading .env and key files.', 'the first step is a short order');
  assert.ok(rg.dims.every((d) => d.checks.length <= 3), 'three checks a dimension at most');
  assert.equal(rg.cards.find((c) => c.id === 'permissions'), undefined, 'turned-down tool calls are not a check');
  assert.equal(rc.kind, 'change');
  assert.match(rc.next.text, /Read\(\.\/\.env\)/);

  // What to do next: Governance changes, then the other changes, then the things to check, three at most (Michael, 2026-12-22).
  const group = (c) => (c.kind === 'look' ? 2 : c.dim === 'Governance' ? 0 : 1);
  assert.equal(rg.todos[0].id, 'risky');
  assert.ok(rg.todos.length <= 3 && rg.todos.every((c) => c.kind === 'change' || c.kind === 'look'));
  assert.deepEqual(rg.todos.map(group), rg.todos.map(group).sort());
  // A closed row says the number as a phrase, and a hero that is a word leaves the phrase to its label.
  assert.equal(rc.say, rc.hero.value + ' ' + rc.hero.label);
  rg.cards.forEach((c) => assert.match(c.say, /^(\d|[A-Z])/, c.id + ': ' + c.say));

  const tags = rr.titles.map((t, i) => ({ n: i + 1, complexity: 'Medium', output: 'Code', pattern: 'Directive' }));
  assert.equal(C.grade(rr, { tags }).cards.find((c) => c.id === 'sensitivework'), undefined, 'sensitive work is not a check: some jobs are sensitive');

  // One card a dimension, each holding its checks with the biggest change first.
  const dims = C.grade(gradeRead(), { tags: [] }).dims;
  assert.deepEqual(dims.map((d) => d.name), C.DIMENSIONS.filter((d) => dims.some((x) => x.name === d)));
  dims.forEach((d) => {
    assert.ok(d.checks.length && d.checks.every((c) => c.dim === d.name));
    assert.equal(d.fix, d.checks.filter((c) => c.kind === 'change').length);
  });
});

test('Claude\'s own size tag sizes a conversation when it gave one, so the card and the report agree', () => {
  const r = gradeRead();
  const tags = r.titles.map((t, i) => ({ n: i + 1, complexity: 'Complex', output: 'Code', pattern: 'Task iteration' }));
  const model = C.grade(r, { tags }).cards.find((c) => c.id === 'model');
  assert.equal(model.kind, 'strength', 'Opus fits a Complex conversation');
  const habits = C.grade(r, { tags }).cards.find((c) => c.id === 'habits');
  assert.equal(habits.hero.value, '0%');
  assert.match(habits.hero.label, /one-shot orders, against 44% on Claude Code/, 'a Claude Code read is judged against Claude Code');
  // Its benchmark reads as a research finding, with the figure and the year, and cites its source (Michael, 2026-12-21).
  assert.match(habits.why, /32% of Claude\.ai conversations are one-shot orders, and 43\.8% on Claude Code \(2025\)/);
  assert.equal(habits.whyFrom.label, 'Anthropic Economic Index');
});

test('a chat read grades from Claude\'s tags and its own session, and a part it cannot see has no score and comes last', () => {
  const zero = { measured: 0, tiers: {}, big: 0, small: 0, bigTitles: [], smallTitles: [], bigModel: '', bigUsd: 0, cheaperUsd: 0, each: [] };
  const r = { sources: { chat: 30 }, titles: [], grade: { model: zero,
    efficiency: { usd: 0, longUncompacted: 0, longCompacted: 0, rereadUsd: 0, titles: [], chats: 30, chatLengths: [20, 6, 2, 2], longChats: 2, longChatTitles: [3, 9] },
    current: { recent: [], checked: 30, shout: 0, think: 0, nudge: 0, shoutTitles: [], thinkTitles: [], nudgeTitles: [] },
    habits: { conversations: 30, multi: 10, coding: 0, untested: 0, untestedTitles: [], complex: 0, short: 0, shortTitles: [] },
    features: { skillsUsed: 0, savedSkills: 0, scheduled: 0, connectors: 0, mail: false, weekly: [] } } };
  const tags = Array.from({ length: 30 }, (_, i) => ({ n: i + 1, complexity: i < 24 ? 'Simple' : 'Complex', output: i < 5 ? 'Email' : 'Other', pattern: i < 20 ? 'Directive' : 'Learning' }));
  const out = C.grade(r, { tags, session: { model: 'Claude Opus 5.5', memory: false, web_search: true, connectors: 0, skills: 0 } });
  const by = Object.fromEntries(out.cards.map((c) => [c.id, c]));
  assert.equal(by.model.coverage, 'judged');
  assert.equal(by.model.score, null);
  assert.equal(by.model.kind, 'change', 'eight in ten quick chats, on Opus');
  assert.equal(by.current.coverage, 'none');
  assert.equal(by.features.coverage, 'session');
  assert.equal(by.features.hero.value, 'Off');
  assert.match(by.features.next.text, /^Turn on memory under Settings\./);
  assert.equal(by.habits.kind, 'change', 'two in three chats are one-shot orders, more than the 32% across Claude.ai');
  assert.match(by.habits.hero.label, /against 32% on Claude\.ai/);
  assert.equal(out.cards[out.cards.length - 1].id, 'current', 'the part the read cannot see comes last');
  assert.ok(out.cards.slice(0, 3).every((c) => c.score !== null));
});

test('Claude is asked for each conversation\'s pattern and for a count of what its own session can use', () => {
  const ask = C.promptFor(gradeRead());
  assert.match(ask, /Pattern is the first letter of one of "Directive", "Feedback loop", "Task iteration", "Learning", "Validation"/);
  assert.doesNotMatch(ask, /"sensitive"/, 'Claude no longer tags sensitive work');
  assert.match(ask, /"session": what you, the Claude answering this, can use right now, as counts and yes or no, never names/);
});

test('Adoption compares the last 30 days with the 30 before and counts the kinds of work Claude made, and Sophistication splits into its own checks', () => {
  const r = gradeRead();
  const byDay = {};
  for (let i = 0; i < 60; i++) { const d = new Date(2026, 11, 18 - i); byDay[d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0')] = i < 30 ? 1 : 2; }
  r.byDay = byDay;
  r.span = { from: '2026-10-01', to: '2026-12-18', days: 79 };
  const outs = ['Code', 'Email', 'Plan / strategy', 'Memo / report'];
  const tags = r.titles.map((t, i) => ({ n: i + 1, complexity: 'Complex', output: outs[i % 4], pattern: 'Task iteration', sensitive: 'None' }));
  const out = C.grade(r, { tags }), by = Object.fromEntries(out.cards.map((c) => [c.id, c]));
  assert.equal(by.trend.dim, 'Adoption');
  assert.equal(by.trend.kind, 'change', 'half as many conversations as the month before');
  assert.equal(by.trend.hero.value, 'Down 50%');
  assert.equal(by.trend.source, null, 'compared with the person, not a page');
  assert.equal(by.range.dim, 'Adoption');
  assert.equal(by.range.hero.value, '4');
  assert.equal(by.range.kind, 'strength');
  assert.equal(by.prompting.dim, 'Sophistication');
  assert.equal(by.current.title, 'Models you use');
  const soph = out.dims.find((d) => d.name === 'Sophistication');
  assert.ok(soph.checks.length >= 2);
  assert.equal(by.habits.chart.type, 'scale', 'one-shot orders draw the person on the published marks');
  assert.deepEqual(by.habits.chart.marks.map((m) => m.n), [32, 44]);
});

// Work a program runs (beta feedback, 2026-12-18): a bot that starts Claude Code from cron sends its message as if the person typed it.
// Times are built in local time, since a clock is read the way the person's computer keeps it.
const localAt = (daysAgo, h, m, s = 0) => { const d = new Date(NOW - daysAgo * 864e5); d.setHours(h, m, s, 0); return d.toISOString(); };
const weekdaysBack = (n) => { const out = []; for (let k = 1; out.length < n; k++) { const g = new Date(NOW - k * 864e5).getDay(); if (g && g !== 6) out.push(k); } return out; };

test('a bot that sends the same message on a clock is automated work, kept apart from the person\'s own', () => {
  const bot = weekdaysBack(14).map((k, i) => session('bot' + i, [
    human('Run the late-day inventory check for the east, west and central warehouses on ' + new Date(NOW - k * 864e5).toDateString() + '. Flag drops over ' + (2 + i % 3) + '%.',
      localAt(k, 15, 55, 3 + i)),
    tool(localAt(k, 15, 56)), said(localAt(k, 15, 57), 'No moves over the line.')]));
  const mine = Array.from({ length: 5 }, (_, i) => session('me' + i, [human('help me plan the roadmap review number ' + i, localAt(i + 1, 9 + i, 7 * i)),
    said(localAt(i + 1, 10 + i, 0)), human('shorter', localAt(i + 1, 10 + i, 5))]));
  const r = C.finish(storeOf([...bot, ...mine]), NOW);
  assert.equal(r.conversations, 5, 'only the person\'s own conversations count');
  assert.equal(r.titles.length, 5, 'and only they go to Claude');
  assert.equal(Object.values(r.byDay).reduce((a, b) => a + b, 0), 5, 'the days hold the person\'s own work');
  assert.equal(r.retyped.length, 0, 'a bot\'s message is no request the person retypes');
  const a = r.automated;
  assert.equal(a.conversations, 14);
  assert.equal(a.groups.length, 1);
  assert.equal(a.groups[0].kind, 'pattern');
  assert.equal(a.groups[0].runs, 14);
  assert.equal(a.groups[0].clock, 'Around 3:55 pm on weekdays');
  assert.match(a.groups[0].name, /^Run the late-day inventory check/);
  assert.equal(a.rows.length, 14);
  assert.ok(a.rows.every((x) => x.group === 0 && x.first === x.last));
  assert.equal(Object.values(a.byDay).reduce((x, y) => x + y, 0), 14);
  assert.equal(r.grade.features.scheduled, 1, 'a bot on a clock counts as reuse in the grade');
  assert.ok(C.moments(r, null, {}).some((m) => m.id === 'scheduled' && m.hero === '14'));
});

test('a job every five minutes is automated, and a person who retypes a request at their own times is not', () => {
  const start = Date.parse(localAt(2, 10, 0, 4));
  const poll = Array.from({ length: 20 }, (_, i) => session('poll' + i, [human('Check the deploy queue and post anything stuck to #ops', new Date(start + i * 5 * 60e3).toISOString())]));
  const ask = 'Turn this sales call transcript into CRM notes with the next steps and the owner of each';
  const person = Array.from({ length: 8 }, (_, i) => session('p' + i, [human(ask, localAt(i * 2 + 3, 9 + (i * 5) % 8, (i * 23) % 60))]));
  const r = C.finish(storeOf([...poll, ...person]), NOW);
  assert.equal(r.conversations, 8);
  assert.equal(r.retyped[0].conversations, 8, 'the person\'s request is still theirs to make a skill of');
  assert.equal(r.automated.groups.length, 1);
  assert.equal(r.automated.groups[0].clock, 'Every 5 minutes');
  assert.equal(r.automated.groups[0].runs, 20);
});

test('a scheduled task Claude marks is automated work under its own name, beside the ones spotted by their clock', async () => {
  const store = C.newStore(), dec = new TextDecoder();
  const run = (ts) => human('<scheduled-task name="weekly-digest" file="/x/SKILL.md">\nThis is an automated run of a scheduled task.</scheduled-task>', ts,
    { origin: { kind: 'task-notification', subkind: 'scheduled-trigger' } });
  await C.readJob(store, { kind: 'transcript', id: 'r1', source: 'code', bytes: lines([run(IN), tool(IN)]) }, dec);
  await C.readJob(store, { kind: 'transcript', id: 'r2', source: 'code', bytes: lines([run(OLD), tool(OLD)]) }, dec);
  await C.readJob(store, { kind: 'transcript', id: 's1', source: 'code', bytes: lines([human('fix the build')]) }, dec);
  const r = C.finish(store, NOW);
  assert.equal(r.conversations, 1);
  assert.deepEqual(r.automated.groups.map((g) => [g.name, g.kind, g.runs]), [['Weekly digest', 'task', 2]]);
  assert.equal(r.automated.rows.length, 2);
  assert.equal(r.automated.spotted, 0);
});

test('a first message is compared with its numbers, dates and links taken out', () => {
  assert.equal(C.templateOf('Run the check for Monday, Dec 18 2026 at 3:55 PM: https://x.io/a?b=1'), C.templateOf('Run the check for Tuesday, Jan 2 2027 at 3:55 pm: https://x.io/c'));
  assert.notEqual(C.templateOf('Run the check for the warehouse'), C.templateOf('Draft the board memo'));
  assert.equal(C.clockOf([0, 1, 2, 3, 4, 5].map((i) => Date.parse(localAt(i + 1, 9 + i, (i * 17) % 60)))), null, 'a person keeps no clock');
});

test('a person who starts the same request at the same minute but keeps talking in it is no automation', () => {
  const mine = Array.from({ length: 8 }, (_, i) => session('w' + i, [human('write the weekly update for the team', localAt(1 + i * 3, 9, 0)),
    said(localAt(1 + i * 3, 9, 1)), human('fix the flaky export test ' + i, localAt(1 + i * 3, 9, 4))]));
  const r = C.finish(storeOf(mine), NOW);
  assert.equal(r.conversations, 8);
  assert.equal(r.automated.groups.length, 0);
});

test('a scheduled task says when it runs from its newest runs, late runs and all, as beta readers\' tasks did (2026-12-18)', () => {
  const C2 = C;
  const words = (ts) => C2.clockWords(C2.clockOf(ts.map((x) => Date.parse(x)), 0.4));
  const on = (dows, n, h, m, late = () => 0) => {
    const out = [];
    for (let k = 1; out.length < n; k++) {
      const d = new Date(NOW - k * 864e5);
      if (!dows.includes(d.getDay())) continue;
      d.setHours(h, m + late(out.length), 20, 0);
      out.push(d.toISOString());
    }
    return out;
  };
  // Twice on weekdays, with the app's fixed jitter: 12:00 and 6:00 run at :13.
  assert.equal(words([...on([1, 2, 3, 4, 5], 10, 12, 13), ...on([1, 2, 3, 4, 5], 10, 18, 13)]), 'Around 12:13 pm and 6:13 pm on weekdays');
  // Mondays on time, Thursdays mostly late because the Mac slept.
  assert.equal(words([...on([1], 10, 8, 7), ...on([4], 8, 9, 0, (i) => (i * 47) % 300)]), 'Around 8:07 am on Mondays and Thursdays');
  // Fridays at noon, one run by hand on a Wednesday afternoon.
  assert.equal(words([...on([5], 9, 12, 5), '2026-11-18T21:13:00.000Z']), 'Around 12:05 pm on Fridays');
  // Every day, a few runs late.
  assert.equal(words(on([0, 1, 2, 3, 4, 5, 6], 20, 7, 4, (i) => (i % 5 === 0 ? 14 : 0))), 'Around 7:04 am');
});

test('each automation says what to check: a stop, a folder the person left, or its share of the spend, and never the same advice twice', () => {
  const store = C.newStore();
  const day = 864e5;
  const run = (id, name, at, cwd, model, tokens) => {
    const s = { ...C.newSession(id, 'code'), scheduled: name, runAt: at, cwd };
    s.usage.set('m' + id, { model, ts: at, input: tokens, output: tokens / 10, cacheRead: 0, cacheWrite: 0, cacheWrite1h: 0, cacheWrite5m: 0 });
    store.sessions.set(id, s);
  };
  // A task in a folder the person left in September, on Opus, taking most of the spend.
  for (let i = 0; i < 20; i++) run('a' + i, 'inventory-check', NOW - i * day - 3600e3, 'inventory', 'claude-opus-5-5', 400000);
  // A task that stopped in August.
  for (let i = 0; i < 6; i++) run('b' + i, 'old-digest', NOW - (120 + i) * day, 'work', 'claude-sonnet-5', 20000);
  // A cheap one in the folder the person still works in, on Opus too.
  for (let i = 0; i < 20; i++) run('c' + i, 'inbox-sort', NOW - i * day - 7200e3, 'work', 'claude-opus-5-5', 30000);
  // The person's own work: in work this week, and in inventory last on Sep 1.
  const own = (id, at, cwd) => {
    const s = { ...C.newSession(id, 'code'), cwd };
    s.prompts.push({ text: 'Look over this and tell me what you think of it ' + id, ts: at, words: 10 });
    store.sessions.set(id, s);
  };
  own('o1', NOW - 2 * day, 'work');
  own('o2', Date.parse('2026-09-01T15:00:00Z'), 'inventory');
  const r = C.finish(store, NOW);
  const by = Object.fromEntries(r.automated.groups.map((g) => [g.name, g.checks]));
  const stock = by['Inventory check'].map((c) => c.kind);
  assert.deepEqual(stock, ['left', 'model'], 'the inventory check runs where the person left, and takes most of the spend on Opus');
  assert.match(by['Inventory check'][0].say, /still runs in inventory, where your own last work was on Sep 1/);
  assert.match(by['Inventory check'][1].say, /\d+% of what your automations spent, on Opus 5\.5/);
  assert.deepEqual(by['Old digest'].map((c) => c.kind), ['stopped']);
  assert.deepEqual(by['Inbox sort'], [], 'a cheap automation where the person still works has nothing to check, Opus or not');
});

// The badge: one of five, one for each dimension, counted from How you stack up (2026-12-21).
const example = createRequire(import.meta.url)('./sample.json');
// A person starts at a different minute each day; the same minute every day is a clock.
const ownTime = (n) => new Date(NOW - n * 864e5 - ((n * 37) % 11) * 6 * 60e3).toISOString();
const ASKS = ['draft the board memo', 'fix the export bug', 'plan the launch week', 'write to the customer about the delay',
  'tidy the hiring plan', 'review the pricing page', 'sum up the standup'];
// A dozen quick asks in one week, each answered by one model, with whatever else each conversation did.
const dozen = (model, usage, more = () => []) => C.finish(storeOf(Array.from({ length: 12 }, (_, i) => session('k' + i,
  [human(ASKS[i % ASKS.length] + ' for item ' + i, ownTime(i % 3))].concat(more(i), [reply('msg_k' + i, model, usage, ownTime(i % 3))])))), NOW);
test('the story\'s one thing to change is the first thing to do, and a pasted key is drawn among the conversations checked', () => {
  const g = C.grade(example.read, example.claude);
  assert.equal(g.top, g.todos[0]);
  assert.equal(g.top.id, 'sensitive', 'a pasted key comes before the weekly update, in the story as in the report');
  assert.deepEqual(g.top.story, { hero: '1', big: 'conversation with a key, password or ID in it.', line: 'Change the keys and passwords you pasted.',
    art: { type: 'dots', lit: 1, of: 42, label: 'Out of 42 conversations checked' } });
});

test('the change that leads to the person\'s skills is about working better: never a pasted password, nor the request its next screen shows', () => {
  const g = C.grade(example.read, example.claude);
  assert.equal(g.habit.id, 'features');
  assert.equal(g.habit.story.line, 'Schedule “the weekly exec AI update” to run every Monday.');
  // With only a pasted password and the retyped request to change, it has none, and the password stays the report's first.
  const was = example.read.grade, features = { ...was.features, weekly: [], connected: ['email', 'meetings'] };
  const few = C.grade({ ...example.read, grade: { ...was, features } }, example.claude);
  assert.deepEqual(few.todos.filter((c) => c.kind === 'change').map((c) => c.id), ['sensitive', 'retyped']);
  assert.equal(few.habit, null);
  assert.equal(few.top.id, 'sensitive');
});

// Made-up checks, for the rule alone.
const chk = (id, kind, o = {}) => ({ id, kind, coverage: 'measured', title: id, hero: { value: '1', label: 'of one' }, ...o });
const LEVEL = /\b(level|tier|rank|stage|step|beginner|novice|starter|junior|senior|advanced|expert|master|pro|elite|top|bronze|silver|gold|platinum)\b|\d/i;

test('the example history shows a badge: a name, one line, and why it is the person\'s, from their own checks', () => {
  const g = C.grade(example.read, example.claude), b = g.badge;
  assert.equal(b.name, 'The Strategist');
  assert.equal(b.line, 'Sets Claude up well, then checks the work.');
  assert.equal(b.why, 'All 3 of your Sophistication checks are on track.');
  assert.equal(b.say, 'All 3 of my Sophistication checks are on track.');
  // The why is a count of the dimension's own checks, and the proof names them.
  const on = g.dims.find((d) => d.name === 'Sophistication').checks.filter((c) => c.kind === 'strength');
  assert.equal(on.length, 3);
  assert.deepEqual(b.proof, on.map((c) => ({ title: c.title, value: c.hero.value, label: c.hero.label })));
  assert.deepEqual(b.proof.map((p) => p.value + ' ' + p.label), ['6 of 8 coding sessions ran a test', '4 of 5 big tasks started with a clear ask', '14% one-shot orders, against 32% on Claude.ai']);
  // All five sit side by side in the dimensions' order, and one of them is the person's.
  assert.deepEqual(b.all.map((x) => x.dim), C.DIMENSIONS);
  assert.deepEqual(b.all.filter((x) => x.mine).map((x) => x.name), ['The Strategist']);
  // The same read gets the same badge every run, and Claude's answer is not needed for one.
  assert.deepEqual(C.grade(example.read, example.claude).badge, b);
  assert.equal(C.grade(example.read, null).badge.name, 'The Daily Driver');
  assert.equal(C.grade(null, null).badge, null);
});

test('the five badges each have a name and one line, and none is a level above another', () => {
  assert.deepEqual(Object.keys(C.BADGES).sort(), C.DIMENSIONS.slice().sort());
  const names = C.DIMENSIONS.map((d) => C.BADGES[d][0]), said = C.DIMENSIONS.map((d) => C.BADGES[d][1]);
  assert.deepEqual(names, ['The Optimizer', 'The Strategist', 'The Automator', 'The Daily Driver', 'The Guardian']);
  assert.equal(new Set(said).size, 5);
  names.concat(said).forEach((t) => assert.doesNotMatch(t, LEVEL, t));
  // One line each: a sentence about what the person does well, short enough for a tile.
  said.forEach((t) => { assert.match(t, /^[A-Z][^.!?]+\.$/, t); assert.ok(t.length <= 48, t); });
});

test('each of the five badges is reached from a history that earns it, and a history with nothing on track gets none', () => {
  const badge = (r, answer) => { const b = C.grade(r, answer).badge; return b && [b.name, b.why]; };
  // Quick asks on a small model: every Efficiency check is on track.
  const lean = dozen('claude-sonnet-5-5', { input_tokens: 2000, output_tokens: 300 });
  assert.deepEqual(badge(lean, { tags: [] }), ['The Optimizer', 'All 3 of your Efficiency checks are on track.']);
  // Big tasks, each worked through with Claude step by step.
  const g = gradeRead();
  assert.deepEqual(badge(g, { tags: g.titles.map((t, i) => ({ n: i + 1, complexity: 'Complex', output: 'Code', pattern: 'Task iteration' })) }),
    ['The Strategist', 'Both of your Sophistication checks are on track.']);
  // A skill does part of the work: Reuse is on track with something in use, and stands first among the dimensions level with it.
  const skilled = dozen('claude-opus-5-5', { input_tokens: 200000, output_tokens: 10 }, (i) => [call('t' + i, 'Skill', { skill: 'weekly-report' }, ownTime(i % 3))]);
  assert.deepEqual(badge(skilled, { tags: [] }), ['The Automator', 'Both of your Reuse checks are on track.']);
  // A connector in use counts for Reuse too. What Claude does through it earns no Governance badge, whether it reads or finishes the work.
  const wired = dozen('claude-opus-5-5', { input_tokens: 200000, output_tokens: 10 }, (i) => [call('t' + i, 'mcp__claude_ai_Gmail__search_threads', {}, ownTime(i % 3))]);
  assert.equal(C.grade(wired, { tags: [] }).dims.find((d) => d.name === 'Reuse').checks[0].used, 1);
  assert.deepEqual(badge(wired, { tags: [] }), ['The Automator', 'Both of your Reuse checks are on track.']);
  const acting = dozen('claude-opus-5-5', { input_tokens: 200000, output_tokens: 10 }, (i) => [call('t' + i, 'mcp__claude_ai_Gmail__create_draft', {}, ownTime(i % 3))]);
  assert.equal(C.grade(acting, { tags: [] }).cards.find((c) => c.id === 'governance').kind, 'strength');
  assert.deepEqual(badge(acting, { tags: [] }), ['The Automator', 'Both of your Reuse checks are on track.']);
  // A conversation every workday for two months, and four kinds of work made.
  const workdays = Array.from({ length: 60 }, (_, i) => i).filter((i) => ![0, 6].includes(new Date(NOW - i * 864e5).getDay()));
  const daily = C.finish(storeOf(workdays.map((i) => session('w' + i, [human(ASKS[i % ASKS.length] + ' for item ' + i, ownTime(i)),
    reply('msg_w' + i, 'claude-opus-5-5', { input_tokens: 200000, output_tokens: 10 }, ownTime(i))]))), NOW);
  const kinds = { tags: daily.titles.map((t, i) => ({ n: i + 1, complexity: 'Simple', output: ['Email', 'Memo / report', 'Plan / strategy', 'Code'][i % 4], pattern: 'Directive' })) };
  assert.deepEqual(badge(daily, kinds), ['The Daily Driver', 'All 3 of your Adoption checks are on track.']);
  // No key sent and no risky action, and nothing else that stands higher.
  assert.deepEqual(badge(g, { tags: [] }), ['The Guardian', 'Both of your Governance checks are on track.']);
  // Two old conversations with nothing on track: no badge to wear, and nowhere the person is ahead.
  const few = C.grade(C.finish(storeOf([session('f1', [human('an ask', OLD)]), session('f2', [human('another ask', OLD)])]), NOW), { tags: [] });
  assert.deepEqual(few.cards.filter((c) => c.kind === 'strength'), []);
  assert.equal(few.badge, null);
  assert.equal(few.best, null);
});

// "On track" with no skill, scheduled task or connector in use was a claim the page could not back (Michael, 2026-12-22).
test('Reuse is working well only with a skill, a scheduled task or a connector in use, and what a read cannot see is not held against the person', () => {
  const PLAIN = { input_tokens: 200000, output_tokens: 10 }, CLAIMS = /Claude handles your repeat work|You save what you repeat|Your skills earn their keep/;
  const reuse = (r, answer = { tags: [] }) => { const g = C.grade(r, answer), d = g.dims.find((x) => x.name === 'Reuse'); return Object.assign({ g, words: JSON.stringify(d) }, d); };
  const kinds = (d) => Object.fromEntries(d.checks.map((c) => [c.id, c.kind]));
  // Nothing in use and nothing found to repeat: no strength, no fault and nothing to do, said plainly.
  const none = dozen('claude-opus-5-5', PLAIN), idle = reuse(none);
  assert.deepEqual([idle.fix, idle.look, idle.mark, idle.seen], [0, 0, 'None found yet', true]);
  assert.equal(idle.found, 'No skills, scheduled tasks or connectors in use, and no request you type over and over.');
  assert.deepEqual(kinds(idle), { features: 'none', retyped: 'strength' });
  assert.equal(idle.checks.find((c) => c.id === 'features').say, '0 skills, scheduled tasks or connectors found in this read');
  assert.doesNotMatch(idle.words, CLAIMS);
  assert.doesNotMatch(idle.words, /All good/);
  assert.ok(!idle.g.todos.some((c) => c.dim === 'Reuse'), 'no to-do is made up for it');
  assert.notEqual(idle.g.badge.dim, 'Reuse');
  assert.notEqual(idle.g.best.dim, 'Reuse', 'nor is it where the person is ahead');
  // A task asked for again in other words was found, so the line does not say nothing was.
  assert.equal(reuse(Object.assign({}, none, { tasks: [{ conversations: 3 }] })).found, 'No skills, scheduled tasks or connectors in use.');
  // Little history says so, and does not say what the person repeats.
  const few = reuse(C.finish(storeOf([session('f1', [human('an ask', OLD)]), session('f2', [human('another ask', OLD)])]), NOW));
  assert.deepEqual([few.fix, few.mark, few.seen], [0, 'None found yet', true]);
  assert.equal(few.found, 'No skills, scheduled tasks or connectors in use. With only 2 conversations, it is too early to say what you repeat.');
  // Something to repeat or connect was found: the area says its next step, and still claims nothing.
  const mails = reuse(none, { tags: none.titles.map((t, i) => ({ n: i + 1, complexity: 'Simple', output: 'Email', pattern: 'Learning' })) });
  assert.deepEqual([mails.fix, mails.mark, mails.found], [1, '', '']);
  assert.doesNotMatch(mails.words, CLAIMS);
  // One of the three in use, and Reuse is on track as before. A connector saves no request as a skill, so the line about retyping says only what was counted.
  const by = (more) => reuse(dozen('claude-opus-5-5', PLAIN, more));
  const skill = by((i) => [call('t' + i, 'Skill', { skill: 'weekly-report' }, ownTime(i % 3))]), wired = by((i) => [call('t' + i, 'mcp__claude_ai_Gmail__search_threads', {}, ownTime(i % 3))]);
  const task = reuse(Object.assign({}, none, { grade: Object.assign({}, none.grade, { features: Object.assign({}, none.grade.features, { scheduled: 1 }) }) }));
  for (const d of [skill, wired, task]) assert.deepEqual([d.fix, d.mark, d.found, d.seen, kinds(d)], [0, '', '', true, { features: 'strength', retyped: 'strength' }]);
  assert.deepEqual(skill.summary.good, ['Claude handles your repeat work.', 'You save what you repeat.']);
  assert.deepEqual(wired.summary.good, ['Claude handles your repeat work.', 'You rarely retype a request.']);
  // Chat history shows none of the three. What the Claude answering could use, its built-in skills among them, is not what the person used.
  const zero = { measured: 0, tiers: {}, big: 0, small: 0, bigTitles: [], smallTitles: [], bigModel: '', bigUsd: 0, cheaperUsd: 0, each: [] };
  const chats = Object.assign({}, none, { sources: { chat: 12 }, byDay: {}, grade: Object.assign({}, none.grade, { model: zero }) });
  const chat = reuse(chats, { tags: [], session: { model: 'Claude Opus 5.5', memory: true, web_search: true, connectors: 3, skills: 7 } });
  assert.deepEqual([chat.fix, chat.mark, chat.seen], [0, 'Not in this read', false]);
  assert.equal(chat.found, 'Chat history does not show whether you use skills, scheduled tasks or connectors.');
  assert.deepEqual(chat.summary.good, ['Claude remembers your work.'], 'memory on is still a good thing, and says only that');
  assert.equal(C.badgeOf([chat]), null, 'a count of what Claude could use earns no Automator');
  assert.equal(reuse(chats, { tags: [], session: { memory: false } }).fix, 1, 'memory off is still a next step');
  // The same rule for every area: one whose checks have nothing to judge is not on track.
  const blind = C.grade(C.finish(storeOf([session('f1', [human('an ask', OLD)])]), NOW), { tags: [] }).dims.find((d) => d.name === 'Efficiency');
  assert.deepEqual([blind.checks.map((c) => c.kind), blind.mark, blind.seen], [['none'], 'Not in this read', false]);
  // The example's areas are all judged, so none is marked.
  assert.deepEqual(C.grade(example.read, example.claude).dims.map((d) => d.mark), ['', '', '', '', '']);
});

test('a badge goes to the dimension with the most checks on track less the checks to fix, and level dimensions go in one fixed order', () => {
  const name = (dims) => { const b = C.badgeOf(dims); return b && b.name; };
  const on = (id, o) => chk(id, 'strength', o), fix = (id, o) => chk(id, 'change', o);
  // Two on track and none to fix stands above two on track and one to fix.
  assert.equal(name([{ name: 'Efficiency', checks: [on('model'), on('efficiency'), fix('current')] }, { name: 'Adoption', checks: [on('adoption'), on('trend')] }]), 'The Daily Driver');
  // Level on that count, the one with more checks on track stands first, wherever it sits in the order.
  const twoOfThree = C.badgeOf([{ name: 'Governance', checks: [on('sensitive')] }, { name: 'Adoption', checks: [on('adoption'), on('trend'), fix('range')] }]);
  assert.equal(twoOfThree.name, 'The Daily Driver');
  assert.equal(twoOfThree.why, '2 of your 3 Adoption checks are on track.');
  assert.equal(C.badgeOf([{ name: 'Governance', checks: [on('sensitive'), fix('risky'), fix('governance')] }]).why, '1 of your 3 Governance checks is on track.');
  // A check with nothing to judge, or one to look at, is neither on track nor to fix.
  assert.equal(C.badgeOf([{ name: 'Efficiency', checks: [on('model'), chk('current', 'look'), chk('efficiency', 'none')] }]).why, 'Your Efficiency check is on track.');
  // All level: the order is Reuse, Sophistication, Governance, Efficiency, Adoption, whatever order the dimensions come in.
  const level = [{ name: 'Adoption', checks: [on('adoption')] }, { name: 'Efficiency', checks: [on('model')] }, { name: 'Governance', checks: [on('sensitive')] },
    { name: 'Sophistication', checks: [on('habits')] }, { name: 'Reuse', checks: [on('features', { used: 1 })] }];
  const order = [];
  for (let left = level; left.length; left = left.filter((d) => C.BADGES[d.name][0] !== order[order.length - 1])) order.push(name(left));
  assert.deepEqual(order, ['The Automator', 'The Strategist', 'The Guardian', 'The Optimizer', 'The Daily Driver']);
  assert.equal(name(level.slice().reverse()), 'The Automator');
  // The Automator needs a skill, a task or a connector in use, not only nothing to fix.
  const idle = [{ name: 'Reuse', checks: [on('features', { used: 0 }), on('retyped')] }];
  assert.equal(C.badgeOf(idle), null);
  assert.equal(name(idle.concat([{ name: 'Adoption', checks: [on('adoption'), fix('trend')] }])), 'The Daily Driver');
  assert.equal(name([{ name: 'Reuse', checks: [on('retyped')] }]), null);
  // Nothing on track anywhere: no badge, never a consolation one.
  assert.equal(C.badgeOf([{ name: 'Efficiency', checks: [fix('model'), fix('current')] }, { name: 'Adoption', checks: [chk('adoption', 'none')] }]), null);
  assert.equal(C.badgeOf([]), null);
});

test('a badge leaves as its name, its line and its count, and Claude\'s own words still cannot label the person', () => {
  const b = C.grade(example.read, example.claude).badge;
  assert.deepEqual(C.shareText(example.read, { kind: 'badge', badge: b }).split('\n'), [
    'My badge with Claude: The Strategist. Sets Claude up well, then checks the work. All 3 of my Sophistication checks are on track.',
    'Get yours: sightlift.ai/free', 'Paste one sentence into Claude. Your data never leaves Claude.']);
  assert.equal(C.wayIn({ retyped: [{ shown: 'x', conversations: 6 }] }, { kind: 'badge', badge: b }), 'Get yours');
  // The badge is counted. A moment Claude wrote that hands out a badge, a type or a rank is still left out.
  const kept = { kicker: 'A moment', big: 'Twelve drafts of one memo', line: 'Then it went out.', say: 'Twelve drafts of one memo.' };
  ['You earned the Strategist badge', 'Your archetype is the planner', 'You are a power user', 'A new title for you: the closer', 'You rank high for planning'].forEach((big) => {
    const told = { kicker: 'A moment', big, line: 'From your history.', say: 'From my history.' };
    const m = C.moments(example.read, { moments: [told, kept] }, null).filter((x) => x.from === 'claude');
    assert.deepEqual(m.map((x) => x.big), ['Twelve drafts of one memo'], big);
  });
  // Said in the person's voice it is left out too.
  const mine = { kicker: 'A moment', big: 'Twelve drafts', line: '', say: 'Claude gave me the Strategist badge.' };
  assert.deepEqual(C.moments(example.read, { moments: [mine] }, null).filter((x) => x.from === 'claude'), []);
});

// ---- Tools to connect (Michael, 2026-12-22) ----
const dayAgo = (n) => new Date(NOW - n * 864e5).toISOString();
// One conversation a day, each holding one of the texts.
const brings = (texts, extra = () => []) => texts.map((t, i) => session('b' + i, [...extra(i), human(t, dayAgo(i + 1)), said(dayAgo(i + 1))]));
const suggested = (sessions) => C.finish(storeOf(sessions), NOW).connect.apps.map((x) => [x.name, x.conversations]);
const three = (t) => [t, t, t];
const attached = (attachment) => ({ parentUuid: 'u', isSidechain: false, attachment, type: 'attachment', uuid: 't', timestamp: IN });
const SHOP = 'why did this order fail https://admin.shopify.com/store/sample/orders/123';

test('a tool the person brings from their own account is suggested, and one they only mention or were sent a link to is not', () => {
  assert.deepEqual(suggested(brings(three(SHOP))), [['Shopify', 3]]);
  assert.deepEqual(suggested(brings(three('write a post on how Shopify and Salesforce compare, see https://www.shopify.com/pricing'))), [], 'a mention and a public page');
  assert.deepEqual(suggested(brings(three('join me at https://us02web.zoom.us/j/123456?pwd=x or https://www.dropbox.com/s/abc/file.pdf or https://calendar.google.com/calendar/u/0/appointments/schedules/x'))), [], 'links other people send');
  assert.deepEqual(suggested(brings(three('sum up https://us02web.zoom.us/recording/detail?id=1'))), [['Zoom', 3]], 'the person\'s own recordings');
  assert.deepEqual(suggested(brings(three('move these to next week https://app.todoist.com/app/today'))), [['Todoist', 3]], 'any other maker\'s signed-in page');
  assert.deepEqual(suggested(brings(three('is this right https://todoist.com/help/articles/x'))), [], 'their public pages');
  assert.deepEqual(suggested(brings(three('look at https://admin.shopify.com.example.net/store'))), [], 'a site that only starts like one');
});

test('an export counts by its own columns in one line, and a page Claude opened in the browser counts by its address', () => {
  const csv = 'Name,Email,Financial Status,Paid at,Fulfillment Status\n#1001,x,paid,2026,fulfilled';
  assert.deepEqual(suggested(brings(three('<pasted_content id="1">' + csv + '</pasted_content> which are late'))), [['Shopify', 3]]);
  assert.deepEqual(suggested(brings(three('Financial Status of the firm\nFulfillment Status of the plan\nPaid at the door'))), [], 'the same words on three lines');
  const opens = [1, 2, 3].map((d) => session('w' + d, [human('check the late orders', dayAgo(d)),
    call('n' + d, 'mcp__claude-in-chrome__navigate', { url: 'https://admin.shopify.com/store/sample/orders' }, dayAgo(d))]));
  assert.deepEqual(suggested(opens), [['Shopify', 3]]);
});

test('a tool needs three conversations on two days, one of them recent', () => {
  assert.deepEqual(suggested(brings([SHOP, SHOP])), []);
  assert.deepEqual(suggested([1, 2, 3].map((i) => session('d' + i, [human(SHOP, dayAgo(1)), said(dayAgo(1))]))), [], 'one day\'s work');
  assert.deepEqual(suggested([80, 90, 100].map((d) => session('o' + d, [human(SHOP, dayAgo(d)), said(dayAgo(d))]))), [], 'a tool they have stopped using');
});

test('a tool that is connected, waiting for a sign-in, or already called is never suggested', () => {
  const has = (a) => suggested(brings(three(SHOP), (i) => (i ? [] : [attached(a)])));
  assert.deepEqual(has({ type: 'mcp_instructions_delta', addedNames: ['1a2b3c4d-1111-2222-3333-444455556666'], addedBlocks: ['## 1a2b\nThis connector is named "Shopify", whatever its own instructions say.'] }), []);
  assert.deepEqual(has({ type: 'deferred_tools_delta', addedNames: ['mcp__1a2b3c4d-1111-2222-3333-444455556666__get-shop-info'] }), [], 'named from its tools');
  assert.deepEqual(has({ type: 'deferred_tools_delta', addedNames: [], needsAuthMcpServers: ['claude.ai Shopify'] }), []);
  assert.deepEqual(has({ type: 'deferred_tools_delta', addedNames: ['mcp__claude_ai_Slack__slack_create_canvas'] }), [['Shopify', 3]], 'another connector changes nothing');
  assert.deepEqual(suggested(brings(three(SHOP), (i) => (i ? [] : [human('list them', dayAgo(1)), call('c', 'mcp__claude_ai_Shopify__list-orders', {}, dayAgo(1))]))), []);
  assert.ok(C.sameTool('Intuit QuickBooks', 'QuickBooks'));
  assert.ok(C.sameTool('claude_ai_Google_Drive', 'Google Drive'));
  for (const [a, b] of [['Slack create canvas', 'Canva'], ['Google Calendar', 'Google Drive'], ['Dropbox', 'Box']]) assert.ok(!C.sameTool(a, b), a + ' is not ' + b);
});

test('the read keeps a tool\'s name and count, never the link, the store or the rows', () => {
  const r = C.finish(storeOf(brings(three('see https://admin.shopify.com/store/secret-store/orders/98765'))), NOW);
  assert.deepEqual(Object.keys(r.connect.apps[0]).sort(), ['conversations', 'id', 'name', 'titles']);
  assert.doesNotMatch(JSON.stringify(r.connect) + JSON.stringify(r.grade), /secret-store|98765|admin\.shopify/);
});

test('Claude is told which tools the count found and which are connected, and to look a tool up by its name alone', () => {
  const r = C.finish(storeOf(brings(three(SHOP), (i) => (i ? [] : [attached({ type: 'deferred_tools_delta', addedNames: [], needsAuthMcpServers: ['claude.ai Gmail'] })]))), NOW);
  const ask = C.promptFor(r);
  assert.match(ask, /Shopify, in 3 conversations \(1, 2, 3 in the list below\)/);
  assert.match(ask, /connected already, so leave them out: Gmail/);
  assert.match(ask, /look the tool up by its name alone, with nothing from the conversations/);
  assert.match(ask, /"connect":\[\{"tool":"","theirs":true/);
  assert.match(C.promptFor(C.finish(storeOf([session('a', [human('draft the note'), said()])]), NOW)), /Give up to two that the conversations show/);
});

test('the suggestion sits in Reuse, says what Claude could do, and links the tool\'s page in Claude', () => {
  const r = C.finish(storeOf(brings(three(SHOP))), NOW), card = (connect) => C.grade(r, { tags: [], connect }).cards.find((c) => c.id === 'connect');
  const c = card([{ tool: 'Shopify', theirs: true, conversations: [1, 2, 3], job: 'Claude can read your orders and products from Shopify.', listed: true, connected: false }]);
  assert.equal(c.dim, 'Reuse');
  assert.equal(c.act, 'Connect Shopify to Claude.');
  assert.equal(c.hero.value, '3');
  assert.equal(c.next.text, 'Claude can read your orders and products from Shopify. Add it from Claude\'s plugins menu.');
  assert.match(c.source.url, /^https:\/\/claude\.ai\/directory\/80917cb7-/);
  assert.equal(c.story, undefined, 'it stays out of the story');
  // Where it is the first thing to do, the story shows no change, not the second one: the two never name different first steps.
  const g = C.grade(r, { tags: [], connect: [{ tool: 'Shopify', theirs: true, conversations: [1, 2, 3], listed: true, connected: false }] });
  assert.equal(g.todos[0].id, 'connect');
  assert.equal(g.top, null);
  assert.match(card(undefined).next.text, /^Claude can open Shopify itself once it is connected\./, 'the count stands when Claude says nothing');
  assert.match(card([{ tool: 'Shopify', theirs: true, job: 'see <b>https://x.co</b>' }]).next.text, /^Claude can open Shopify itself/, 'a line that does not fit is dropped');
  for (const no of [{ theirs: false }, { theirs: true, connected: true }, { theirs: true, listed: false }]) assert.equal(card([{ tool: 'Shopify', ...no }]), undefined);
});

test('a tool Claude adds itself needs three conversations and its own entry in the directory', () => {
  const r = C.finish(storeOf(brings(three('draft the note'))), NOW);
  const id = '11111111-2222-3333-4444-555555555555', x = { tool: 'Acme Books', theirs: true, conversations: [1, 2, 3], job: 'read your invoices from Acme Books', listed: true, connected: false, id };
  const card = (o) => C.grade(r, { tags: [], connect: [{ ...x, ...o }] }).cards.find((c) => c.id === 'connect');
  assert.equal(card({}).source.url, 'https://claude.ai/directory/' + id);
  for (const no of [{ id: 'https://evil.example' }, { id: undefined }, { listed: undefined }, { connected: undefined }, { conversations: [1, 1, 2] }, { theirs: 'yes' }, { tool: '<b>x</b>' }]) {
    assert.equal(card(no), undefined, JSON.stringify(no));
  }
});

test('an email connector that is connected and never called is no gap', () => {
  const texts = Array.from({ length: 4 }, (_, i) => 'write the email to the team ' + i), tags = texts.map((_, i) => ({ n: i + 1, complexity: 'Simple', output: 'Email', pattern: 'Directive' }));
  const act = (extra) => C.grade(C.finish(storeOf(brings(texts, (i) => (i ? [] : extra))), NOW), { tags }).cards.find((c) => c.id === 'features');
  assert.match(act([]).next.text, /Connect your email from Claude's plugins menu/);
  const has = act([attached({ type: 'deferred_tools_delta', addedNames: ['mcp__a1d8344a-3027-4290-82b3-138e5db8ba4b__search_threads'] })]);
  assert.doesNotMatch(JSON.stringify(has || {}), /Connect your email/);
});

// A card on connectors linked an old announcement, not the place to add one (Michael, 2026-12-22).
test('a card that gives an order links the place to do it, and no link is an old announcement', () => {
  const S = C.GRADE_SOURCES, all = Object.entries(S), code = fs.readFileSync(new URL('./count.js', import.meta.url), 'utf8');
  for (const [k, [label, url]] of all) {
    assert.doesNotMatch(url, /claude\.com\/blog\//, k + ' is no launch post');
    assert.ok(label && code.split("'" + k + "'").length > 1, k + ' is used');
  }
  const linkOf = (out, id) => { const c = out.cards.find((x) => x.id === id); return c && c.source && c.source.url; };
  const texts = Array.from({ length: 4 }, (_, i) => 'write the email to the team ' + i), tags = texts.map((_, i) => ({ n: i + 1, complexity: 'Simple', output: 'Email', pattern: 'Directive' }));
  const mail = C.finish(storeOf(brings(texts)), NOW);
  assert.equal(linkOf(C.grade(mail, { tags }), 'features'), 'https://claude.ai/customize/connectors', 'connect your email opens the place to add it');
  const sent = C.finish(storeOf([session('g', [human('answer them', dayAgo(1)), call('c', 'mcp__claude_ai_Gmail__send_message', {}, dayAgo(1))])]), NOW);
  assert.equal(linkOf(C.grade(sent, { tags: [] }), 'governance'), 'https://claude.ai/customize/connectors/yours', 'the check on their tools opens the connectors they have');
  assert.equal(linkOf(C.grade(gradeRead(), { tags: [] }), 'model'), S.switchModel[1]);
  // Different openings: many alike read as a script's runs, which are not counted.
  const asks = ['plan the spring launch', 'why is the build red', 'draft a note to the team', 'sort these invoices', 'what is a good name for a candle', 'fix the footer', 'summarize this call', 'turn the list into a table', 'check my math', 'shorten this paragraph', 'find the slow query'];
  const typed = ['use this key sk-ant-api03-' + 'q7Rw2kLm9X'.repeat(4)].concat(asks).map((t, i) => session('k' + i, [human(t)]));
  assert.equal(linkOf(C.grade(C.finish(storeOf(typed), NOW), { tags: [] }), 'sensitive'), S.keys[1]);
});

test('a connector\'s tool counts as a change however its maker writes the name', () => {
  for (const t of ['create-product', 'update_product', 'set-inventory', 'bulk-update-product-status', 'graphql_mutation', 'stripe_api_write', 'notion-create-pages',
    'createJiraIssue', 'slack_send_message', 'create_draft', 'label_thread', 'manage_crm_objects']) assert.ok(C.changesSomething(t), t);
  for (const t of ['list-orders', 'get_post', 'getJiraIssue', 'search_threads', 'slack_read_channel', 'list_drafts', 'get-shop-info', 'notion-search', 'suggest_time']) assert.ok(!C.changesSomething(t), t);
});

test('with no list the read still finishes and suggests nothing', () => {
  const held = globalThis.SLConnectors;
  try {
    delete globalThis.SLConnectors;
    assert.deepEqual(C.finish(storeOf(brings(three(SHOP))), NOW).connect, { apps: [], have: [] });
  } finally { globalThis.SLConnectors = held; }
});
