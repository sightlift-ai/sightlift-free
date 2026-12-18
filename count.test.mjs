// Tests for count.js on made-up histories, with no packages: node --test count.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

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
  const day = (n) => new Date(NOW - n * 864e5).toISOString();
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
    { title: 'Pricing email', url: 'https://claude.ai/chat/4851bb76-6219-41dc-9c1b-0b05c65fa0aa', updated_at: OLD },
    { title: 'Board deck', url: 'https://claude.ai/chat/4851bb76-6219-41dc-9c1b-0b05c65fa0bb', updated_at: IN },
    { title: 'Twice', url: 'https://claude.ai/chat/4851bb76-6219-41dc-9c1b-0b05c65fa0bb', updated_at: IN },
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
  const list = ['/.claude/projects/-p/s1.jsonl', '/.claude/scheduled-tasks/post-call-loop/SKILL.md', '/.claude/scheduled-tasks/post-call-loop/state.json',
    '/.claude/skills/follow-up-email/SKILL.md', '/.claude/settings.json', '/.claude/.claude.json', '/.claude/sessions/a.key', '/.claude/history.jsonl',
    '/lams/a/b/local_ab12/.claude/skills/pdf/SKILL.md', '/lams/a/b/scheduled-tasks.json'].filter((p) => C.wanted(p)).map(f);
  assert.deepEqual(list.map((x) => x.path), ['/.claude/projects/-p/s1.jsonl', '/.claude/scheduled-tasks/post-call-loop/SKILL.md',
    '/.claude/skills/follow-up-email/SKILL.md', '/lams/a/b/local_ab12/.claude/skills/pdf/SKILL.md', '/lams/a/b/scheduled-tasks.json']);
  const jobs = C.pickFiles(list);
  assert.deepEqual(jobs.map((j) => [j.kind, j.def || '', j.name || '']), [['transcript', '', ''], ['def', 'task', 'post-call-loop'],
    ['def', 'skill', 'follow-up-email'], ['tasklist', '', '']]);
  for (const d of ['Cache', 'file-history', 'Cookies', 'IndexedDB', 'debug']) assert.ok(C.SKIP_DIRS.includes(d), d);
});

