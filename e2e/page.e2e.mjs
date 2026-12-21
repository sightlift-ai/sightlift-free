// Browser tests: the built page, driven the way a person uses it, in the two places it runs.
// On sightlift.ai/free/start it is served under the site's own Content-Security-Policy.
// In Claude it is a framed page, as the command line's `start` and `page` steps write it.
// Every test fails on an error in the page, a request the page makes, or a request the policy refuses.
// Run with `npm run e2e` after `node build.mjs` and `npx playwright install chromium`.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const here = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const dist = (f) => fs.readFileSync(path.join(here, 'dist', f), 'utf8');

// sightlift.ai's header for /free/start, from sightlift-ai/sightlift-site marketing/_headers.
// A change there belongs here too, so the page is tested under the policy it is served with.
const SITE_CSP = "default-src 'none'; script-src 'unsafe-inline' blob:; worker-src blob:; style-src 'unsafe-inline'; img-src data: blob:; " +
  "font-src data:; media-src 'self' blob: data:; connect-src 'none'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'";
const SITE = 'https://sightlift.ai/free/start';
const FILM = fs.readFileSync(path.join(here, 'video', 'start.mp4'));
// Claude shows the page in a frame on another origin; these two stand in for them.
const HOST = 'https://claude.test/chat';
const FRAME = 'https://artifact.test/index.html';

// ---- A history on disk: a .claude folder and a Cowork folder, with the noise a real one holds. ----
const NOW = Date.now();
const at = (daysAgo, h = 10) => new Date(NOW - daysAgo * 864e5 + h * 36e5 - 12 * 36e5).toISOString();
const human = (text, ts) => JSON.stringify({ type: 'user', isSidechain: false, message: { role: 'user', content: text }, timestamp: ts, origin: { kind: 'human' } });
const tool = (ts) => JSON.stringify({ type: 'assistant', timestamp: ts, message: { role: 'assistant', model: 'claude-opus-5-5',
  usage: { input_tokens: 4000, output_tokens: 900, cache_read_input_tokens: 120000 }, content: [{ type: 'tool_use', name: 'Bash', input: {} }] } });
const session = (daysAgo, asks) => asks.map((a, i) => human(a, at(daysAgo, 9 + i)) + '\n' + tool(at(daysAgo, 9 + i))).join('\n') + '\n';
const uuid = (n) => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');

let root, claudeDir, coworkDir, browser;
function write(p, text) { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, text); }
function history() {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'wwai-e2e-'));
  claudeDir = path.join(root, '.claude');
  const proj = path.join(claudeDir, 'projects', '-Users-me-app');
  for (let i = 0; i < 8; i++) {
    write(path.join(proj, uuid(i) + '.jsonl'), session(1 + i * 3, ['write the weekly update for the team', 'fix the flaky export test ' + i, 'and run the tests']));
  }
  write(path.join(proj, uuid(1), 'subagents', 'agent-1.jsonl'), session(4, ['a subagent prompt']));
  write(path.join(claudeDir, 'skills', 'weekly-update', 'SKILL.md'), '---\nname: weekly-update\ndescription: Writes the weekly update.\n---\nWrite it.\n');
  write(path.join(claudeDir, 'settings.json'), '{}');
  write(path.join(claudeDir, 'file-history', 'x', 'big.txt'), 'x'.repeat(1000));
  write(path.join(claudeDir, 'plugins', 'cache', 'node_modules', 'a', 'index.js'), '//');
  coworkDir = path.join(root, 'Claude', 'local-agent-mode-sessions');
  const cw = path.join(coworkDir, 'acct', 'org');
  write(path.join(cw, 'local_ab12.json'), JSON.stringify({ title: 'Competitor list' }));
  write(path.join(cw, 'local_ab12', '.claude', 'projects', 'p', 'c1.jsonl'), session(2, ['list the tools that measure retention']));
  write(path.join(cw, 'local_ab12', 'audit.jsonl'), '{}\n');
}
// The folder as the browser's Select window hands it over: a tree of names and file text, rebuilt into handles in the page.
function tree(dir) {
  const out = { name: path.basename(dir), kids: [] };
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    out.kids.push(e.isDirectory() ? tree(p) : { name: e.name, text: fs.readFileSync(p, 'utf8') });
  }
  return out;
}

before(async () => {
  history();
  browser = await chromium.launch();
});
after(async () => {
  await browser?.close();
  fs.rmSync(root, { recursive: true, force: true });
});

// Opens a page and returns the frame to drive, with the errors and requests it made.
// where: 'site' (sightlift.ai, top level, its policy) or 'claude' (framed on another origin).
// picker: 'select' gives the page a Select window that returns `pick`; 'none' takes it away; 'native' leaves the browser's own.
// downloads: 'accept' or 'declined' gives the page Claude's save as a viewer that declares it gives it; window.__dl sets the answer.
async function open(html, { where = 'site', picker = 'none', pick = null, viewport = { width: 1280, height: 860 }, downloads = null } = {}) {
  const context = await browser.newContext({ viewport });
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: where === 'site' ? 'https://sightlift.ai' : 'https://artifact.test' });
  const problems = [];
  await context.route('**/*', (route) => {
    const url = route.request().url();
    if (url === SITE) return route.fulfill({ contentType: 'text/html; charset=utf-8', headers: { 'content-security-policy': SITE_CSP }, body: html });
    if (url === HOST) return route.fulfill({ contentType: 'text/html', body: `<!DOCTYPE html><iframe src="${FRAME}" allow="clipboard-write" style="width:100vw;height:100vh;border:0"></iframe>` });
    if (url === FRAME) return route.fulfill({ contentType: 'text/html; charset=utf-8', body: html });
    // The film the site serves by path, on the site only.
    if (where === 'site' && url === 'https://sightlift.ai/assets/film/sightlift-free-start-film-v2.mp4') return route.fulfill({ contentType: 'video/mp4', body: FILM });
    problems.push('asked for ' + url);
    return route.abort();
  });
  if (downloads) {
    await context.addInitScript((answer) => {
      window.__dl = answer;
      window.__saves = [];
      const save = ({ filename, data }) => {
        window.__saves.push({ filename, size: data.size });
        return window.__dl === 'accept' ? Promise.resolve({ status: 'saved' }) : Promise.reject({ code: window.__dl, message: 'no' });
      };
      window.claude = { use: (name) => Promise.resolve(name === 'downloads' ? Object.freeze({ save }) : null) };
    }, downloads);
  }
  if (picker === 'none') await context.addInitScript(() => { delete window.showDirectoryPicker; });
  if (picker === 'select') {
    await context.addInitScript((given) => {
      function handle(n) {
        if (n.kids) {
          return { kind: 'directory', name: n.name, values() {
            let i = 0;
            return { next: () => Promise.resolve(i < n.kids.length ? { done: false, value: handle(n.kids[i++]) } : { done: true }) };
          } };
        }
        return { kind: 'file', name: n.name, getFile: () => Promise.resolve(new File([n.text], n.name)) };
      }
      // Like the browser's own, it returns one folder: the one the person chose.
      window.showDirectoryPicker = () => { window.__picked = (window.__picked || 0) + 1; return Promise.resolve(handle(given)); };
    }, pick);
  }
  const page = await context.newPage();
  page.on('pageerror', (e) => problems.push('page error: ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error') problems.push('console: ' + m.text()); });
  await page.goto(where === 'site' ? SITE : HOST);
  const f = where === 'site' ? page : page.frame({ url: FRAME });
  await f.waitForSelector('#start', { state: 'attached' });
  return { page, f, problems, close: () => context.close() };
}
const clean = (o) => assert.deepEqual(o.problems, []);
// A read opens on its story (Michael, 2026-12-14); Skip closes it onto the report, whose span this returns.
async function reportOpens(f) {
  await f.waitForSelector('#read:not([hidden])', { timeout: 20000 });
  await f.waitForSelector('#story:not([hidden])', { timeout: 5000 });
  assert.match(await f.textContent('#stBody'), /conversation/, 'the story opens on the read');
  await f.click('#stSkip');
  await f.waitForSelector('#story', { state: 'hidden' });
  // The report opens on How you stack up when it has findings, else on What you work on (beta feedback, 2026-12-17; At a glance is out for now, Michael, 2026-12-21).
  const graded = await f.$eval('.rail [data-tab="grade"]', (b) => !b.hidden);
  assert.equal(await f.isVisible(graded ? '#pane-grade' : '#pane-explore'), true, 'Skip lands on the first tab');
  if (graded) await f.$eval('.rail [data-tab="explore"]', (b) => b.click());
  return f.textContent('#span');
}
async function choose(f, use) { await f.click(`.choice[data-use="${use}"]`); await f.waitForSelector('#spAdd:not([hidden])'); }

// ---- The start ----

test('on sightlift.ai the start loads under the site policy, with its film and no way out to itself', async () => {
  const o = await open(dist('web.html'));
  assert.equal(await o.f.getAttribute('#shVideo', 'src'), '/assets/film/sightlift-free-start-film-v2.mp4');
  assert.equal(await o.f.isHidden('#elsewhere'), true);
  clean(o);
  await o.close();
});

test('in Claude the start offers the same page in the browser, for a frame that refuses a drop', async () => {
  const o = await open(dist('index.html'), { where: 'claude', picker: 'native' });
  await choose(o.f, 'code');
  assert.equal(await o.f.isVisible('#elsewhere a[href="https://sightlift.ai/free/start"]'), true);
  clean(o);
  await o.close();
});

// The Select window takes one folder. Each step it shows must name one folder to choose, and choosing it reads the history.
for (const [use, dir] of [['code', () => claudeDir], ['cowork', () => coworkDir]]) {
  test(`with the Select window, the ${use} steps name one folder, and choosing it makes a report`, async () => {
    const o = await open(dist('web.html'), { picker: 'select', pick: tree(dir()) });
    await choose(o.f, use);
    const steps = (await o.f.locator('#steps li').allTextContents()).join(' ');
    assert.doesNotMatch(steps, /select everything|⌘A|Ctrl A/i, 'the Select window cannot take several items');
    assert.match(steps, new RegExp(path.basename(dir()).replace('.', '\\.')), 'the steps name the folder to choose');
    await o.f.click('#steps .appbtn');
    assert.match(await reportOpens(o.f), /conversation/);
    assert.equal(await o.f.evaluate(() => window.__picked), 1);
    clean(o);
    await o.close();
  });
}

test('without the Select window, a picked .claude folder makes a report', async () => {
  const o = await open(dist('web.html'), { picker: 'none' });
  await choose(o.f, 'code');
  await o.f.setInputFiles('#folderPicker', claudeDir);
  assert.match(await reportOpens(o.f), /8 conversations/);
  clean(o);
  await o.close();
});

test('in Claude, conversation files dropped on the page make a report', async () => {
  const o = await open(dist('index.html'), { where: 'claude', picker: 'native' });
  await choose(o.f, 'code');
  const files = fs.readdirSync(path.join(claudeDir, 'projects', '-Users-me-app')).filter((n) => n.endsWith('.jsonl'))
    .map((n) => ({ name: n, text: fs.readFileSync(path.join(claudeDir, 'projects', '-Users-me-app', n), 'utf8') }));
  await o.f.evaluate((given) => {
    const dt = new DataTransfer();
    given.forEach((x) => dt.items.add(new File([x.text], x.name)));
    for (const type of ['dragenter', 'dragover', 'drop']) window.dispatchEvent(new DragEvent(type, { dataTransfer: dt, bubbles: true, cancelable: true }));
  }, files);
  assert.match(await reportOpens(o.f), /8 conversations/);
  clean(o);
  await o.close();
});

test('a folder with no conversations says what to drop instead of failing quietly', async () => {
  const o = await open(dist('web.html'), { picker: 'select', pick: { name: 'Downloads', kids: [{ name: 'a.txt', text: 'x' }] } });
  await choose(o.f, 'code');
  await o.f.click('#steps .appbtn');
  await o.f.waitForSelector('#startMsg:not([hidden])');
  assert.match(await o.f.textContent('#startMsg'), /no Claude Code or Cowork conversations/);
  clean(o);
  await o.close();
});

// ---- The report and the story, on the example, which has every part ----

async function example(opts) {
  const o = await open(dist('web.html'), opts);
  await o.f.click('#example');
  await reportOpens(o.f);
  return o;
}