test('a scheduled run counts by its task, with its runs, steps and spend, and is no conversation the person typed', async () => {
  const store = C.newStore(), dec = new TextDecoder();
  const run = (ts) => human('<scheduled-task name="post-call-loop" file="/x/SKILL.md">\nThis is an automated run of a scheduled task.</scheduled-task>', ts,
    { origin: { kind: 'task-notification', subkind: 'scheduled-trigger' } });
  await C.readJob(store, { kind: 'transcript', id: 'r1', source: 'code', bytes: lines([run(IN), tool(IN)]) }, dec);
  await C.readJob(store, { kind: 'transcript', id: 'r2', source: 'code', bytes: lines([run(OLD), tool(OLD), tool(OLD)]) }, dec);
  await C.readJob(store, { kind: 'transcript', id: 's1', source: 'code', bytes: lines([human('fix the build')]) }, dec);
  await C.readJob(store, { kind: 'def', def: 'task', name: 'post-call-loop',
    bytes: enc.encode('---\nname: post-call-loop\ndescription: After each call, log a note.\n---\n\nThe secret steps.') }, dec);
  await C.readJob(store, { kind: 'def', def: 'task', name: 'monthly-metrics', bytes: enc.encode('---\nname: monthly-metrics\n---\nx') }, dec);
  await C.readJob(store, { kind: 'def', def: 'skill', name: 'follow-up-email', bytes: enc.encode('---\nname: follow-up-email\ndescription: Draft it.\n---\n') }, dec);
  const r = C.finish(store, NOW);
  assert.equal(r.conversations, 1);
  assert.deepEqual(r.scheduled.map((t) => [t.name, t.runs, t.last30, t.steps, t.first, t.last, t.description]), [
    ['post-call-loop', 2, 1, 3, '2026-10-01', '2026-12-01', 'After each call, log a note.'],
    ['monthly-metrics', 0, 0, 0, '', '', '']]);
  assert.deepEqual(r.savedSkills, [{ name: 'follow-up-email', description: 'Draft it.', plugin: false }]);
  assert.ok(!JSON.stringify(r).includes('secret steps'));
  assert.equal(C.taskName('post-call-loop'), 'Post call loop');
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
  assert.ok(ask.includes('"tags": one entry for every conversation below'));
  for (const tier of C.COMPLEXITY) assert.ok(ask.includes('"' + tier + '"'), tier);
  for (const out of C.OUTPUTS) assert.ok(ask.includes('"' + out + '"'), out);
  assert.ok(!ask.includes('"read": one entry'), 'only a read of listed chats asks for the chats Claude read whole');
  r.links = ['4851bb76-6219-41dc-9c1b-0b05c65fa001'];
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
  assert.deepEqual(both.saver, { kind: 'long', usd: 20, conversations: 1 });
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

test('a skill goes to a teammate as a note, with the steps first and the way in last', () => {
  const msg = C.teammateMessage({ name: 'weekly-update', say: 'weekly update', retyped: 6, desc: 'Use when the person asks for the weekly update.',
    body: '1. Write the update.\n2. Keep it short.\n' }, 'skill');
  assert.deepEqual(msg.split('\n'), [
    'A Claude skill for you: “weekly update.”',
    'To keep it, paste this whole message into Claude and say “save this skill.”',
    'My own Claude found it in a request I typed 6 times.',
    '',
    '1. Write the update.',
    '2. Keep it short.',
    '',
    'Name it weekly-update. Use when the person asks for the weekly update.',
    '',
    'Find what you retype: sightlift.ai/free']);
  const agent = C.teammateMessage({ name: 'bug-fix-pr', from: 3, tools: ['Read', 'Bash'], body: 'Fix it.' }, 'agent').split('\n');
  assert.equal(agent[0], 'A Claude agent for you: bug-fix-pr.');
  assert.equal(agent[1], 'To build it, paste this whole message into Claude and say “build this agent.” Claude Code saves it as an agent; elsewhere, Claude saves it as a skill.');
  assert.equal(agent[2], 'My own Claude drafted it from 3 conversations of mine.');
  assert.deepEqual(agent.slice(3), ['', 'Fix it.', '', 'Name it bug-fix-pr.', 'Tools: Read, Bash', '', 'See what your Claude drafts for you: sightlift.ai/free']);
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
    { title: 'Follow-up email for Mark', tools: [] }, { title: 'DPA discussion with Jason', tools: [] },
    { title: 'Fix the login redirect', tools: ['Edit'], wrote: { code: 2 } }, { title: 'Untitled', tools: ['mcp__abc__search_crm_objects'] },
    { title: 'Grinch coloring game', tools: [] }, { title: 'Build and test the Notion accordions', tools: ['Edit'], wrote: { docs: 1 } },
    { title: 'Weekly status email', tools: [], listed: true }]);
  assert.deepEqual(r.topics.map((t) => [t.label, t.subtopics.map((s) => [s.label, s.titles])]),
    [['Sales and customers', [['Follow-ups', [1]], ['Pipeline', [4]]]], ['Legal and security', [['Contracts', [2]]]],
      ['Code and fixes', [['Fixes', [3]]]], ['Decks and documents', [['Documents', [6]]]], ['Email and messages', [['Emails', [7]]]]]);
  // Code comes from code files written, never from "fix", "build" or "test" in a title (Jason's read, 2026-12-16);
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
    { turnOrigin: 'sdk' }, { entrypoint: 'sdk-ts' }, { turnOrigin: 'host_synthetic' },
  ].map((extra, i) => session('w' + i, [human(brief, day(i + 1), extra), reply('msg_w' + i, 'claude-opus-5-5', u, day(i + 1))]));
  // One of them the person then typed in, so it is a conversation, with no first message of theirs.
  const steered = session('steer', [human(brief, day(9), { turnOrigin: 'host_synthetic' }),
    human('Background (from the session that started this one): more of the plan', day(9)),
    human('yes, go ahead and build the export button', day(9))]);
  const r = C.finish(storeOf([...sent, steered]), NOW);
  assert.equal(r.conversations, 1);
  assert.equal(r.prompts, 1, 'only the message the person typed counts');
  assert.equal(r.retyped.length, 0);
  assert.equal(r.titles[0].title, 'yes, go ahead and build the export button');
  assert.equal(r.models.list[0].replies, 7, 'the sessions the person never typed in still count toward spend');
  assert.ok(!C.promptFor(r).includes('S14g'));
});

// Jason's read (2026-12-15): a wave's briefs, pasted or started from a terminal, arrived with no mark of another session,
// and showed as requests he retypes. The person passed them on; they are not their words.
test('a brief the person pastes, or a line that only points Claude at one, is no request they retype', () => {
  const day = (n) => new Date(NOW - n * 864e5).toISOString();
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
  const day = (n) => new Date(NOW - n * 864e5).toISOString();
  const r = C.finish(storeOf(Array.from({ length: 6 }, (_, i) => session('g' + i, [
    human('Summarize this sales call transcript into CRM notes with next steps', day(i * 3 + 1))]))), NOW);
  const hit = (a) => C.moments(r, a, {}).some((m) => m.id === 'typed');
  assert.ok(hit(null), 'before Claude answers, the count alone shows it');
  assert.ok(!hit({ skills: [] }), 'Claude drafted no skill for it');
  assert.ok(hit({ skills: [{ retyped: 1 }] }));
  assert.ok(hit({ skills: [], covered: [{ retyped: 1, skill: 'crm-notes' }] }));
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
  const url = (k) => 'https://claude.ai/chat/4851bb76-6219-41dc-9c1b-0b05c65fa0' + k;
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
  C.addListed(store, others.map((first, i) => ({ title: 'Other ' + i, url: 'https://claude.ai/chat/4851bb76-6219-41dc-9c1b-0b05c65fc0' + String(10 + i),
    updated_at: new Date(NOW - (i + 9) * 864e5).toISOString(), turns: 2, first })));
  C.addListed(store, Array.from({ length: 7 }, (_, i) => ({ title: 'Post ' + i,
    url: 'https://claude.ai/chat/4851bb76-6219-41dc-9c1b-0b05c65fb0' + String(10 + i), updated_at: new Date(NOW - (i + 1) * 864e5).toISOString(),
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
  const url = (k) => 'https://claude.ai/chat/4851bb76-6219-41dc-9c1b-0b05c65fd0' + k;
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