test('the report has no Ask tab, and every tab opens', async () => {
  const o = await example();
  assert.equal(await o.f.isVisible('#pane-explore'), true);
  assert.equal(await o.f.locator('.rail .nav[data-tab="overview"]').isHidden(), true, 'At a glance is out of the rail for now (Michael, 2026-12-21)');
  assert.equal(await o.f.locator('#ovGap').isHidden(), true, 'a read with Claude Code history has no note that it is missing');
  const tabs = await o.f.locator('.rail .nav[data-tab]:not([hidden])').evaluateAll((b) => b.map((x) => x.dataset.tab));
  assert.ok(!tabs.includes('ask'), 'Michael removed the Ask tab, 2026-12-14');
  for (const t of tabs) {
    await o.f.click(`.rail .nav[data-tab="${t}"]`);
    assert.equal(await o.f.isVisible('#pane-' + t), true, t + ' opens');
    // The report pitches in four places: the rail, Talk to SightLift, Show your team, and the story's last screen (Michael, 2026-12-18).
    if (t !== 'share' && t !== 'talk') assert.doesNotMatch(await o.f.textContent('#pane-' + t), /Book a call|Get a demo/, t + ' has no pitch of its own');
  }
  await o.f.click('.rail .nav[data-tab="explore"]');
  await o.f.locator('#work button.lnk.bold').first().click();
  await o.f.waitForSelector('#drill:not([hidden])');
  assert.ok(await o.f.locator('#drill th.c-steps').count() > 0, 'a read of Claude Code has a Tools column');
  await o.f.click('#drillClear');
  // One switch counts the whole tab by tokens instead of conversations, every chart on it (Michael, 2026-12-17).
  assert.equal(await o.f.isVisible('#metricSwitch'), true);
  const firstN = () => o.f.locator('#work td.n').first().textContent();
  const byConv = await firstN();
  await o.f.click('#metricSwitch button[data-v="tokens"]');
  assert.equal(await o.f.textContent('#tiles .tile .k span:not(.ib) >> nth=0'), 'Tokens');
  assert.match(await o.f.textContent('#pane-explore'), /Tokens by weekday/);
  assert.match(await firstN(), /^[\d.]+[KMB]$/, 'the work table counts tokens');
  assert.match(await o.f.locator('#cal .legend').textContent(), /Fewer tokens/);
  assert.match(await o.f.locator('#byWeekday .n').first().textContent(), /[KMB]$|^0$/);
  await o.f.click('#metricSwitch button[data-v="conversations"]');
  assert.equal(await firstN(), byConv);
  assert.match(await o.f.textContent('#pane-explore'), /Conversations by weekday/);
  // What you delivered is the end of Your work, and its Overview link opens it there (Michael, 2026-12-17).
  assert.equal(await o.f.locator('.rail .nav[data-tab="shipped"]').count(), 0, 'What you delivered has no place of its own');
  assert.equal(await o.f.isVisible('#pane-explore #shippedPart'), true);
  // A chart that an area of How you stack up judges links to it, such as Work by complexity to Sophistication (Michael, 2026-12-21).
  const links = await o.f.locator('#pane-explore h2[data-stack] .stack-link').evaluateAll((b) => b.map((x) => x.closest('h2').dataset.stack));
  assert.ok(links.length >= 3, 'the charts link to How you stack up: ' + links);
  await o.f.click('#pane-explore h2[data-stack="Sophistication"] .stack-link');
  assert.equal(await o.f.textContent('#ptitle'), 'How you stack up');
  await o.f.waitForSelector('#gradeCards .gr-card.flash[data-dim="Sophistication"]');
  await o.f.click('.rail .nav[data-tab="explore"]');
  assert.equal((await o.f.textContent('.rail .nav[data-tab="share"]')).trim(), 'Show your team');
  // Get more from Claude: one chart card for each part of the grade the read can see, and no score anywhere (Michael, 2026-12-17).
  await o.f.click('.rail .nav[data-tab="grade"]');
  assert.equal(await o.f.textContent('#ptitle'), 'How you stack up');
  assert.match(await o.f.getAttribute('#ptip', 'data-tip'), /benchmark/, 'each tab title has its info bubble');
  // One card for each dimension of the AI-Use Score, each holding its checks with the biggest change open (Michael, 2026-12-18).
  assert.deepEqual(await o.f.locator('#gradeCards .gr-dname').allTextContents(), ['Efficiency', 'Sophistication', 'Reuse', 'Adoption', 'Governance']);
  assert.doesNotMatch(await o.f.textContent('#pane-grade'), /score|grade|\/100|spend/i);
  // Every check starts closed under a short summary, and a full-width card shows all five dimensions (Michael, 2026-12-18).
  assert.equal(await o.f.locator('#gradeCards .gr-check.open').count(), 0, 'every check starts closed');
  assert.equal(await o.f.locator('#gradeCards .gr-sum').count(), 5, 'each dimension sums itself up');
  assert.equal(await o.f.locator('#gradeCards .gr-over .gr-over-t').count(), 5, 'the overview holds all five');
  assert.doesNotMatch(await o.f.textContent('#pane-grade'), /How you’re doing|Open a check to see|Counted from your history/, 'one header, no notes that say nothing');
  // The line says what the count counts, and the next one names the area to start with (Michael, 2026-12-21: "1 of 5 spot on" said 1 of 5 what?).
  assert.match(await o.f.textContent('#gradeCards .gr-over-line'), /^(All \d areas of how you use Claude are working well\.|\d of \d areas of how you use Claude (is|are) working well\.|Each of the \d areas of how you use Claude has something to try\.)$/, 'one line sums up all five');
  assert.match(await o.f.textContent('#gradeCards .gr-over-next'), /^(Next up, (Efficiency|Sophistication|Reuse|Adoption|Governance): .+\.|Your report shows what works in each one\.)$/, 'the next line names where to start');
  assert.doesNotMatch(await o.f.textContent('#pane-grade'), /checks on track/, 'no "N of M checks" count');
  for (const d of ['Efficiency', 'Sophistication', 'Reuse', 'Adoption', 'Governance']) {
    assert.ok(await o.f.locator(`[data-dim="${d}"] .gr-check`).count() <= 3, d + ' holds three checks at most');
  }
  assert.doesNotMatch(await o.f.textContent('#pane-grade'), /Nailing|On track/, 'all-good is a check badge, not words');
  assert.ok(await o.f.locator('#gradeCards .gr-pill.ok[aria-label="All good"] .gi.badge').count() >= 1, 'an all-good dimension shows a check badge');
  // The tiles wear their state: green when nailing it, red with something to fix (Michael, 2026-12-18).
  const tileBg = (k) => o.f.locator('.gr-over-t.' + k).first().evaluate((e) => getComputedStyle(e).backgroundColor);
  if (await o.f.locator('.gr-over-t.strength').count() && await o.f.locator('.gr-over-t.change').count()) {
    const [g, r] = [await tileBg('strength'), await tileBg('change')].map((c) => c.match(/[\d.]+/g).map(Number));
    assert.ok(g[1] > g[0] && r[0] > r[1], 'green tile, red tile: ' + g + ' / ' + r);
  }
  // Every dimension card starts at one height.
  const hs = await o.f.locator('#gradeCards .gr-card.dimc').evaluateAll((cs) => cs.map((c) => Math.round(c.getBoundingClientRect().height)));
  assert.equal(new Set(hs).size, 1, 'cards start the same size: ' + hs);
  // The report pitches in the rail and at the top right, not among the person's own findings (Michael, 2026-12-18).
  assert.doesNotMatch(await o.f.textContent('#gradeCards'), /Book a call|your team/i, 'no team offer among the grade\'s cards');
  const adoption = o.f.locator('[data-dim="Adoption"]');
  await adoption.locator('.gr-ctop', { hasText: 'Workdays with Claude' }).click();
  assert.equal(await adoption.locator('.gr-check.open .gr-bands > span').count(), 3, 'workdays sit on Gallup\'s bands');
  assert.match(await adoption.locator('.gr-check.open').textContent(), /Gallup/);
  const reuse = o.f.locator('[data-dim="Reuse"]');
  await reuse.locator('.gr-ctop', { hasText: 'Saved skills in use' }).click();
  assert.match(await reuse.locator('.gr-check.open').textContent(), /Saved skills in use/);
  assert.equal(await reuse.locator('.gr-check.open').count(), 1, 'one check open at a time');
  // Governance: keys and IDs sent, risky actions, and a mark on each connector; sensitive work and turned-down calls are gone.
  const govCard = o.f.locator('[data-dim="Governance"]');
  assert.match(await govCard.textContent(), /Secrets and IDs in your messages[\s\S]*Risky actions in Claude Code/);
  await govCard.locator('.gr-ctop', { hasText: 'Secrets and IDs' }).click();
  assert.match(await govCard.locator('.gr-check.open').textContent(), /Rotate any key/);
  assert.match(await govCard.locator('.gr-check.open .gr-found').textContent(), /Found in[\s\S]*Keys and passwords/, 'the conversation with the key is named');
  assert.doesNotMatch(await govCard.textContent(), /Sensitive work|turned down/);
  // Governance counts what Claude changed through connectors, with no marks for the person to set (Michael, 2026-12-21).
  await govCard.locator('.gr-ctop', { hasText: 'Changes made through connectors' }).click();
  const gov = govCard.locator('.gr-check.open');
  assert.doesNotMatch(await gov.textContent(), /safe or unsafe|Unsafe/);
  assert.equal(await gov.locator('.gr-conn button').count(), 0, 'no buttons to mark a connector');
  assert.ok(await gov.locator('.gr-conn .gr-conn-bar').count() > 0, 'each connector draws its reads and changes');
  assert.match(await gov.textContent(), /\d+ changes?|Read only/);
  await o.f.locator('[data-dim="Efficiency"] .gr-ctop', { hasText: 'Model and thinking fit' }).click();
  assert.match(await o.f.textContent('#pane-grade'), /thinking/i, 'Model choice shows the thinking level too');
  assert.ok(await o.f.locator('#gradeCards .gr-sum-do.change').count() >= 2, 'every dimension with a change says what to do first');
  // A role at the start of an ask is a tip, never a fault: a quiet line in the box, and in full in its check (Michael, 2026-12-18).
  assert.match(await o.f.textContent('[data-dim="Sophistication"] .gr-sum-tip'), /^Tip: tell Claude who the work is for/);
  // Credit first: a dimension with a fix and a strength says what goes well above the order (beta feedback, 2026-12-18).
  const reuseSum = o.f.locator('[data-dim="Reuse"] .gr-sum > *');
  assert.deepEqual((await reuseSum.evaluateAll((xs) => xs.map((x) => x.className))).slice(0, 2), ['gr-sum-do strength gr-sum-good', 'gr-sum-do change'], 'the green line comes before the order');
  // The order names the check it comes from, a click opens that check, and the box is never green when it holds one.
  const reuseFrom = o.f.locator('[data-dim="Reuse"] .gr-sum-from');
  if (await reuseFrom.count()) {
    const from = (await reuseFrom.locator('b').textContent()).trim();
    assert.match(await o.f.locator('[data-dim="Reuse"] .gr-check.src .gr-ct').textContent(), new RegExp(from));
    assert.equal(await o.f.locator('[data-dim="Reuse"] .gr-sum.strength').count(), 0);
    await reuseFrom.click();
    assert.match(await o.f.locator('[data-dim="Reuse"] .gr-check.open .gr-ct').textContent(), new RegExp(from));
  }
  assert.equal(await o.f.locator('#gradeCards .gr-checks-h').count(), 5, 'each list of checks is labelled');
  await govCard.locator('.gr-ctop', { hasText: 'Secrets and IDs' }).click();
  await govCard.locator('.gr-check.open .gr-found button.lnk').first().click();
  await o.f.waitForSelector('#drill:not([hidden])');
  await o.f.click('#drillClear');
  await o.f.click('#talkPill');
  assert.equal(await o.f.isVisible('#pane-talk'), true, 'Talk to SightLift opens from the top right');
  assert.equal(await o.f.textContent('#ptitle'), 'Talk to SightLift');
  clean(o);
  await o.close();
});

test('Your work shows the person\'s own work, the automated work, or both, and lists each automation', async () => {
  // The example has one automation: a pipeline digest a program sends on weekday mornings (beta feedback, 2026-12-18).
  const o = await example();
  await o.f.click('.rail .nav[data-tab="explore"]');
  const tile = () => o.f.locator('#tiles .tile .v').first().textContent();
  const days = () => o.f.locator('#cal .d[data-day]').count();
  assert.equal(await o.f.isVisible('#viewPart'), true);
  assert.match(await o.f.textContent('#autoNote'), /^Your own work only\. 49 runs of your automation are set apart\./);
  assert.equal(await o.f.isHidden('#autoPanel'), true, 'the list shows with the automated work');
  const own = await tile(), ownDays = await days();
  assert.equal(own, '42');
  await o.f.click('#autoNote button');
  assert.equal(await o.f.getAttribute('.toggle[data-mode="view"] [data-v="auto"]', 'aria-pressed'), 'true');
  assert.equal(await tile(), '49');
  assert.equal(await o.f.isVisible('#autoPanel'), true);
  assert.match(await o.f.textContent('#autoList'), /Pull this week’s open deals|Pull this week's open deals/);
  assert.match(await o.f.textContent('#autoList'), /Around 8:00 am on weekdays/);
  assert.equal(await o.f.locator('#topicLegend').textContent(), 'Automated work');
  // Each automation is a row of its numbers that opens to its detail, and the detail opens its runs (Michael, 2026-12-21).
  assert.equal(await o.f.locator('#autoList .au-body').count(), 0, 'every automation starts closed');
  await o.f.locator('#autoList .au-head').first().click();
  assert.equal(await o.f.locator('#autoList .au.open .au-fact').count(), 4, 'its detail has its runs, steps and spend');
  assert.equal(await o.f.getAttribute('#autoList .au.open .au-head', 'aria-expanded'), 'true');
  await o.f.locator('#autoList .au.open .au-body .lnk').click();
  await o.f.waitForSelector('#drill:not([hidden])');
  assert.match(await o.f.textContent('#drill'), /Pipeline digest for/);
  await o.f.click('#drillClear');
  await o.f.click('.toggle[data-mode="view"] [data-v="both"]');
  assert.equal(await tile(), '91');
  assert.ok(await days() > ownDays, 'the days hold both');
  assert.match(await o.f.locator('#topicLegend').textContent(), /Automated work/);
  // The grade and the skills stay the person's own work.
  await o.f.click('.toggle[data-mode="view"] [data-v="own"]');
  assert.equal(await tile(), own);
  assert.equal(await days(), ownDays);
  clean(o);
  await o.close();
});

test('with nothing to change, the grade\'s tab says to keep going, not to fix', async () => {
  const o = await open(dist('web.html'));
  await o.f.evaluate(() => {
    const was = window.SLCount.grade;
    window.SLCount.grade = (r, a) => { const g = was(r, a); g.cards.forEach((c) => { if (c.kind === 'change') c.kind = 'strength'; }); return g; };
  });
  await o.f.click('#example');
  await reportOpens(o.f);
  assert.equal((await o.f.textContent('.rail .nav[data-tab="grade"]')).trim(), 'How you stack up');
  await o.f.click('.rail .nav[data-tab="grade"]');
  assert.equal(await o.f.textContent('#ptitle'), 'How you stack up');
  assert.equal(await o.f.textContent('#gradeNote'), 'Everything we checked is working.');
  clean(o);
  await o.close();
});

test('the story plays every screen, and its one thing to change names its source and stays out of Share', async () => {
  const o = await example();
  await o.f.click('#railStory');
  await o.f.waitForSelector('#story:not([hidden])');
  const n = await o.f.locator('#stProg i').count();
  assert.ok(n >= 5, 'the story has its screens');
  const seen = [];
  let art = 0;
  for (let i = 0; i < n; i++) {
    const t = await o.f.textContent('#stBody');
    seen.push(t);
    if (/One thing to change|Where you are ahead/.test(t)) art = await o.f.locator('#stBody .st-art').count();
    if (i < n - 1) await o.f.click('#story [aria-label*="ext"]');
  }
  // The grade's screen replaced the spend screen (Michael, 2026-12-17): the biggest change, or where the person is ahead.
  const grade = seen.find((s) => /One thing to change|Where you are ahead/.test(s));
  assert.ok(grade, 'the example has the grade\'s screen');
  assert.equal(art, 1, 'the grade\'s screen draws its number');
  assert.doesNotMatch(grade, /Source|spend/i, 'it names no source, and says tokens, not spend');
  // The phrases the person keeps typing are in the story (beta feedback, 2026-12-18), quoted, with how many conversations each.
  const ph = seen.find((s) => /^In your own words/.test(s));
  assert.ok(ph, 'the story has the phrases screen');
  assert.match(ph, /“call transcript into CRM notes”\s*7 conversations/);
  assert.doesNotMatch(ph, /skill/i, 'a phrase is a habit, not a skill to make (Michael, 2026-12-21)');
  // The last screen is How you stack up, with no pitch box (Michael, 2026-12-21): it says what was graded, where to start, and that the report shows how.
  const last = seen[seen.length - 1];
  assert.equal(seen.findIndex((s) => /^How you stack up/.test(s)), seen.length - 1, 'How you stack up is the last screen, and the only one');
  assert.ok(seen.indexOf(grade) < seen.length - 1, 'the one change comes before it');
  assert.match(last, /areas of how you use Claude/, 'it says what the count counts');
  assert.match(last, /Next up, \w+: |Your report shows what works/, 'it names where to start');
  assert.match(last, /See how to do more/, 'its card says the report shows how');
  assert.ok(!seen.some((s) => /AI-native|Book a call|spot on|grade/i.test(s)), 'no pitch box, no bare count, and no grading');
  assert.ok(!seen.some((s) => /worth of tokens/.test(s)), 'the spend screen stays out');
  assert.equal(await o.f.locator('#stBody .st-dims .gr-over-t').count(), 5, 'the five tiles are on it');
  assert.ok(await o.f.locator('#stBody .gr-over-t.start .gr-over-tag').count() <= 1, 'one tile at most says Start here');
  // Its card opens the report on How you stack up.
  await o.f.click('#stBody .st-next');
  await o.f.waitForSelector('#story', { state: 'hidden' });
  assert.equal(await o.f.textContent('#ptitle'), 'How you stack up', 'the card opens the report on How you stack up');
  // A tile on it opens the same tab, at its top (Michael, 2026-12-21).
  await o.f.click('#railStory');
  await o.f.waitForSelector('#story:not([hidden])');
  for (let i = 0; i < n - 1; i++) await o.f.click('#story [aria-label*="ext"]');
  const tile = o.f.locator('#stBody .st-dims .gr-over-t').nth(2);
  assert.match(await tile.getAttribute('aria-label'), /^See how to do more in \w+, in your report$/);
  await tile.click();
  await o.f.waitForSelector('#story', { state: 'hidden' });
  assert.equal(await o.f.textContent('#ptitle'), 'How you stack up', 'a tile opens the report on How you stack up');
  assert.equal(await o.f.evaluate(() => Math.round(window.scrollY)), 0, 'at the top of the tab, not one area\'s card (Michael, 2026-12-21)');
  assert.ok(!seen.some((s) => /^(What you made most|Shipped)/.test(s)), 'the made and commits screens stay in the report');
  // A change is the person's to act on, not to post.
  await o.f.click('.rail .nav[data-tab="share"]');
  const names = [];
  const shown = await o.f.locator('#picker .steplab').textContent();
  const total = Number(/of (\d+)/.exec(shown)[1]);
  for (let i = 0; i < total; i++) {
    names.push(await o.f.locator('#picker .steplab').textContent());
    if (i < total - 1) await o.f.click('#picker [aria-label="Next"]');
  }
  assert.ok(!names.some((x) => /One thing to change/.test(x)), 'Share offers no change: ' + names.join(', '));
  assert.equal(names.filter((x) => /How you stack up/.test(x)).length, 1, 'Share offers How you stack up once: ' + names.join(', '));
  clean(o);
  await o.close();
});

// The badge: one of five, one for each dimension, counted from the person's own checks (Michael, 2026-12-21).
// They are badges, not characters, and none is a level above another: each wears its own brand tint, and any one comes to the front.
// Each is the start film's starburst with the SightLift mark on it, and the mark has a heart of the badge's own.
test('How you stack up opens on the person\'s badge in front of the other four, any one comes to the front, and it is in the story and in Share', async () => {
  const o = await example();
  await o.f.click('.rail .nav[data-tab="grade"]');
  const card = o.f.locator('#gradeCards .bdg-card');
  assert.equal(await card.count(), 1);
  assert.equal(await o.f.locator('#gradeCards > *').first().evaluate((e) => e.classList.contains('bdg-card')), true, 'the badge comes before the five dimensions');
  // A name, one line, and why it is the person's, from their own checks.
  assert.equal(await card.locator('.bdg-name').textContent(), 'The Strategist');
  assert.equal(await card.locator('.bdg-line').textContent(), 'Sets Claude up well, then checks the work.');
  assert.equal((await card.locator('.bdg-why').textContent()).trim(), 'All 3 of your Sophistication checks are on track.');
  // The checks behind it, each with its own count, and each a check on the Sophistication card below.
  assert.deepEqual(await card.locator('.bdg-proof > span').allTextContents(),
    ['6 of 8 coding sessions ran a test', '4 of 5 big tasks started with a clear ask', '14% one-shot orders, against 32% on Claude.ai']);
  assert.equal(await o.f.locator('[data-dim="Sophistication"] .gr-check').count(), 3);
  // The person's badge is in front with the other four tucked behind it: a fan, not a row of five cards like the dimensions below.
  await o.page.emulateMedia({ reducedMotion: 'reduce' });
  const fan = card.locator('.bdg-fan .bdg-f');
  assert.deepEqual(await fan.evaluateAll((fs) => fs.map((f) => f.getAttribute('aria-label'))),
    ['The Optimizer', 'The Strategist, your badge, in front', 'The Automator', 'The Daily Driver', 'The Guardian']);
  assert.deepEqual(await fan.evaluateAll((fs) => fs.map((f) => f.dataset.off)), ['-1', '0', '1', '2', '-2']);
  assert.deepEqual(await card.locator('.bdg-f[data-off="0"] .bdg-yours').allTextContents(), ['Yours']);
  assert.equal(await card.locator('.bdg-yours').count(), 1);
  const box = (q) => card.locator(q).evaluate((e) => { const r = e.getBoundingClientRect(); return { l: r.left, r: r.right, w: r.width }; });
  const [front, right, far] = [await box('.bdg-f[data-off="0"]'), await box('.bdg-f[data-off="1"]'), await box('.bdg-f[data-off="2"]')];
  assert.ok(right.l < front.r && far.l < right.r, 'the badges behind are tucked under the one in front');
  assert.ok(right.w < front.w && far.w < right.w, 'and only the one in front is at full size');
  // Each wears its own colour, one of the story's five tints, and none is dimmed.
  assert.deepEqual(await fan.evaluateAll((fs) => fs.map((f) => f.querySelector('.bdg-art').style.getPropertyValue('--tint'))),
    ['#F08A24', '#8195DE', '#3BBFAD', '#4BC47D', '#F0654A']);
  assert.deepEqual(await fan.evaluateAll((fs) => fs.map((f) => getComputedStyle(f).opacity + getComputedStyle(f.querySelector('.bdg-art')).opacity)), Array(5).fill('11'));
  // One burst for all five, in the badge's own tint round the film's sun yellow, and on it the mark with a heart of its own.
  const art = await fan.evaluateAll((fs) => fs.map((f) => {
    const g = f.querySelectorAll('.bdg-art > svg > g'), rays = [...g[0].querySelectorAll('path')], heart = [...g[1].querySelectorAll('path')];
    return { burst: rays[0].getAttribute('d'), fills: rays.map((x) => x.getAttribute('fill')), ring: heart[0].getAttribute('stroke'), accent: heart[1].getAttribute('stroke'),
      heart: heart.map((x) => x.getAttribute('d')).join(' ') };
  }));
  assert.equal(new Set(art.map((a) => a.burst)).size, 1, 'every badge is the one burst');
  assert.deepEqual(art.map((a) => a.fills), [['#A8590F', '#F08A24', '#FFC94D'], ['#4A5BB0', '#8195DE', '#FFC94D'], ['#23786C', '#3BBFAD', '#FFC94D'],
    ['#2E7D4F', '#4BC47D', '#FFC94D'], ['#B8432C', '#F0654A', '#FFC94D']]);
  assert.deepEqual(art.map((a) => a.ring + ' ' + a.accent), ['#2B2722 #F08A24', '#2B2722 #8195DE', '#2B2722 #3BBFAD', '#2B2722 #4BC47D', '#2B2722 #F0654A'],
    'the mark\'s ring is ink and part of it is the badge\'s tint');
  assert.equal(new Set(art.map((a) => a.heart)).size, 5, 'and each mark has its own heart');
  // The one in front says its name on its speech bubble; the four behind keep quiet.
  assert.deepEqual(await fan.evaluateAll((fs) => fs.map((f) => { const b = f.querySelector('.bdg-say'); return b.dataset.name + ' ' + getComputedStyle(b).opacity; })),
    ['The Optimizer 0', 'The Strategist 1', 'The Automator 0', 'The Daily Driver 0', 'The Guardian 0']);
  const LEVEL = /\b(level|tier|rank|stage|locked|unlock|beginner|advanced|expert|pro)\b|badge \d|\d of 5 badges/i;
  assert.doesNotMatch(await card.textContent(), LEVEL);
  assert.match(await card.textContent(), /No badge is above another\./);
  // Equal footing: each badge comes to the front in turn, drawn at the same size and the same shape, with its own name and line.
  const tall = Math.round((await card.boundingBox()).height), turns = [];
  for (let i = 0; i < 5; i++) {
    const f = card.locator('.bdg-f[data-off="0"]');
    turns.push({ name: await card.locator('.bdg-name').textContent(), line: await card.locator('.bdg-line').textContent(), k: await card.locator('.bdg-k').textContent(),
      w: Math.round((await f.boundingBox()).width), d: (await f.locator('.bdg-s').getAttribute('d')).length, tall: Math.round((await card.boundingBox()).height),
      says: await f.locator('.bdg-say').evaluate((b) => b.dataset.name + ' ' + getComputedStyle(b).opacity), text: await card.textContent() });
    await card.locator('.bdg-nav.next').click();
  }
  assert.deepEqual(turns.map((t) => t.name), ['The Strategist', 'The Automator', 'The Daily Driver', 'The Guardian', 'The Optimizer']);
  assert.deepEqual(turns.map((t) => t.line), ['Sets Claude up well, then checks the work.', 'Does a job once, then lets Claude repeat it.', 'Makes Claude part of the working day.',
    'Keeps secrets out and Claude in its lane.', 'Gets the most out of every token.']);
  assert.deepEqual(turns.map((t) => t.k), ['Your badge', 'One of the five badges', 'One of the five badges', 'One of the five badges', 'One of the five badges']);
  assert.deepEqual(turns.map((t) => t.says), turns.map((t) => t.name + ' 1'), 'whichever badge is in front says its own name');
  assert.equal(new Set(turns.map((t) => t.w + ' ' + t.d)).size, 1, 'whichever badge is in front is drawn alike: ' + turns.map((t) => t.w + ' ' + t.d).join(' | '));
  assert.deepEqual(turns.map((t) => t.tall), Array(5).fill(tall), 'the card keeps its height, so the cards below stay put');
  turns.forEach((t) => assert.doesNotMatch(t.text, LEVEL, t.name));
  assert.match(turns[1].text, /Goes to people whose strongest dimension is Reuse\./);
  // Five turns come back round to the person's own, and nothing turned by itself meanwhile.
  assert.equal(await card.locator('.bdg-name').textContent(), 'The Strategist');
  // A badge behind comes to the front on a click, the arrow keys turn the fan, and a button goes back to the person's own.
  await card.locator('.bdg-f[aria-label="The Guardian"]').click();
  assert.equal(await card.locator('.bdg-name').textContent(), 'The Guardian');
  assert.equal(await card.locator('.bdg-f[data-off="0"]').getAttribute('aria-label'), 'The Guardian, in front');
  assert.equal(await card.locator('.bdg-why, .bdg-proof, .bdg-go').count(), 0, 'only the person\'s own badge says why and offers to share');
  await card.locator('.bdg-nav.prev').focus();
  await o.page.keyboard.press('ArrowLeft');
  assert.equal(await card.locator('.bdg-name').textContent(), 'The Daily Driver');
  await card.locator('.bdg-more', { hasText: 'Back to your badge' }).click();
  assert.equal(await card.locator('.bdg-name').textContent(), 'The Strategist');
  assert.equal((await card.locator('.bdg-why').textContent()).trim(), 'All 3 of your Sophistication checks are on track.');
  // "See the other badges" shows the next one and hands the keyboard to the arrow, so Enter keeps turning.
  await card.locator('.bdg-more', { hasText: 'See the other badges' }).click();
  assert.equal(await card.locator('.bdg-name').textContent(), 'The Automator');
  assert.equal(await o.f.evaluate(() => document.activeElement.getAttribute('aria-label')), 'Next badge');
  await o.page.keyboard.press('Enter');
  assert.equal(await card.locator('.bdg-name').textContent(), 'The Daily Driver');
  await card.locator('.bdg-more', { hasText: 'Back to your badge' }).click();
  // On a phone the card and its fan fit the screen.
  await o.page.setViewportSize({ width: 390, height: 844 });
  assert.ok(await o.f.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'the badge fits a phone');
  assert.ok(await fan.evaluateAll((fs) => fs.every((f) => { const r = f.getBoundingClientRect(); return r.left >= 0 && r.right <= window.innerWidth; })), 'every badge is on the screen');
  await o.page.setViewportSize({ width: 1280, height: 860 });
  // The button opens Share on the badge, with what the picture shows and what it pastes as.
  await card.locator('.bdg-go').click();
  assert.equal(await o.f.isVisible('#pane-share'), true);
  assert.match(await o.f.locator('#picker .steplab').textContent(), /^Your badge/);
  assert.equal(await o.f.textContent('#cardNote'), 'This picture shows your badge and how many of your checks are on track. Nothing you wrote is on it.');
  // A picture is what a person posts; its words are there for a screen reader.
  assert.deepEqual((await o.f.getAttribute('#card', 'aria-label')).split('\n'), [
    'My badge with Claude: The Strategist. Sets Claude up well, then checks the work. All 3 of my Sophistication checks are on track.',
    'Get yours: sightlift.ai/free', 'Paste one sentence into Claude. Your data never leaves Claude.']);
  assert.equal(await o.f.isVisible('#card'), true);
  await o.f.click('#copyImage');
  await o.f.waitForFunction(() => /^(Copied\.|Saved as )/.test(document.querySelector('#shareStatus').textContent));
  // Share offers the badge once.
  const total = Number(/of (\d+)/.exec(await o.f.locator('#picker .steplab').textContent())[1]), names = [];
  while (await o.f.isEnabled('#picker [aria-label="Previous"]')) await o.f.click('#picker [aria-label="Previous"]');
  for (let i = 0; i < total; i++) {
    names.push(await o.f.locator('#picker .steplab').textContent());
    if (i < total - 1) await o.f.click('#picker [aria-label="Next"]');
  }
  assert.equal(names.filter((x) => /^Your badge/.test(x)).length, 1, 'Share offers the badge once: ' + names.join(', '));
  // In the story the badge has its own screen, just before How you stack up, the last one, in the badge's own tint, with a picture to copy.
  await o.f.click('#railStory');
  await o.f.waitForSelector('#story:not([hidden])');
  const n = await o.f.locator('#stProg i').count(), seen = [];
  for (let i = 0; i < n; i++) {
    seen.push(await o.f.textContent('#stBody'));
    if (/^Your badge/.test(seen[i])) break;
    await o.f.click('#story [aria-label*="ext"]');
  }
  const at = seen.findIndex((x) => /^Your badge/.test(x));
  assert.ok(at > 0, 'the story has the badge\'s screen: ' + seen.map((x) => x.slice(0, 20)).join(' | '));
  assert.match(seen[at], /The Strategist[\s\S]*Sets Claude up well, then checks the work\.[\s\S]*All 3 of your Sophistication checks are on track\./);
  assert.equal(await o.f.getAttribute('#story', 'class'), 'story t3', 'the screen wears the badge\'s own tint');
  const stFan = o.f.locator('#stBody .st-fanw .bdg-f');
  assert.equal(await stFan.count(), 5, 'the screen opens on the badge, in front of the other four');
  assert.equal(await o.f.locator('#stBody .bdg-f[data-off="0"] .bdg-art').evaluate((e) => e.style.getPropertyValue('--tint')), '#8195DE', 'the person\'s own is in front');
  assert.equal(await o.f.locator('#stBody .bdg-f[data-off="0"] .bdg-say').evaluate((b) => b.dataset.name + ' ' + getComputedStyle(b).opacity), 'The Strategist 1', 'and says its name');
  assert.equal(await o.f.locator('#stBody button').count(), 0, 'nothing on the screen takes a click of its own');
  assert.doesNotMatch(seen[at], /\b(level|tier|rank|score|grade)\b/i);
  assert.equal(await o.f.textContent('#stActs .st-btn'), 'Copy to share');
  await o.f.click('#stActs .st-btn');
  await o.f.waitForFunction(() => /^(Copied\.|Saved as )/.test(document.querySelector('#stNote').textContent));
  // How you stack up comes next and ends the story, and the report it opens starts on the badge.
  assert.equal(at, n - 2, 'the badge is the screen before the last');
  await o.f.click('#story [aria-label*="ext"]');
  assert.match(await o.f.textContent('#stBody'), /^How you stack up/);
  await o.f.click('#stBody .st-next');
  await o.f.waitForSelector('#story', { state: 'hidden' });
  assert.equal(await o.f.isVisible('#pane-grade'), true);
  assert.equal(await o.f.locator('#gradeCards > *').first().evaluate((e) => e.classList.contains('bdg-card')), true);
  clean(o);
  await o.close();
});

// Beta feedback (2026-12-16): the story moved on before the person could read it. It waits for a click or an arrow key, and says so.
test('the story waits for the person, says how to go on, and moves with the arrow keys', async () => {
  const o = await example();
  await o.f.click('#railStory');
  await o.f.waitForSelector('#story:not([hidden])');
  assert.equal(await o.f.locator('#stPause').count(), 0, 'nothing plays, so nothing pauses');
  assert.match(await o.f.textContent('#stActs'), /for the next screen/);
  const first = await o.f.textContent('#stCount');
  await o.f.waitForTimeout(9000);
  assert.equal(await o.f.textContent('#stCount'), first, 'no screen moves on by itself');
  await o.f.press('#story', 'ArrowRight');
  assert.match(await o.f.textContent('#stCount'), /^2 \//);
  await o.f.press('#story', 'ArrowLeft');
  assert.equal(await o.f.textContent('#stCount'), first);
  clean(o);
  await o.close();
});

test('a read from chat says on its report that Claude Code history is not in it', async () => {
  const out = path.join(root, 'out-listed');
  const cli = path.join(here, 'cli.mjs');
  fs.mkdirSync(out, { recursive: true });
  const chats = path.join(out, 'chats.json');
  fs.writeFileSync(chats, JSON.stringify([
    { title: 'Convert wiki sections to collapsible accordions', url: 'https://claude.ai/chat/00000000-0000-4000-8000-0b05c65fa0aa', updated_at: new Date(Date.now() - 864e5).toISOString() },
    { title: 'LinkedIn post on a product launch', url: 'https://claude.ai/chat/00000000-0000-4000-8000-0b05c65fa0bb', updated_at: new Date(Date.now() - 2 * 864e5).toISOString() }]));
  const c = spawnSync(process.execPath, [cli, 'work-with-ai', 'count', '--dir', out, '--chats', chats], { encoding: 'utf8' });
  assert.equal(c.status, 0, c.stderr);
  fs.writeFileSync(path.join(out, 'claude.json'), JSON.stringify({
    topics: [{ label: 'Writing', sentence: 'You wrote.', subtopics: [{ label: 'Pages', titles: [1] }, { label: 'Posts', titles: [2] }] }],
    tags: [{ n: 1, complexity: 'Simple', output: 'Documentation' }, { n: 2, complexity: 'Simple', output: 'Social post' }] }));
  const p = spawnSync(process.execPath, [cli, 'work-with-ai', 'page', '--dir', out], { encoding: 'utf8' });
  assert.equal(p.status, 0, p.stderr);
  const o = await open(fs.readFileSync(path.join(out, 'work-with-ai.html'), 'utf8'), { where: 'claude', picker: 'native' });
  await reportOpens(o.f);
  assert.equal(await o.f.isVisible('#ovGap'), true);
  assert.match(await o.f.textContent('#ovGap'), /Claude Code history is not in this read/, 'a read from chat says it leaves out Claude Code');
  clean(o);
  await o.close();
});

// Beta feedback (2026-12-16): Claude read a few chats whole and the rest by title, and every row said 1 message and no tools.
// Now Claude's quick pass counts the newest chats, the chats it reads whole get its counts, and a chat known only by its title never gets a row with numbers.
test('a chat read counts the chats its quick pass reached, and shows no number for the rest', async () => {
  const out = path.join(root, 'out-read');
  const cli = path.join(here, 'cli.mjs');
  fs.mkdirSync(out, { recursive: true });
  const chats = path.join(out, 'chats.json');
  const ago = (d) => new Date(Date.now() - d * 864e5).toISOString();
  const titles = ['LinkedIn post on a product launch', 'LinkedIn post on hiring', 'LinkedIn post on pricing',
    'Convert wiki sections to collapsible accordions', 'Build and test the Notion wiki layout', 'Notion table of contents',
    'Board meeting agenda', 'Board update draft', 'Board deck outline', 'Recipe for dinner', 'Trip packing list', 'Gift ideas'];
  // The quick pass reached the newest six: their count of turns and the start of the first message.
  const turns = [11, 5, 5, 3, 2, 4];
  fs.writeFileSync(chats, JSON.stringify(titles.map((title, i) => Object.assign({ title,
    url: 'https://claude.ai/chat/00000000-0000-4000-8000-0b05c65fa0' + String(10 + i), updated_at: ago(1 + i * 7) },
    i < 6 ? { turns: turns[i], first: 'Human: help me with ' + title.toLowerCase() } : {}))));
  const c = spawnSync(process.execPath, [cli, 'work-with-ai', 'count', '--dir', out, '--chats', chats], { encoding: 'utf8' });
  assert.equal(c.status, 0, c.stderr);
  const topic = (label, a, b) => ({ label, sentence: 'You did it.', subtopics: [{ label: label + ' one', titles: [a] }, { label: label + ' two', titles: b }] });
  fs.writeFileSync(path.join(out, 'claude.json'), JSON.stringify({
    topics: [topic('LinkedIn posts', 1, [2, 3]), topic('Notion pages', 4, [5, 6]), topic('Board work', 7, [8, 9]), topic('Home life', 10, [11, 12])],
    // Claude tags a chat it only knows by title anyway; the page keeps no number and no output for it.
    tags: titles.map((t, i) => ({ n: i + 1, complexity: i % 2 ? 'Complex' : 'Simple', output: i >= 6 ? 'Code' : /Notion|wiki/.test(t) ? 'Documentation' : 'Social post' })),
    read: [{ n: 1, messages: 6, steps: 4, tools: ['web_search'] }, { n: 2, messages: 3, steps: 0, tools: [] }] }));
  const p = spawnSync(process.execPath, [cli, 'work-with-ai', 'page', '--dir', out], { encoding: 'utf8' });
  assert.equal(p.status, 0, p.stderr);
  const o = await open(fs.readFileSync(path.join(out, 'work-with-ai.html'), 'utf8'), { where: 'claude', picker: 'native' });
  await o.f.waitForSelector('#read:not([hidden])', { timeout: 20000 });
  await o.f.waitForSelector('#story:not([hidden])', { timeout: 5000 });
  assert.match(await o.f.textContent('#stBody'), /17 messages typed/, 'the story counts the messages the quick pass counted');
  await o.f.click('#stSkip');
  await o.f.waitForSelector('#story', { state: 'hidden' });
  await o.f.click('.rail .nav[data-tab="explore"]');
  assert.match(await o.f.textContent('#topicNote'), /Claude read 2 in full and 10 by summary\./);
  assert.match(await o.f.textContent('#reachHas'), /12 chats: 6 counted, 6 by title alone/);
  assert.match(await o.f.textContent('#reachHas'), /Chats in projects may be missing/);
  assert.match(await o.f.textContent('#reachAdd'), /To add Claude Code, paste the line from sightlift\.ai\/free into Claude Code\. It keeps these chats\./);
  await o.f.click('#work button.lnk.bold:has-text("LinkedIn posts")');
  await o.f.waitForSelector('#drill:not([hidden])');
  assert.match(await o.f.textContent('#drillHead'), /^3 conversations/, 'every counted chat has a row');
  assert.equal(await o.f.locator('.dv-older').count(), 0);
  const msgs = await o.f.$$eval('#drillRows td.c-prompts', (tds) => tds.map((t) => t.textContent.trim()).sort());
  assert.deepEqual(msgs, ['3', '3', '6'], 'each row shows the messages counted: by Claude for a chat it read, from the turns for the rest');
  assert.equal(await o.f.locator('#drill .c-steps').count(), 0, 'a view of chats alone has no Tools column');
  await o.f.click('#drillClear');
  // A topic of chats known only by title draws no complexity and no output from its titles.
  const board = o.f.locator('#work tr[data-topic="Board work"]');
  assert.match(await board.textContent(), /Chats known by title/);
  assert.ok(!/Code/.test(await board.textContent()), 'a title-only chat gets no output');
  assert.ok(!(await o.f.textContent('#byOutput')).includes('Code'));
  await o.f.click('#work button.lnk.bold:has-text("Board work")');
  await o.f.waitForSelector('#drill:not([hidden])');
  assert.match(await o.f.textContent('.dv-older'), /3 chats in this view are known by title only/);
  clean(o);
  await o.close();
});

test('each card copies a brief Claude can build from, with where to save it', async () => {
  const o = await example();
  await o.f.click('.rail .nav[data-tab="skills"]');
  // A button's label changes once it copies, so the buttons are taken once, before any is clicked.
  const build = await o.f.locator('#pane-skills button:visible', { hasText: 'Build it in your Claude' }).elementHandles();
  assert.ok(build.length >= 2, 'skill and agent cards each have the button');
  const briefs = [];
  for (const b of build) {
    await b.click();
    briefs.push(await o.page.evaluate(() => navigator.clipboard.readText()));
  }
  assert.ok(briefs.some((b) => b.includes('~/.claude/skills/')), 'a skill brief says where to save it');
  assert.ok(briefs.some((b) => b.includes('~/.claude/agents/')), 'an agent brief says where to save it');
  for (const b of briefs) assert.ok(b.length > 400, 'a brief carries its steps and file, not a title alone');
  clean(o);
  await o.close();
});

// Beta feedback on 0.0.23 (2026-12-15): Claude drafted skills for other work, so the requests the person retyped had no draft,
// and their cards showed one line of text where the build button goes.
test('a request retyped with no draft from Claude still gets a card that builds its skill', async () => {
  const out = path.join(root, 'out-undrafted');
  const cli = path.join(here, 'cli.mjs');
  const c = spawnSync(process.execPath, [cli, 'work-with-ai', 'count', '--dir', out, path.join(claudeDir, 'projects')], { encoding: 'utf8' });
  assert.equal(c.status, 0, c.stderr);
  fs.writeFileSync(path.join(out, 'claude.json'), JSON.stringify({
    topics: [{ label: 'Tests', sentence: 'You fixed flaky tests.', titles: [1, 2] }],
    skills: [{ name: 'fix-flaky-tests', description: 'Use when a test is flaky.', instructions: 'Find the flake and fix it.', conversations: [1, 2, 3] }],
  }));
  const p = spawnSync(process.execPath, [cli, 'work-with-ai', 'page', '--dir', out], { encoding: 'utf8' });
  assert.equal(p.status, 0, p.stderr);
  // Read at the top level, where the test can read what the buttons copied.
  const o = await open(fs.readFileSync(path.join(out, 'work-with-ai.html'), 'utf8'), { picker: 'native' });
  await reportOpens(o.f);
  await o.f.click('.rail .nav[data-tab="skills"]');
  const typed = o.f.locator('#skills .sk', { has: o.f.locator('.sk-q', { hasText: 'write the weekly update for the team' }) });
  assert.equal(await typed.count(), 1, 'the retyped request has its card');
  // The skills are the person's own: no team offer sits between them, and none in the intro (Michael, 2026-12-18).
  assert.doesNotMatch(await o.f.textContent('#pane-skills'), /Book a call|Get a demo/, 'no pitch among the skills');
  for (const card of await o.f.locator('#skills .sk').all()) {
    assert.equal(await card.locator('.sk-then button', { hasText: 'Build it in your Claude' }).count(), 1, 'every skill card can be built');
  }
  await typed.locator('button', { hasText: 'Build it in your Claude' }).click();
  const ask = await o.page.evaluate(() => navigator.clipboard.readText());
  assert.match(ask, /"write the weekly update for the team"/, 'the ask names the request in the person\'s words');
  assert.match(ask, /I have typed it 8 times/);
  assert.equal(await o.f.locator('#skills', { hasText: 'teammate' }).count(), 0, 'the skill builder has no teammate link');
  clean(o);
  await o.close();
});

test('on sightlift.ai mail links become addresses to copy; in Claude they stay links', async () => {
  const site = await example();
  assert.equal(await site.f.locator('a[href^="mail"]').count(), 0);
  assert.equal(await site.f.locator('.rail .nav[data-tab="talk"]').count(), 0, 'Talk to SightLift is not in the rail');
  await site.f.click('#talkPill');
  await site.f.click('#pane-talk .mailcopy');
  assert.equal(await site.page.evaluate(() => navigator.clipboard.readText()), 'support@sightlift.ai');
  clean(site);
  await site.close();
  const framed = await open(dist('index.html'), { where: 'claude', picker: 'native' });
  assert.ok(await framed.f.locator('a[href^="mail"]').count() >= 1);
  clean(framed);
  await framed.close();
});

test('on a phone the start and the report fit the screen', async () => {
  const o = await open(dist('web.html'), { viewport: { width: 390, height: 844 } });
  const wide = () => o.f.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  assert.ok(await wide() <= 0, 'the start fits');
  await o.f.click('#example');
  await reportOpens(o.f);
  assert.ok(await wide() <= 0, 'the report fits');
  clean(o);
  await o.close();
});

// ---- The read Claude makes: the command line's count and page steps, opened in Claude ----

test('the page Claude makes from a read opens on its story, then the report with the topics Claude wrote', async () => {
  const out = path.join(root, 'out');
  const cli = path.join(here, 'cli.mjs');
  const c = spawnSync(process.execPath, [cli, 'work-with-ai', 'count', '--dir', out, path.join(claudeDir, 'projects')], { encoding: 'utf8' });
  assert.equal(c.status, 0, c.stderr);
  fs.writeFileSync(path.join(out, 'claude.json'), JSON.stringify({ topics: [{ label: 'Team updates', sentence: 'You wrote the weekly update.', titles: [1, 2] }] }));
  const p = spawnSync(process.execPath, [cli, 'work-with-ai', 'page', '--dir', out], { encoding: 'utf8' });
  assert.equal(p.status, 0, p.stderr);
  const o = await open(fs.readFileSync(path.join(out, 'work-with-ai.html'), 'utf8'), { where: 'claude', picker: 'native' });
  assert.match(await reportOpens(o.f), /8 conversations/);
  assert.match(await o.f.textContent('#pane-explore'), /Team updates/);
  // The days panel says what the read covers and how to add the rest (Michael, 2026-12-17).
  await o.f.click('.rail .nav[data-tab="explore"]');
  assert.equal(await o.f.isVisible('#reach'), true);
  assert.match(await o.f.textContent('#reachHas'), /8 Claude Code conversations from this computer/);
  assert.match(await o.f.textContent('#reachAdd'), /To add your chats, paste the line from sightlift\.ai\/free into a Claude chat, then into Claude Code again\./);
  assert.equal(await o.f.isVisible('#reachMore'), false, 'a page Claude made has no drop button');
  clean(o);
  await o.close();
});

test('in Claude a save goes through the viewer\'s own save, and a no says it did not save', async () => {
  const out = path.join(root, 'out-dl');
  const cli = path.join(here, 'cli.mjs');
  const c = spawnSync(process.execPath, [cli, 'work-with-ai', 'count', '--dir', out, path.join(claudeDir, 'projects')], { encoding: 'utf8' });
  assert.equal(c.status, 0, c.stderr);
  const p = spawnSync(process.execPath, [cli, 'work-with-ai', 'page', '--dir', out], { encoding: 'utf8' });
  assert.equal(p.status, 0, p.stderr);
  const html = fs.readFileSync(path.join(out, 'work-with-ai.html'), 'utf8');
  const o = await open(html, { where: 'claude', picker: 'native', downloads: 'accept' });
  await reportOpens(o.f);
  await o.f.click('.rail .nav[data-tab="explore"]');
  const ex = o.f.locator('#pane-explore .chart-ex').first();
  await ex.click();
  await o.f.waitForFunction(() => window.__saves.length === 1);
  const saved = await o.f.evaluate(() => window.__saves[0]);
  assert.match(saved.filename, /^sightlift-free-.+\.csv$/);
  assert.ok(saved.size > 0, 'the file has the figures in it');
  await o.f.waitForFunction(() => /^Saved as /.test(document.querySelector('#pane-explore .chart-ex').dataset.tip));
  // The person says no in the viewer's prompt: the page says so, and not that it cannot save.
  await o.f.evaluate(() => { window.__dl = 'declined'; });
  await ex.click();
  await o.f.waitForFunction(() => document.querySelector('#pane-explore .chart-ex').dataset.tip === 'Not saved.');
  clean(o);
  await o.close();
  // A viewer that does not declare downloads: the page says it cannot save there, rather than offer a link that does nothing.
  const n = await open(html, { where: 'claude', picker: 'native' });
  await reportOpens(n.f);
  await n.f.click('.rail .nav[data-tab="explore"]');
  await n.f.locator('#pane-explore .chart-ex').first().click();
  await n.f.waitForFunction(() => document.querySelector('#pane-explore .chart-ex').dataset.tip === 'This page cannot save a file here.');
  clean(n);
  await n.close();
});

test('a read in Claude Code that keeps the chats a read in chat saved shows both on one page', async () => {
  const out = path.join(root, 'out-both');
  const cli = path.join(here, 'cli.mjs');
  const savedFile = path.join(root, 'saved-read.json');
  fs.writeFileSync(savedFile, JSON.stringify({ v: 1, code: null, chats: [
    { title: 'Pricing email', updated_at: at(2), turns: 6, key: '0123456789abcdef' },
    { title: 'Board deck', updated_at: at(5), key: 'fedcba9876543210' }] }));
  const c = spawnSync(process.execPath, [cli, 'work-with-ai', 'count', '--dir', out, '--saved', savedFile, path.join(claudeDir, 'projects')], { encoding: 'utf8' });
  assert.equal(c.status, 0, c.stderr);
  const p = spawnSync(process.execPath, [cli, 'work-with-ai', 'page', '--dir', out], { encoding: 'utf8' });
  assert.equal(p.status, 0, p.stderr);
  const o = await open(fs.readFileSync(path.join(out, 'work-with-ai.html'), 'utf8'), { where: 'claude', picker: 'native' });
  await reportOpens(o.f);
  assert.equal(await o.f.isVisible('#ovGap'), false, 'the page has Claude Code, so it says nothing is missing');
  await o.f.click('.rail .nav[data-tab="explore"]');
  assert.match(await o.f.textContent('#reachHas'), /8 Claude Code conversations from this computer/);
  assert.match(await o.f.textContent('#reachHas'), /2 chats from your last read in a Claude chat: 1 counted, 1 by title alone/);
  assert.match(await o.f.textContent('#reachAdd'), /For newer chats, paste the line from sightlift\.ai\/free into a Claude chat, then into Claude Code\./);
  clean(o);
  await o.close();
});
