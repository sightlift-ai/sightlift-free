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
import { execFileSync, spawnSync } from 'node:child_process';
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
    if (where === 'site' && url === 'https://sightlift.ai/assets/film/sightlift-free-start-film-v5.mp4') return route.fulfill({ contentType: 'video/mp4', body: FILM });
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
async function reportOpens(f, drafted) {
  await f.waitForSelector('#read:not([hidden])', { timeout: 20000 });
  await f.waitForSelector('#story:not([hidden])', { timeout: 5000 });
  assert.match(await f.textContent('#stBody'), /conversation/, 'the story opens on the read');
  await f.click('#stSkip');
  await f.waitForSelector('#story', { state: 'hidden' });
  // The report opens on Skills to make when Claude drafted a skill, as in the example (Michael, 2026-12-24), then on How you stack up when it has findings,
  // else on What you work on (beta feedback, 2026-12-17; At a glance is out for now, Michael, 2026-12-21).
  const graded = await f.$eval('.rail [data-tab="grade"]', (b) => !b.hidden);
  assert.equal(await f.isVisible(drafted ? '#pane-skills' : graded ? '#pane-grade' : '#pane-explore'), true, 'Skip lands on the first tab');
  if (graded || drafted) await f.$eval('.rail [data-tab="explore"]', (b) => b.click());
  return f.textContent('#span');
}
// Show your team draws its slides one after another; the last thumbnail in place means all of them are.
const slidesDrawn = (f) => f.waitForFunction(() => { const a = [...document.querySelectorAll('#slideStrip canvas')]; return a.length > 1 && a.every((c) => c.width === 480); }, null, { timeout: 20000 });
async function choose(f, use) { await f.click(`.choice[data-use="${use}"]`); await f.waitForSelector('#spAdd:not([hidden])'); }

// ---- The start ----

test('on sightlift.ai the start loads under the site policy, with its film and no way out to itself', async () => {
  const o = await open(dist('web.html'));
  assert.equal(await o.f.getAttribute('#shVideo', 'src'), '/assets/film/sightlift-free-start-film-v5.mp4');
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

// Drops a real folder on the page by its path, as a drag from Finder does. It goes through the browser, so the browser's own rules apply.
async function dropFolder(page, dir) {
  const cdp = await page.context().newCDPSession(page);
  const data = { items: [], files: [dir], dragOperationsMask: 1 };
  for (const type of ['dragEnter', 'dragOver', 'drop']) await cdp.send('Input.dispatchDragEvent', { type, x: 600, y: 400, data });
}

// The Select window takes one folder. The step it shows must name one folder to choose, and choosing it reads the history.
test('with the Select window, the code steps name one folder, and choosing it makes a report', async () => {
  const o = await open(dist('web.html'), { picker: 'select', pick: tree(claudeDir) });
  await choose(o.f, 'code');
  const steps = (await o.f.locator('#steps li').allTextContents()).join(' ');
  assert.doesNotMatch(steps, /select everything|⌘A|Ctrl A/i, 'the Select window cannot take several items');
  assert.match(steps, /\.claude/, 'the steps name the folder to choose');
  await o.f.click('#steps .appbtn');
  assert.match(await reportOpens(o.f), /conversation/);
  assert.equal(await o.f.evaluate(() => window.__picked), 1);
  clean(o);
  await o.close();
});

// Chrome's Select window refuses every folder in ~/Library and AppData, where Cowork's is (Paul's read, 2026-12-23).
test('Cowork\'s folder is never asked for through the Select window, and dragging it in makes a report', async () => {
  const o = await open(dist('web.html'), { picker: 'select', pick: tree(claudeDir) });
  await choose(o.f, 'cowork');
  const steps = (await o.f.locator('#steps li').allTextContents()).join(' ');
  assert.match(steps, /Drag the .*local-agent-mode-sessions/);
  assert.doesNotMatch(steps, /click Select/);
  assert.equal(await o.f.locator('#spAdd [data-act="pick-folder"]').count(), 0, 'nothing on the step opens the Select window');
  assert.equal(await o.f.isVisible('#drop .well-s'), false, 'the circle does not say to click');
  await o.f.locator('#drop .well').click({ force: true });
  assert.equal(await o.f.evaluate(() => window.__picked || 0), 0);
  await dropFolder(o.page, coworkDir);
  assert.match(await reportOpens(o.f), /conversation/);
  clean(o);
  await o.close();
});

test('a person who uses both drags in Cowork\'s folder, then chooses Claude Code\'s', async () => {
  const o = await open(dist('web.html'), { picker: 'select', pick: tree(claudeDir) });
  await choose(o.f, 'both');
  assert.equal(await o.f.locator('#spAdd [data-act="pick-folder"]').count(), 0);
  await dropFolder(o.page, coworkDir);
  await o.f.waitForSelector('#start[data-src="code"] #steps .appbtn[data-act="pick-folder"]');
  assert.equal(await o.f.isVisible('#drop .well-s'), true, 'the circle takes a click again');
  await o.f.click('#drop .well');
  assert.match(await reportOpens(o.f), /9 conversations/);
  clean(o);
  await o.close();
});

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
  await reportOpens(o.f, true);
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
    // Each tab has one strip for SightLift (Michael, 2026-12-22, in place of the four places set on 2026-12-18). Asking for the call stays with Talk to SightLift.
    assert.equal(await o.f.locator('#pane-' + t + ' .team-cta:visible').count(), 1, t + ' has one strip for SightLift');
    assert.doesNotMatch(await o.f.textContent('#pane-' + t), /Book a call|Get a demo/, t + ' leaves the call to Talk to SightLift');
  }
  await o.f.click('.rail .nav[data-tab="explore"]');
  // The tab opens on the topics, a closed band for each, then the phrases, and the days come after (Michael, 2026-12-22).
  const tops = await o.f.evaluate(() => ['#work', '#phrases', '#topicChart', '#cal'].map((q) => document.querySelector(q).getBoundingClientRect().top));
  assert.deepEqual(tops, [...tops].sort((a, b) => a - b), 'topics, phrases, over time, days');
  const band = (t) => o.f.locator(`#work .wk-band[data-topic="${t}"]`);
  assert.ok(await o.f.locator('#work .wk-band').count() >= 5);
  assert.equal(await o.f.locator('#work .wk-head[aria-expanded="true"]').count(), 0, 'every band starts closed');
  assert.match(await o.f.textContent('#workTop .wk-line'), /^21% of your work in Claude is on company docs\.$/);
  assert.equal(await o.f.textContent('#workTop .wk-line .hl'), 'company docs', 'the topic wears its band\'s colour');
  await band('Company docs').locator('.wk-head').click();
  assert.equal(await band('Company docs').locator('.wk-head').getAttribute('aria-expanded'), 'true');
  assert.deepEqual(await band('Company docs').locator('.wk-sub b').allTextContents(), ['Board memo', 'Hiring plan', 'Onboarding']);
  await band('Company docs').locator('.wk-sub').first().click();
  await o.f.waitForSelector('#drill:not([hidden])');
  assert.match(await o.f.textContent('#drillHead'), /^3 conversations/, 'a subtopic opens its own conversations');
  await o.f.click('#drillClear');
  // Phrases you repeat links to Skills to make (Michael, 2026-12-22).
  await o.f.click('#pane-explore .to-skills');
  assert.equal(await o.f.isVisible('#pane-skills'), true);
  await o.f.click('.rail .nav[data-tab="explore"]');
  await band('Company docs').locator('.wk-sheet > .lnk').click();
  await o.f.waitForSelector('#drill:not([hidden])');
  assert.ok(await o.f.locator('#drill th.c-steps').count() > 0, 'a read of Claude Code has a Tools column');
  await o.f.click('#drillClear');
  // One switch counts the whole tab by tokens instead of conversations, every chart on it (Michael, 2026-12-17).
  assert.equal(await o.f.isVisible('#metricSwitch'), true);
  const firstN = () => o.f.locator('#work .wk-n').first().textContent();
  const byConv = await firstN();
  await o.f.click('#metricSwitch button[data-v="tokens"]');
  assert.equal(await o.f.textContent('#tiles .tile .k span:not(.ib) >> nth=0'), 'Tokens');
  assert.match(await firstN(), /^[\d.]+[KMB] tokens/, 'the bands count tokens');
  assert.equal(await o.f.textContent('#workTop .wk-line .hl'), (await o.f.locator('#work .wk-name').first().textContent()).toLowerCase(), 'the topic that leads is the first band');
  assert.match(await o.f.locator('#cal .legend').textContent(), /Fewer tokens/);
  await o.f.click('#metricSwitch button[data-v="conversations"]');
  assert.equal(await firstN(), byConv);
  // Each number has one home on the tab (Michael, 2026-12-22): the calendar has the week's shape, and the blue band has what was made.
  const tab = await o.f.locator('#pane-explore').innerText();
  assert.equal((tab.match(/busiest on/gi) || []).length, 1, 'the busiest day is said once');
  assert.equal((tab.match(/pieces of work/g) || []).length, 1, 'what was made is counted once');
  assert.doesNotMatch(tab, /by weekday|Output types|Where you worked/i);
  const blue = await o.f.locator('#delivTop').innerText();
  for (const one of [/pull requests?/g, /ran your tests/g]) {
    assert.equal((blue.match(one) || []).length, 1, 'the band says it: ' + one);
    assert.equal((tab.match(one) || []).length, 1, 'and nothing else on the tab does: ' + one);
  }
  // What you delivered is the end of Your work, and its Overview link opens it there (Michael, 2026-12-17).
  assert.equal(await o.f.locator('.rail .nav[data-tab="shipped"]').count(), 0, 'What you delivered has no place of its own');
  assert.equal(await o.f.isVisible('#pane-explore #shippedPart'), true);
  // A chart that an area of How you stack up judges links to it, such as Work by complexity to Sophistication (Michael, 2026-12-21).
  const links = await o.f.locator('#pane-explore h2[data-stack] .stack-link').evaluateAll((b) => b.map((x) => x.closest('h2').dataset.stack));
  assert.ok(links.length >= 3, 'the charts link to How you stack up: ' + links);
  await o.f.click('#pane-explore h2[data-stack="Sophistication"] .stack-link');
  assert.equal(await o.f.textContent('#ptitle'), 'How you stack up');
  await o.f.waitForSelector('#gradeCards .gr-area.flash[data-dim="Sophistication"] .gr-abody');
  await o.f.click('[data-dim="Sophistication"] h3 .gr-top');
  await o.f.click('.rail .nav[data-tab="explore"]');
  assert.equal((await o.f.textContent('.rail .nav[data-tab="share"]')).trim(), 'Show your team');
  // Get more from Claude: one chart card for each part of the grade the read can see, and no score anywhere (Michael, 2026-12-17).
  await o.f.click('.rail .nav[data-tab="grade"]');
  assert.equal(await o.f.textContent('#ptitle'), 'How you stack up');
  assert.match(await o.f.getAttribute('#ptip', 'data-tip'), /benchmark/, 'each tab title has its info bubble');
  // One line, up to three things to do, then a closed row for each dimension of the AI-Use Score (Michael, 2026-12-22: the five cards were too busy).
  const G = o.f.locator('#gradeCards'), AREAS = ['Efficiency', 'Sophistication', 'Reuse', 'Adoption', 'Governance'];
  const area = (d) => o.f.locator(`#gradeCards [data-dim="${d}"]`), head = (d) => area(d).locator('h3 .gr-top');
  const check = (d, t) => area(d).locator('.gr-check > .gr-top', { hasText: t });
  assert.deepEqual(await G.locator('.gr-dname').allTextContents(), AREAS);
  assert.equal(await G.locator('.gr-top[aria-expanded="true"]').count(), 0, 'everything starts closed');
  assert.equal(await G.locator('.gr-abody, .gr-cbody, .gr-chart, .gr-pill').count(), 0, 'a closed page has no charts');
  // Each area has a colour and a pattern of its own, and its sticker (Michael, 2026-12-22).
  const looks = await G.locator('.gr-area').evaluateAll((a) => a.map((x) => { const s = getComputedStyle(x); return [s.getPropertyValue('--acc').trim(), s.getPropertyValue('--pat').trim()]; }));
  for (const i of [0, 1]) assert.equal(new Set(looks.map((x) => x[i])).size, 5, 'no two areas look alike');
  assert.equal(await G.locator('.gr-area h3 .gr-stk svg').count(), 5);
  // The person's badge stands beside the things to do, as one button that says what it opens (Michael, 2026-12-22).
  assert.equal(await G.locator('.gr-top3 > .gr-badge').getAttribute('aria-label'), 'Your badge is The Strategist. Sets Claude up well, then checks the work. Share your badge.');
  // The line says what the count counts (Michael, 2026-12-21: "1 of 5 spot on" said 1 of 5 what?).
  assert.match(await G.locator('.gr-line').textContent(), /^(All \d areas of how you use Claude are working well\.|\d of \d areas of how you use Claude (is|are) working well\.|Each of the \d areas of how you use Claude has something to try\.)$/, 'one line sums up all five');
  // A pasted key comes before work to automate, and each order has the count behind it.
  assert.deepEqual(await G.locator('.gr-todo .gr-act').allTextContents(), ['Change the keys and passwords you pasted', 'Schedule “the weekly exec AI update” to run every Monday', 'Save the request you retype as a skill']);
  // The person has a skill for their other retyped request, so the order counts the one left to save (Michael, 2026-12-22).
  assert.equal(await G.locator('.gr-todo .gr-say').nth(2).textContent(), '1 request you typed from scratch in 7 conversations');
  assert.equal(await G.locator('.gr-todo .gr-say').nth(1).textContent(), '9 Mondays you asked for “the weekly exec AI update” by hand');
  assert.match(await area('Reuse').locator('.gr-state').textContent(), /^2 next steps$/);
  assert.match(await area('Adoption').locator('.gr-state').textContent(), /^On track$/);
  // An order opens to how to do it, and the keyboard stays on its row.
  await G.locator('.gr-todo .gr-top').first().click();
  assert.match(await G.locator('.gr-todo.open').textContent(), /Rotate any key/);
  assert.equal(await o.f.evaluate(() => document.activeElement.closest('.gr-todo') === document.querySelector('.gr-todo')), true, 'the row keeps the focus');
  await G.locator('.gr-todo .gr-top').first().click();
  assert.equal(await G.locator('.gr-check.open').count(), 0, 'a second click closes it');
  // Saving a retyped request as a skill is done on Skills to make, so its order links there, closed or open (Michael, 2026-12-22).
  const saved = G.locator('.gr-todo', { hasText: 'Save the request you retype as a skill' });
  assert.equal(await G.locator('.gr-go').count(), 1, 'only the order done on another tab links to it');
  assert.equal(await saved.locator('.gr-go').textContent(), 'Skills to make →');
  await saved.locator('.gr-go').click();
  assert.equal(await o.f.textContent('#ptitle'), 'Skills to make');
  assert.equal(await o.f.isVisible('#skillLead .sk-copy'), true, 'the skill to make first is there');
  await o.f.click('.rail .nav[data-tab="grade"]');
  assert.equal(await G.locator('.gr-check.open').count(), 0, 'the link does not open the row');
  await saved.locator('.gr-top').click();
  assert.equal(await saved.locator('.gr-go').count(), 1, 'an open order has the link once');
  await saved.locator('.gr-next .gr-go').click();
  assert.equal(await o.f.textContent('#ptitle'), 'Skills to make');
  await o.f.click('.rail .nav[data-tab="grade"]');
  await saved.locator('.gr-top').click();
  for (const d of AREAS) {
    await head(d).click();
    const n = await area(d).locator('.gr-check').count();
    assert.ok(n >= 1 && n <= 3, d + ' holds three checks at most');
  }
  assert.doesNotMatch(await o.f.textContent('#pane-grade'), /score|grade|\/100|spend/i);
  assert.doesNotMatch(await o.f.textContent('#pane-grade'), /How you’re doing|Open a check to see|Counted from your history|checks on track/, 'one header, no notes that say nothing');
  // An open area starts with what good looks like, beside what goes well already (credit first: beta feedback, 2026-12-18).
  assert.match(await area('Reuse').locator('.gr-abody > *').first().getAttribute('class'), /^gr-goal$/);
  assert.deepEqual(await area('Reuse').locator('.gr-goal b').allTextContents(), ['What good looks like', 'What you do well']);
  // A closed check says its number as a phrase, so no bare number is left to explain (Michael, 2026-12-22).
  assert.equal(await check('Sophistication', 'Tests in coding sessions').locator('.gr-say').textContent(), '6 of 8 coding sessions ran a test');
  assert.equal(await check('Adoption', 'Your use over time').locator('.gr-say').textContent(), 'Conversations up 100% on the 30 days before');
  // SightLift for the person's team is one strip after the Reuse band, and is in none of the person's own findings (Michael, 2026-12-22).
  assert.deepEqual(await o.f.locator('#gradeCards .gr-areas > *').evaluateAll((all) => all.map((x) => x.dataset.dim || x.id)),
    ['Efficiency', 'Sophistication', 'Reuse', 'ctaGrade', 'Adoption', 'Governance']);
  for (const own of await o.f.locator('#gradeCards .gr-area, #gradeCards .gr-top3').all()) assert.doesNotMatch(await own.textContent(), /Book a call|your (whole )?team|SightLift/i, 'no team offer inside a finding');
  const adoption = area('Adoption');
  await check('Adoption', 'Workdays with Claude').click();
  assert.equal(await adoption.locator('.gr-check.open .gr-bands > span').count(), 3, 'workdays sit on Gallup\'s bands');
  assert.equal(await adoption.locator('.gr-check.open a', { hasText: 'Gallup' }).count(), 1, 'its source is linked once');
  await check('Reuse', 'Requests you retype').click();
  assert.equal(await area('Reuse').locator('.gr-check.open .gr-next .gr-go').count(), 1, 'the check itself links to Skills to make too');
  await check('Reuse', 'Saved skills in use').click();
  assert.match(await area('Reuse').locator('.gr-check.open').textContent(), /Saved skills in use/);
  assert.equal(await area('Reuse').locator('.gr-check.open').count(), 1, 'one check open at a time');
  // Governance: keys and IDs sent, risky actions, and a mark on each connector; sensitive work and turned-down calls are gone.
  const govCard = area('Governance');
  assert.match(await govCard.textContent(), /Secrets and IDs in your messages[\s\S]*Risky actions in Claude Code/);
  await check('Governance', 'Secrets and IDs').click();
  assert.match(await govCard.locator('.gr-check.open').textContent(), /Rotate any key/);
  assert.match(await govCard.locator('.gr-check.open .gr-found').textContent(), /Found in[\s\S]*Keys and passwords/, 'the conversation with the key is named');
  assert.doesNotMatch(await govCard.textContent(), /Sensitive work|turned down/);
  // Governance counts the work Claude does in the person's tools, with no marks to set (Michael, 2026-12-21), and asks for more of it, never less (Michael, 2026-12-22).
  await check('Governance', 'Work Claude does in your tools').click();
  const gov = govCard.locator('.gr-check.open');
  assert.doesNotMatch(await gov.textContent(), /safe or unsafe|Unsafe/);
  assert.equal(await gov.locator('.gr-conn button').count(), 0, 'no buttons to mark a connector');
  assert.ok(await gov.locator('.gr-conn .gr-conn-bar').count() > 0, 'each connector draws its reads and changes');
  assert.match(await gov.textContent(), /19 things Claude did for you in HubSpot, Gmail,? and Slack/);
  assert.match(await gov.locator('.gr-next').textContent(), /^Try this.*Google Calendar, ask it to book the meeting too\./);
  assert.match(await gov.textContent(), /11 changes[\s\S]*Look-ups only/);
  assert.doesNotMatch(await o.f.textContent('#pane-grade'), /ask before Claude|\d to check|Check this/, 'no step slows Claude down');
  await check('Efficiency', 'Model and thinking fit').click();
  assert.match(await area('Efficiency').locator('.gr-check.open').textContent(), /thinking/i, 'Model choice shows the thinking level too');
  // A role at the start of an ask is a tip in its own check, never a fault (Michael, 2026-12-18).
  await check('Sophistication', 'How big tasks start').click();
  assert.match(await area('Sophistication').locator('.gr-check.open .gr-tip').textContent(), /^TipYou opened \d+ conversations? with/);
  await check('Governance', 'Secrets and IDs').click();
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
    window.SLCount.grade = (r, a) => {
      const g = was(r, a);
      g.cards.forEach((c) => { c.kind = 'strength'; });
      g.dims.forEach((d) => { d.fix = 0; d.look = 0; });
      return Object.assign(g, { todos: [], top: null });
    };
  });
  await o.f.click('#example');
  await reportOpens(o.f, true);
  assert.equal((await o.f.textContent('.rail .nav[data-tab="grade"]')).trim(), 'How you stack up');
  await o.f.click('.rail .nav[data-tab="grade"]');
  assert.equal(await o.f.textContent('#ptitle'), 'How you stack up');
  assert.equal(await o.f.textContent('#gradeCards .gr-line'), 'All 5 areas of how you use Claude are working well.');
  assert.equal(await o.f.isHidden('#gradeNote'), true, 'the line says it once');
  assert.equal(await o.f.locator('#gradeCards .gr-todo').count(), 0, 'nothing to do, so no list');
  assert.deepEqual(await o.f.locator('#gradeCards .gr-state').allTextContents(), Array(5).fill('On track'));
  clean(o);
  await o.close();
});

// The example with Claude's drafts taken out of it, as for a person who repeats too little to have one.
const noDrafts = (f) => f.evaluate(() => {
  const at = document.getElementById('sl-sample'), made = JSON.parse(at.textContent);
  delete made.claude.skills; delete made.claude.skill;
  at.textContent = JSON.stringify(made);
});
async function undrafted(opts) {
  const o = await open(dist('web.html'), opts);
  await noDrafts(o.f);
  await o.f.click('#example');
  await reportOpens(o.f);
  return o;
}

// sightlift.ai/free promises how you really use Claude, then skills to use it better, and the story keeps that order (Michael, 2026-12-24).
test('with a skill drafted, the story goes from how the person works to their skills, and opens the report on them', async () => {
  const o = await example();
  await o.f.click('#railStory');
  await o.f.waitForSelector('#story:not([hidden])');
  const n = await o.f.locator('#stProg i').count(), seen = [];
  for (let i = 0; i < n; i++) { seen.push(await o.f.textContent('#stBody')); if (i < n - 1) await o.f.press('#story', 'ArrowRight'); }
  assert.deepEqual(seen.map((t) => (/^(An example|Your badge|One thing to change|You keep asking for this|SightLift drafted a skill for it|Your skill library)/.exec(t) || [t])[0]),
    ['An example', 'Your badge', 'One thing to change', 'You keep asking for this', 'SightLift drafted a skill for it', 'Your skill library']);
  assert.match(seen[2], /9.*Mondays you asked for “the weekly exec AI update” by hand/, 'the change is about how they work');
  assert.doesNotMatch(seen.join(' '), /password|pasted/, 'a pasted password is not in a story about working better (Michael, 2026-12-24)');
  assert.match(seen[3], /You typed this 7 times/);
  assert.match(seen[4], /Next time, say “turn this call into CRM notes”/);
  assert.match(seen[4], /What the skill does/);
  assert.match(seen[5], /2 skills and 1 agent, drafted from your work/);
  assert.match(seen[5], /Nothing is saved until you say so\./);
  await o.f.click('#stBody .st-next');
  await o.f.waitForSelector('#story', { state: 'hidden' });
  assert.equal(await o.f.textContent('#ptitle'), 'Skills to make', 'its card opens the report on the skills');
  await o.f.click('.rail .nav[data-tab="grade"]');
  assert.match(await o.f.textContent('#pane-grade'), /Change the keys and passwords you pasted/, 'and it stays the report\'s to say');
  // What other people get is the story without a skill or a change in it.
  await o.f.click('.rail .nav[data-tab="share"]');
  const names = (await o.f.locator('#slideStrip button').evaluateAll((a) => a.map((b) => b.getAttribute('aria-label')))).join(', ');
  assert.doesNotMatch(names, /One thing to change|keep asking|drafted|library/i);
  clean(o);
  await o.close();
});

test('with nothing to change and no badge, the skills still come after more than the topics', async () => {
  const o = await open(dist('web.html'));
  await o.f.evaluate(() => { const real = SLCount.grade; SLCount.grade = (r, a) => Object.assign(real(r, a), { badge: null, top: null, habit: null, best: null }); });
  await o.f.click('#example');
  await o.f.waitForSelector('#story:not([hidden])');
  assert.equal(await o.f.locator('#stProg i').count(), 5);
  await o.f.press('#story', 'ArrowRight');
  assert.match(await o.f.textContent('#stBody'), /thank/i);
  await o.f.press('#story', 'ArrowRight');
  assert.match(await o.f.textContent('#stBody'), /^You keep asking for this/);
  clean(o);
  await o.close();
});

test('with no skill drafted, the story plays every screen, and its one thing to change is the report\'s first and stays out of Share', async () => {
  const o = await undrafted();
  await o.f.click('#railStory');
  await o.f.waitForSelector('#story:not([hidden])');
  const n = await o.f.locator('#stProg i').count();
  assert.equal(n, 6, 'one opening, the phrases, a moment, the badge, one thing to change, and How you stack up (Michael, 2026-12-22)');
  // The opening draws the topics, each as big as its share, so no second screen repeats them.
  const orbs = await o.f.$$eval('#stBody .st-orb', (xs) => xs.map((x) => ({ says: x.textContent, wide: x.offsetWidth })));
  assert.equal(orbs.length, 6);
  assert.equal(orbs[0].says, 'Company docs21%');
  assert.deepEqual(orbs.map((x) => x.wide), orbs.map((x) => x.wide).sort((a, b) => b - a), 'a bigger share is a bigger circle');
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
  assert.match(ph, /call transcript into CRM notes\s*in 7 conversations/);
  assert.doesNotMatch(ph, /skill/i, 'a phrase is a habit, not a skill to make (Michael, 2026-12-21)');
  // The badge comes before the change, with up to three things the person already does well, in their checks' own words.
  const badge = seen.findIndex((s) => /^Your badge/.test(s));
  assert.ok(badge > 0 && badge < seen.indexOf(grade), 'the badge comes before what to change');
  assert.equal(seen[badge], 'Your badgeThe StrategistSets Claude up well, then checks the work.Claude tests its workYour big asks start clearYou work with Claude like a seasoned userThe Strategist');
  assert.ok(!seen.some((s) => /skill you need|A skill for|Keep going/.test(s)), 'the skill to make stays in the report');
  assert.match(grade, /Change the keys and passwords you pasted\.Out of 42 conversations checked/, 'the change is the report\'s first thing to do, in the same words');
  // The last screen is How you stack up, with no pitch box (Michael, 2026-12-21): it says what was graded, where to start, and that the report shows how.
  const last = seen[seen.length - 1];
  assert.equal(seen.findIndex((s) => /^How you stack up/.test(s)), seen.length - 1, 'How you stack up is the last screen, and the only one');
  assert.ok(seen.indexOf(grade) < seen.length - 1, 'the one change comes before it');
  assert.match(last, /areas of how you use Claude/, 'it says what the count counts');
  assert.doesNotMatch(last, /Next up|pasted/, 'the screen before it said what to change, so it does not say it again');
  assert.match(await o.f.textContent('#stBody .gr-over-t.start'), /^Governance.*Start here$/, 'its tag points at the same area');
  assert.match(last, /See how to do more/, 'its card says the report shows how');
  assert.ok(!seen.some((s) => /AI-native|Book a call|spot on|grade/i.test(s)), 'no pitch box, no bare count, and no grading');
  assert.ok(!seen.some((s) => /worth of tokens/.test(s)), 'the spend screen stays out');
  assert.equal(await o.f.locator('#stBody .st-dims .gr-over-t').count(), 5, 'the five tiles are on it');
  // A next step is a soft orange; red is kept for what can't wait, such as the keys this person pasted (Michael, 2026-12-22).
  const tiles = await o.f.$$eval('#stBody .st-dims .gr-over-t', (xs) => xs.map((x) => ({ name: x.querySelector('b').textContent, says: x.querySelector('.gr-pill').textContent,
    urgent: x.classList.contains('urgent'), tint: getComputedStyle(x).getPropertyValue('--st').trim() })));
  assert.deepEqual(tiles.filter((x) => x.urgent).map((x) => x.name), ['Governance']);
  const steps = tiles.filter((x) => /next step/.test(x.says) && !x.urgent);
  assert.ok(steps.length > 0 && steps.every((x) => x.tint === '#E58A3C'), JSON.stringify(tiles));
  // The tray stays white on a computer set to dark, so the words on it stay dark.
  await o.page.emulateMedia({ colorScheme: 'dark' });
  assert.deepEqual(await o.f.$$eval('#stBody .st-dims .gr-over-t b', (xs) => [...new Set(xs.map((x) => getComputedStyle(x).color))]), ['rgb(43, 39, 34)'], 'the area names can be read in dark mode');
  await o.page.emulateMedia({ colorScheme: 'light' });
  assert.ok(await o.f.locator('#stBody .gr-over-t.start .gr-over-tag').count() <= 1, 'one tile at most says Start here');
  // Its card opens the report on How you stack up.
  await o.f.click('#stBody .st-next');
  await o.f.waitForSelector('#story', { state: 'hidden' });
  assert.equal(await o.f.textContent('#ptitle'), 'How you stack up', 'the card opens the report on How you stack up');
  assert.match(await o.f.locator('#gradeCards .gr-todo').first().textContent(), /Change the keys and passwords you pasted/, 'where the first thing to do is the one the story named');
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
  const names = await o.f.locator('#slideStrip button').evaluateAll((a) => a.map((b) => b.getAttribute('aria-label')));
  assert.ok(!names.some((x) => /One thing to change/.test(x)), 'Share offers no change: ' + names.join(', '));
  assert.equal(names.filter((x) => /How you stack up/.test(x)).length, 1, 'Share offers How you stack up once: ' + names.join(', '));
  clean(o);
  await o.close();
});

// With one area working well, its tile once stretched across the whole slide, under a headline that counts five (Michael, 2026-12-22).
test('the shared How you stack up slide shows every area it counts, side by side, however few are working well', async () => {
  const p = await browser.newPage({ viewport: { width: 1280, height: 860 } });
  for (const [well, says] of [[['Adoption'], '1 of 5 areas of how you use Claude is working well.'], [['Efficiency', 'Adoption'], '2 of 5 areas of how you use Claude are working well.'], [[], '']]) {
    const o = await open(dist('web.html'));
    await o.f.evaluate((names) => {
      const src = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'src'), all = SLCount.grade;
      window.__pics = [];
      Object.defineProperty(HTMLImageElement.prototype, 'src', { ...src, set(v) { if (/^data:image\/svg\+xml;charset/.test(v)) window.__pics.push(decodeURIComponent(v.slice(v.indexOf(',') + 1))); src.set.call(this, v); } });
      SLCount.grade = (r, a) => { const g = all(r, a); g.dims.forEach((d) => { if (!names.includes(d.name)) d.fix = d.fix || 1; }); return g; };
    }, well);
    await o.f.click('#example');
    await reportOpens(o.f, true);
    await o.f.click('.rail .nav[data-tab="share"]');
    await slidesDrawn(o.f);
    const pics = (await o.f.evaluate(() => window.__pics)).filter((x) => /class="[^"]*gr-over-t /.test(x));
    clean(o);
    await o.close();
    if (!well.length) { assert.equal(pics.length, 0, 'with nothing working well there is no such slide'); continue; }
    assert.ok(pics.length >= 1, 'the slide was drawn');
    await p.setContent('<!DOCTYPE html>' + pics.pop());
    assert.equal((await p.textContent('.snap-root .st-big')).trim(), says);
    const tiles = await p.$$eval('.snap-root .gr-over-t', (xs) => xs.map((x) => { const r = x.getBoundingClientRect(); return { name: x.querySelector('b').textContent, w: Math.round(r.width), top: Math.round(r.top), pill: x.querySelectorAll('.gr-pill').length, bar: Math.round(x.querySelector('.gr-over-seg').getBoundingClientRect().bottom) }; }));
    assert.deepEqual(tiles.map((t) => t.name), ['Efficiency', 'Sophistication', 'Reuse', 'Adoption', 'Governance']);
    assert.deepEqual(tiles.filter((t) => t.pill).map((t) => t.name), well, 'only an area working well has a mark');
    for (const k of ['top', 'bar']) assert.equal(new Set(tiles.map((t) => t[k])).size, 1, 'the tiles line up: ' + k);
    assert.ok(Math.max(...tiles.map((t) => t.w)) - Math.min(...tiles.map((t) => t.w)) <= 1, 'the tiles are one width: ' + tiles.map((t) => t.w));
  }
  await p.close();
});

// The PDF goes to other people, so what the person should change stays out of it, as it stays out of Share.
// Its pages are pictures, so the test reads what is drawn into them: each screen, or each card where a browser cannot draw the screens.
test('the badge, the slides and the PDF of the story hold nothing the person should change', async () => {
  // A count of next steps, not the words alone: the example's own phrases have "next steps" in them.
  // How you stack up names every area, because its headline counts them all, and the badge names only its own.
  const FIX = /One thing to change|Next up|Start here|\d next steps?|to fix|to try|pasted|Connect /, OTHERS = /Reuse|Governance/;
  // The strips for SightLift stay on the page: nothing a person saves or copies has their words (Michael, 2026-12-22).
  const PITCH = /SightLift (finds|maps|merges|for teams)|your team|whole company|every team/i;
  const read = async (how, noScreens) => {
    const o = await example({ downloads: 'accept' });
    await o.f.evaluate((off) => {
      window.__drawn = [];
      window.__badge = [];
      const src = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'src'), fill = CanvasRenderingContext2D.prototype.fillText;
      Object.defineProperty(HTMLImageElement.prototype, 'src', { ...src, set(v) {
        if (off) { src.set.call(this, 'data:image/svg+xml,broken'); return; }
        const doc = new DOMParser().parseFromString(decodeURIComponent(v.slice(v.indexOf(',') + 1)), 'image/svg+xml');
        doc.querySelectorAll('style').forEach((e) => e.remove());
        window.__drawn.push(doc.documentElement.textContent);
        src.set.call(this, v);
      } });
      // A badge is a square. Only the person's own leaves the page, drawn at 2160; the other four each name an area.
      CanvasRenderingContext2D.prototype.fillText = function (t, ...at) {
        const { width: w, height: h } = this.canvas;
        if (w !== h) window.__drawn.push(t); else if (w === 2160) window.__badge.push(t);
        return fill.call(this, t, ...at);
      };
    }, noScreens);
    await o.f.click('.rail .nav[data-tab="share"]');
    await slidesDrawn(o.f);
    const badge = (await o.f.evaluate(() => window.__badge)).join('\n') + '\n' + await o.f.textContent('#badgeWords');
    assert.match(badge, /The Strategist/, how + ': the badge was read');
    assert.doesNotMatch(badge, FIX, how + ': something to fix is on the badge');
    assert.doesNotMatch(badge, OTHERS, how + ': an area that is not working well yet is on the badge');
    assert.doesNotMatch(badge, PITCH, how + ': the strip for SightLift is on the badge');
    const n = await o.f.locator('#slideStrip button').count();
    assert.equal(await o.f.textContent('#pdfSub'), `All ${n} slides above, in one PDF.`, how);
    await o.f.click('#deckPdf');
    await o.f.waitForFunction(() => window.__saves.length === 1, null, { timeout: 20000 });
    await o.f.waitForFunction(() => !document.getElementById('pdfStatus').hidden);
    assert.match(await o.f.textContent('#pdfStatus'), new RegExp(`^Saved as sightlift-free-my-story-with-claude-.*\\.pdf, ${n} pages\\.$`), how + ': a page for each slide shown, and no other');
    const drawn = (await o.f.evaluate(() => window.__drawn)).join('\n');
    assert.doesNotMatch(drawn, FIX, how + ': something to fix is on it');
    assert.doesNotMatch(drawn, PITCH, how + ': the strip for SightLift is on a slide or in the PDF');
    assert.match(drawn, /3 of 5 areas of how (you|I) use/, how + ': it still says how many areas work well');
    for (const area of ['Efficiency', 'Sophistication', 'Reuse', 'Adoption', 'Governance']) assert.ok(drawn.includes(area), how + ': ' + area + ' is one of the five');
    return o;
  };
  const cards = await read('cards', true);
  // Where a browser cannot draw the badge's screen, its Copy to share takes the badge's own picture, not a card about something else.
  await cards.f.evaluate(() => { window.__badge = []; });
  await cards.f.click('#railStory');
  await cards.f.waitForSelector('#story:not([hidden])');
  while (!/^Your badge/.test(await cards.f.textContent('#stBody'))) await cards.f.press('#story', 'ArrowRight');
  await cards.f.click('#stActs .st-btn');
  await cards.f.waitForFunction(() => window.__badge.includes('The Strategist'));
  clean(cards);
  await cards.close();
  const o = await read('screens', false);
  // The story on screen still tells the person what to do next.
  await o.f.click('#railStory');
  await o.f.waitForSelector('#story:not([hidden])');
  const said = [];
  const n = Number(/\/ (\d+)/.exec(await o.f.textContent('#stCount'))[1]);
  for (let i = 0; i < n; i++) { said.push(await o.f.textContent('#stBody')); if (i < n - 1) await o.f.press('#story', 'ArrowRight'); }
  assert.ok(said.some((x) => /One thing to change/.test(x)) && /Your skill library/.test(said[n - 1]), 'the story keeps the change, and ends on the skills');
  clean(o);
  await o.close();
});

// One strip for SightLift on each tab, after the finding it builds on: the person's own read, then what SightLift does with the same thing for a team (Michael, 2026-12-22).
const CTAS = [['grade', 'ctaGrade'], ['explore', 'ctaWork'], ['skills', 'ctaSkills'], ['share', 'ctaShare']];
const ctaLines = (f) => f.evaluate(() => Object.fromEntries([...document.querySelectorAll('.team-cta')].map((c) => [c.id, c.querySelector('p').textContent])));
// How many lines the headline takes, by its height.
const headLines = (f, id) => f.$eval(`#${id} .tc-h`, (h) => Math.round(h.getBoundingClientRect().height / parseFloat(getComputedStyle(h).lineHeight)));
test('each tab has one strip for SightLift, in its own words, with a link that carries nothing from the read', async () => {
  const o = await example({ viewport: { width: 1280, height: 860 } });
  const heads = [], links = [], from = { grade: '[data-dim="Reuse"]', explore: '#workPanel', skills: '#skillPanel', share: '#shFull' };
  for (const [tab, id] of CTAS) {
    await o.f.click(`.rail .nav[data-tab="${tab}"]`);
    assert.equal(await o.f.locator(`#pane-${tab} .team-cta:visible`).count(), 1, tab + ' has one');
    assert.equal(await o.f.locator(`${from[tab]} + #${id}`).count(), 1, tab + ': it follows what it talks about');
    const a = o.f.locator(`#${id} a`);
    assert.equal(await a.count(), 1);
    assert.equal(await a.getAttribute('href'), 'https://sightlift.ai/for-companies?src=work-with-ai', tab + ': the link says where from, and nothing else');
    assert.equal(await a.getAttribute('target'), '_blank');
    assert.equal(await a.getAttribute('rel'), 'noopener noreferrer');
    assert.ok(await o.f.$eval(`#${id} img`, (i) => i.src.startsWith('data:image/webp;base64,') && i.naturalWidth > 0), tab + ': its picture is in the page');
    heads.push(await o.f.textContent(`#${id} .tc-h`));
    links.push(await a.textContent());
  }
  assert.equal(new Set(heads).size, 4, 'each tab has its own headline');
  assert.equal(new Set(links).size, 4, 'and its own link');
  assert.deepEqual(await ctaLines(o.f), {
    ctaWork: 'Your biggest topic is company docs. SightLift maps your whole company’s topics across Claude, ChatGPT, and Gemini.',
    ctaGrade: 'You keep retyping one request. SightLift finds what your whole team repeats and turns it into skills everyone can use.',
    ctaSkills: 'The 4 above are for your own Claude. SightLift merges a team’s best versions into one skill and keeps it current.',
    ctaShare: 'You earned The Strategist badge. SightLift finds what your best AI users do and helps you teach it to the whole company.' });
  // A band that opens and closes draws the tab again, and the strip stays one, in its place.
  await o.f.click('.rail .nav[data-tab="grade"]');
  await o.f.click('#gradeCards [data-dim="Reuse"] h3 .gr-top');
  assert.equal(await o.f.locator('[data-dim="Reuse"].open + #ctaGrade').count(), 1);
  assert.equal(await o.f.locator('#pane-grade .team-cta').count(), 1);
  // No strip is in a panel that saves as a picture or a file, a band to share, or the story.
  assert.equal(await o.f.locator('.panel .team-cta, .snd .team-cta, #story .team-cta, #start .team-cta').count(), 0);
  // Two lines at most for a headline, down to a small phone.
  for (const width of [1440, 1280, 1000, 768, 390, 360]) {
    await o.page.setViewportSize({ width, height: 860 });
    for (const [tab, id] of CTAS) {
      await o.f.$eval(`.rail .nav[data-tab="${tab}"]`, (b) => b.click());
      const n = await headLines(o.f, id);
      assert.ok(n >= 1 && n <= 2, `${tab} at ${width}: ${n} lines`);
      assert.ok(await o.f.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `${tab} fits at ${width}`);
    }
  }
  clean(o);
  await o.close();
});

test('a topic named for a product or a company keeps its capital inside a sentence, and any other loses it', async () => {
  for (const [label, said] of [['SightLift Free', 'SightLift Free'], ['LinkedIn posts', 'LinkedIn posts'], ['Slack updates', 'Slack updates'], ['Claude setup', 'Claude setup'],
    ['CRM notes', 'CRM notes'], ['Sales emails', 'sales emails']]) {
    const o = await open(dist('web.html').replaceAll('"label":"Company docs"', JSON.stringify({ label }).slice(1, -1)));
    await o.f.click('#example');
    await reportOpens(o.f, true);
    assert.match(await o.f.textContent('#ctaWork p'), new RegExp('^Your biggest topic is ' + said + '\\.'));
    clean(o);
    await o.close();
  }
});

test('the strips for SightLift say only what the read backs, on one with nothing to fix and one with little history', async () => {
  // Nothing to fix, then no Reuse band and no badge.
  for (const [drop, grade, share] of [[false, 'Claude already does some of your repeat work.', 'You earned The Strategist badge.'],
    [true, 'This report covers your own repeat work.', 'Your story shows how one person works with Claude.']]) {
    const o = await open(dist('web.html'));
    await o.f.evaluate((off) => {
      const real = SLCount.grade;
      SLCount.grade = (r, a) => {
        const g = real(r, a);
        g.dims.forEach((d) => { d.fix = d.look = 0; d.checks.forEach((c) => { c.kind = 'strength'; }); });
        if (off) { g.dims = g.dims.filter((d) => d.name !== 'Reuse'); g.badge = null; }
        return Object.assign(g, { todos: [], top: null });
      };
    }, drop);
    await o.f.click('#example');
    await reportOpens(o.f, true);
    const said = await ctaLines(o.f);
    assert.ok(said.ctaGrade.startsWith(grade + ' SightLift '), said.ctaGrade);
    assert.ok(said.ctaShare.startsWith(share + ' SightLift '), said.ctaShare);
    assert.equal(await o.f.locator(drop ? '.gr-areas > #ctaGrade:last-child' : '[data-dim="Reuse"] + #ctaGrade').count(), 1);
    clean(o);
    await o.close();
  }
  // Two conversations, one of which ran a skill: no topics from Claude, no skill to make, and few checks.
  const talk = (n, asks) => ({ name: uuid(n) + '.jsonl', text: session(n, asks) });
  const o = await open(dist('web.html'), { picker: 'select', pick: { name: '.claude', kids: [{ name: 'projects', kids: [{ name: '-Users-me-app', kids: [
    talk(1, ['plan the offsite', '<command-name>/weekly-update</command-name>']), talk(2, ['rename the export file'])] }] }] } });
  await choose(o.f, 'code');
  await o.f.click('#steps .appbtn');
  await reportOpens(o.f);
  for (const [tab, id] of CTAS) {
    const b = o.f.locator(`.rail .nav[data-tab="${tab}"]`);
    assert.equal(await b.isVisible(), true, tab + ' is there on a small read');
    await b.click();
    assert.equal(await o.f.locator(`#pane-${tab} .team-cta:visible`).count(), 1, tab + ' has its strip on a small read');
    assert.match(await o.f.textContent(`#${id} p`), /^[A-Z][^.]+\. SightLift [^.]+\.$/, tab + ': one sentence on the person, one on SightLift');
  }
  assert.equal(await o.f.isVisible('#skillPanel'), false);
  assert.match(await o.f.textContent('#ctaSkills p'), /^What you have here runs in your own Claude\. /);
  assert.equal(await o.f.locator('#skillHave + #ctaSkills').count(), 1, 'with none to make, it follows the skills they have');
  clean(o);
  await o.close();
});

// Show your team shares three things: the person's badge, a slide, and the full story (Michael, 2026-12-22).
test('the badge opens Show your team, where it is a picture to post in front of the other four', async () => {
  const o = await example({ downloads: 'accept' });
  await o.f.click('.rail .nav[data-tab="grade"]');
  await o.f.click('.gr-badge');
  assert.equal(await o.f.textContent('#ptitle'), 'Show your team');
  await slidesDrawn(o.f);
  assert.doesNotMatch(await o.f.textContent('#pane-share'), /skill for|agent for|teammate/i, 'no skill for a teammate here');
  // The three to share, then the strip for SightLift, last (Michael, 2026-12-22).
  assert.deepEqual(await o.f.locator('#pane-share h2').allTextContents(), ['Your badge is The Strategist.', 'Share a slide from your story.', 'Share the full story.', 'Spread what works to every team.']);
  const B = o.f.locator('#badgeTurn .snd-b'), front = () => o.f.locator('#badgeTurn .snd-b[data-off="0"]').getAttribute('aria-label');
  assert.equal(await B.count(), 5);
  assert.equal(await front(), 'The Strategist, your badge, in front');
  assert.equal(await o.f.textContent('#badgeWhy'), 'All 3 of your Sophistication checks are on track.');
  assert.deepEqual(await B.locator('canvas').evaluateAll((a) => a.map((c) => c.width === c.height && c.width >= 1080)), Array(5).fill(true), 'each is a square big enough to post');
  // What is copied or saved is what is shown: the picture in front, and the words under it.
  assert.match(await o.f.textContent('#badgeWords'), /^My badge with Claude: The Strategist\. /);
  const shown = await o.f.evaluate(() => new Promise((ok) => document.querySelector('.snd-b[data-off="0"] canvas').toBlob((b) => ok(b.size), 'image/png')));
  await o.f.click('#saveBadge');
  await o.f.waitForFunction(() => window.__saves.length === 1);
  const saved = await o.f.evaluate(() => window.__saves[0]);
  assert.match(saved.filename, /^sightlift-free-my-badge-.+\.png$/);
  assert.equal(saved.size, shown);
  await o.f.waitForFunction(() => /^Saved as /.test(document.getElementById('badgeStatus').textContent));
  // An arrow, an arrow key or a click brings another to the front. It says who it goes to, and only the person's own can leave.
  const high = await o.f.locator('#shBadge').evaluate((e) => e.offsetHeight);
  await o.f.click('#badgeTurn .next');
  assert.equal(await front(), 'The Automator, in front');
  assert.equal(await o.f.textContent('#badgeH'), 'The Automator');
  assert.match(await o.f.textContent('#badgeWhy'), /strongest area is Reuse/);
  assert.equal(await o.f.isVisible('#copyBadge'), false);
  assert.equal(await o.f.isVisible('#badgeWords'), false);
  assert.equal(await o.f.locator('#shBadge').evaluate((e) => e.offsetHeight), high, 'what is under the band does not jump');
  await o.f.press('#badgeTurn .next', 'ArrowRight');
  assert.equal(await front(), 'The Daily Driver, in front');
  await o.f.click('#badgeBack');
  assert.equal(await front(), 'The Strategist, your badge, in front');
  assert.equal(await o.f.isVisible('#copyBadge'), true);
  // The slides open on the thank-you one, and each says what of the person's is on it.
  assert.match(await o.f.getAttribute('#card', 'aria-label'), /thank you/);
  assert.equal(await o.f.textContent('#slideNote'), 'It shows counts from your history. Nothing you wrote is on it.');
  await o.f.click('#slidePrev');
  assert.match(await o.f.textContent('#slideName'), /^In your own words · 2 of 5$/);
  assert.match(await o.f.textContent('#slideNote'), /quotes words you typed/);
  await o.f.locator('#slideStrip button').first().click();
  assert.equal(await o.f.isDisabled('#slidePrev'), true, 'the first slide has none before it');
  assert.match(await o.f.textContent('#slideNote'), /names the topics Claude gave/);
  await o.f.locator('#slideStrip button').nth(3).click();
  assert.match(await o.f.textContent('#slideName'), /^Your badge · 4 of 5$/);
  assert.equal(await o.f.textContent('#slideNote'), 'Your badge is counted from your history. Nothing you wrote is on it.');
  assert.equal(await o.f.locator('#slideStrip [aria-current="true"]').count(), 1);
  await o.f.click('#saveImage');
  await o.f.waitForFunction(() => window.__saves.length === 2);
  assert.match((await o.f.evaluate(() => window.__saves[1])).filename, /^sightlift-free-my-story-.+\.png$/);
  clean(o);
  await o.close();
});

test('a read with no badge shares its slides and its story, with no empty place for one', async () => {
  const o = await open(dist('web.html'));
  await o.f.evaluate(() => { const real = SLCount.grade; SLCount.grade = (r, a) => Object.assign(real(r, a), { badge: null }); });
  await o.f.click('#example');
  await reportOpens(o.f, true);
  await o.f.click('.rail .nav[data-tab="grade"]');
  assert.equal(await o.f.locator('.gr-badge').count(), 0);
  assert.equal(await o.f.locator('.gr-top3').evaluate((e) => getComputedStyle(e).gridTemplateColumns.split(' ').length), 1);
  await o.f.click('.rail .nav[data-tab="share"]');
  await slidesDrawn(o.f);
  assert.equal(await o.f.isVisible('#shBadge'), false);
  assert.equal(await o.f.isVisible('#shSlides'), true);
  clean(o);
  await o.close();
});

// Reuse was called working well for a person with no skill, scheduled task or connector in use (Michael, 2026-12-22). The example is graded here as such
// a read, then as one from chat only, where none of the three can be seen. Everything the page says of Reuse has to agree.
test('Reuse with nothing in use is never said to work well: not in the story, the report, or what is shared', async () => {
  const WELL = /working well|On track|All good|Claude handles your repeat work|You save what you repeat/;
  for (const [kind, mark, found] of [
    ['idle', 'None found yet', 'No skills, scheduled tasks or connectors in use, and no request you type over and over.'],
    ['chat', 'Not in this read', 'Chat history does not show whether you use skills, scheduled tasks or connectors.']]) {
    const o = await open(dist('web.html'));
    await noDrafts(o.f);
    await o.f.evaluate((kind) => {
      const real = SLCount.grade;
      SLCount.grade = (r, a) => {
        const f = Object.assign({}, r.grade.features, { skillsUsed: 0, scheduled: 0, connectors: 0, kinds: [], connected: ['email', 'meetings'], weekly: [] });
        return real(Object.assign({}, r, { retyped: [], tasks: [], connect: { apps: [], have: [] }, grade: Object.assign({}, r.grade, { features: f, savedSkills: null }) },
          kind === 'chat' ? { sources: { chat: 42 } } : {}), Object.assign({}, a, { skills: [], connect: [], session: { memory: true, web_search: true, connectors: 3, skills: 7 } }));
      };
      // The words drawn into each shared slide, as its picture is made.
      window.__drawn = [];
      const src = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'src');
      Object.defineProperty(HTMLImageElement.prototype, 'src', { ...src, set(v) {
        const doc = new DOMParser().parseFromString(decodeURIComponent(v.slice(v.indexOf(',') + 1)), 'image/svg+xml');
        doc.querySelectorAll('style').forEach((e) => e.remove());
        window.__drawn.push(doc.documentElement.textContent);
        src.set.call(this, v);
      } });
    }, kind);
    await o.f.click('#example');
    await o.f.waitForSelector('#story:not([hidden])');
    for (let n = await o.f.locator('#stProg i').count(); n > 1; n--) {
      assert.doesNotMatch(await o.f.textContent('#stBody'), /The Automator|You save what you repeat|Claude handles/, kind);
      await o.f.click('#stNext');
    }
    // The story's last screen: a tile that says none was found, or no tile where the read could not see.
    const tiles = await o.f.$$eval('#stBody .gr-over-t', (xs) => xs.map((x) => [x.querySelector('b').textContent, x.className, x.querySelector('.gr-pill').textContent, x.querySelectorAll('.gr-over-seg .strength').length]));
    const tile = tiles.filter((t) => t[0] === 'Reuse')[0], well = tiles.filter((t) => / strength| look/.test(t[1])).length;
    if (kind === 'chat') assert.equal(tile, undefined, 'an area the read cannot see has no tile');
    else { assert.match(tile[1], / none$/); assert.deepEqual(tile.slice(2), [mark, 0]); }
    const line = (at) => o.f.textContent(at).then((t) => t.trim()), says = well + ' of ' + tiles.length + ' areas of how you use Claude ' + (well === 1 ? 'is' : 'are') + ' working well.';
    assert.equal(await line('#stBody .st-big'), says, kind + ': the line counts the tiles in view');
    await o.f.press('#story', 'Escape');
    await o.f.waitForSelector('#story', { state: 'hidden' });
    await o.f.click('.rail .nav[data-tab="grade"]');
    assert.equal(await line('#gradeCards .gr-line'), says, kind + ': the report and the story say the same');
    const R = o.f.locator('.gr-area[data-dim="Reuse"]');
    assert.equal(await R.locator('.gr-state').textContent(), mark);
    assert.equal(await R.locator('.gr-state .gi').count(), 0, 'no green check');
    await R.locator('h3 .gr-top').click();
    assert.equal(await R.locator('.gr-goal div', { hasText: 'What this read found' }).locator('p').textContent(), found);
    assert.doesNotMatch(await R.textContent(), WELL, kind);
    assert.equal(await o.f.locator('.gr-todo', { hasText: /skill|connect|schedul/i }).count(), 0, 'nothing to do is made up');
    // On a phone the open band keeps to the width of the page: its sentence once stretched every band past it.
    await o.page.setViewportSize({ width: 390, height: 844 });
    const [band, page] = await o.f.$eval('#gradeCards .gr-areas', (e) => [Math.max(...[...e.children].map((x) => x.offsetWidth)), e.parentElement.clientWidth]);
    assert.ok(band <= page, kind + ': a band is ' + band + ' wide on a page of ' + page);
    await o.page.setViewportSize({ width: 1280, height: 860 });
    await o.f.click('.rail .nav[data-tab="share"]');
    await slidesDrawn(o.f);
    const drawn = await o.f.evaluate(() => window.__drawn.filter((t) => /How you stack up/.test(t)));
    assert.ok(drawn.length >= 1, kind + ': the shared slide was read');
    drawn.forEach((t) => assert.doesNotMatch(t, /None found yet|Not in this read|next step|to try/, kind + ': the shared slide says nothing of what an area lacks'));
    // A small read may judge only an area or two. Its headline says what is true of those, on two lines at most, on a phone too.
    if (kind === 'idle') {
      await o.f.evaluate(() => { const all = SLCount.grade; SLCount.grade = (r, a) => { const g = all(r, a); return Object.assign(g, { dims: g.dims.filter((d) => window.__only.includes(d.name)) }); }; });
      for (const [only, says] of [[['Reuse'], 'This read found nothing to change.'], [['Governance'], 'One area has something to try.'], [['Reuse', 'Governance'], '1 of 2 areas has something to try.']]) {
        await o.f.evaluate((x) => { window.__only = x; }, only);
        await o.f.click('#railStory', { timeout: 5000 });
        await o.f.waitForSelector('#story:not([hidden])');
        for (let n = await o.f.locator('#stProg i').count(); n > 1; n--) await o.f.click('#stNext');
        await o.page.setViewportSize({ width: 390, height: 844 });
        const [t, lines] = await o.f.$eval('#stBody .st-big', (e) => [e.textContent, Math.round(e.offsetHeight / parseFloat(getComputedStyle(e).lineHeight))]);
        assert.equal(t, says);
        assert.ok(lines <= 2, says + ' runs to ' + lines + ' lines');
        await o.page.setViewportSize({ width: 1280, height: 860 });
        await o.f.press('#story', 'Escape');
        await o.f.waitForSelector('#story', { state: 'hidden' });
      }
    }
    clean(o);
    await o.close();
  }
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
  await o.f.click('#work .wk-band[data-topic="LinkedIn posts"] .wk-head');
  await o.f.click('#work .wk-band[data-topic="LinkedIn posts"] .wk-sheet > .lnk');
  await o.f.waitForSelector('#drill:not([hidden])');
  assert.match(await o.f.textContent('#drillHead'), /^3 conversations/, 'every counted chat has a row');
  assert.equal(await o.f.locator('.dv-older').count(), 0);
  const msgs = await o.f.$$eval('#drillRows td.c-prompts', (tds) => tds.map((t) => t.textContent.trim()).sort());
  assert.deepEqual(msgs, ['3', '3', '6'], 'each row shows the messages counted: by Claude for a chat it read, from the turns for the rest');
  assert.equal(await o.f.locator('#drill .c-steps').count(), 0, 'a view of chats alone has no Tools column');
  await o.f.click('#drillClear');
  // A topic of chats known only by title draws no complexity and no output from its titles.
  const board = o.f.locator('#work .wk-band[data-topic="Board work"]');
  await board.locator('.wk-head').click();
  assert.match(await board.textContent(), /Chats known by title/);
  assert.ok(!/Code/.test(await board.textContent()), 'a title-only chat gets no output');
  assert.ok(!/Code change/.test(await o.f.textContent('#delivTop')), 'nor does the count of what was made');
  await board.locator('.wk-sheet > .lnk').click();
  await o.f.waitForSelector('#drill:not([hidden])');
  assert.match(await o.f.textContent('.dv-older'), /3 chats in this view are known by title only/);
  clean(o);
  await o.close();
});

test('each card copies a brief Claude can build from, with where to save it', async () => {
  const o = await example();
  await o.f.click('.rail .nav[data-tab="skills"]');
  assert.equal(await o.f.locator('#pane-skills .sk-copy:visible').count(), 1, 'one skill leads, and the rest are closed');
  for (const h of await o.f.locator('#skills .sk-row .gr-top').all()) await h.click();
  const build = await o.f.locator('#pane-skills button:visible', { hasText: 'Copy for Claude' }).elementHandles();
  assert.ok(build.length >= 3, 'the lead, the skills and the agent each have the button');
  const briefs = [];
  for (const b of build) {
    await b.click();
    briefs.push(await o.page.evaluate(() => navigator.clipboard.readText()));
  }
  assert.ok(briefs.some((b) => b.includes('~/.claude/skills/')), 'a skill brief says where to save it');
  assert.ok(briefs.some((b) => b.includes('~/.claude/agents/')), 'an agent brief says where to save it');
  for (const b of briefs) assert.ok(b.length > 400, 'a brief carries its steps and file, not a title alone');
  assert.match(await o.f.textContent('#skillLead .sk-status'), /^Copied\. Paste it into Claude/);
  assert.deepEqual(await o.f.locator('#skillLead .sk-flow li').evaluateAll((a) => a.map((x) => x.className)), ['done', 'now', '', ''], 'the four icons mark how far the copy got');
  clean(o);
  await o.close();
});

// Michael, 2026-12-22: the tab offered the same work in more than one card, and cut a phrase off in the middle.
test('Skills to make leads with one skill, offers no work twice, and shows what already runs once', async () => {
  const o = await example();
  await o.f.click('.rail .nav[data-tab="skills"]');
  assert.equal(await o.f.locator('#pane-skills .gr-line').textContent(), 'Start with the request you type most.');
  assert.equal(await o.f.locator('#skillLead .sk-flow li').count(), 4, 'the steps are four icons');
  // Michael, 2026-12-22: "7×" did not say what it counted.
  assert.equal(await o.f.locator('#skillLead .sk-was .sk-k').textContent(), 'You typed this 7 times');
  assert.doesNotMatch(await o.f.textContent('#pane-skills'), /\d×/);
  // Each row says whether it is a skill or an agent (Michael, 2026-12-22).
  const tags = await o.f.locator('#skills .sk-row').evaluateAll((a) => a.map((r) => [r.classList.contains('k-agent') ? 'Agent' : 'Skill', r.querySelector('.gr-state').textContent]));
  assert.ok(tags.some((t) => t[0] === 'Agent') && tags.some((t) => t[0] === 'Skill'));
  for (const [kind, tag] of tags) assert.equal(tag, kind);
  const rows = await o.f.locator('#skills .sk-row .gr-act').allTextContents();
  assert.equal(new Set(rows).size, rows.length, 'each row names other work');
  assert.ok(!rows.concat(await o.f.textContent('#skillLead')).some((t) => /AI usage update/i.test(t)), 'work a skill already does is not offered again');
  const phrases = await o.f.locator('#pane-skills .sk-say, #pane-skills .sk-bub, #pane-skills .gr-act').evaluateAll((a) => a.map((x) => x.firstChild.textContent));
  for (const t of phrases) assert.doesNotMatch(t, /\b(and|into|the|to|for|with|of|from)[,…]*”?$/i, 'no phrase stops on a small word: ' + t);
  const have = o.f.locator('#skillHave .sk-row');
  assert.equal(await have.count(), 1, 'what already runs is one row');
  assert.equal(await have.locator('.gr-abody').isHidden(), true, 'closed while there is a skill to make');
  assert.equal(await have.locator('.gr-say').textContent(), 'You use 2 skills regularly');
  assert.equal(await have.locator('.gr-state').count(), 0, 'no tag beside it');
  await have.locator('.gr-top').click();
  assert.match(await have.textContent(), /You have a skill for this\. Ask for exec-ai-update by name/);
  clean(o);
  await o.close();
});

test('where the browser blocks the copy, the text opens selected', async () => {
  const o = await example();
  await o.f.click('.rail .nav[data-tab="skills"]');
  await o.f.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: () => Promise.reject(new Error('blocked')) } });
    document.execCommand = () => false;
  });
  await o.f.click('#skillLead .sk-copy');
  await o.f.waitForSelector('#skillLead .sk-peek[open]');
  assert.match(await o.f.textContent('#skillLead .sk-status'), /blocked the copy/);
  assert.equal(await o.f.evaluate(() => String(getSelection()).trim() === document.querySelector('#skillLead .sk-peek pre').textContent.trim()), true, 'all of it is selected');
  clean(o);
  await o.close();
});

// Beta feedback on 0.0.23 (2026-12-15): Claude drafted skills for other work, so the requests the person retyped had no draft,
// and their cards showed one line of text where the build button goes.
test('a request retyped with no draft from Claude still gets a skill to make', async () => {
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
  const typed = o.f.locator('#skillLead', { has: o.f.locator('.sk-bub', { hasText: 'write the weekly update for the team' }) });
  assert.equal(await typed.count(), 1, 'the retyped request comes first');
  // The skills are the person's own: no team offer sits between them (Michael, 2026-12-18). The one strip comes after the last (Michael, 2026-12-22).
  assert.doesNotMatch(await o.f.textContent('#skillPanel'), /Book a call|Get a demo|team’s/, 'no pitch among the skills');
  assert.equal(await o.f.locator('#skillPanel + #ctaSkills').count(), 1);
  for (const row of await o.f.locator('#skills .sk-row').all()) {
    assert.equal(await row.locator('.sk-copy').count(), 1, 'every row can be copied for Claude');
  }
  await typed.locator('button', { hasText: 'Copy for Claude' }).click();
  const ask = await o.page.evaluate(() => navigator.clipboard.readText());
  assert.match(ask, /"write the weekly update for the team"/, 'the ask names the request in the person\'s words');
  assert.match(ask, /I have typed it 8 times/);
  assert.equal(await o.f.locator('#pane-skills', { hasText: 'teammate' }).count(), 0, 'the skill builder has no teammate link');
  clean(o);
  await o.close();
});

test('the support address is a mail link on every page, on sightlift.ai and in Claude', async () => {
  const mail = 'mailto:support@sightlift.ai?subject=SightLift%20Free';
  for (const o of [await open(dist('web.html')), await open(dist('index.html'), { where: 'claude', picker: 'native' })]) {
    const foot = o.f.locator('#start .site-foot a[href^="mailto:"]').first();
    assert.equal(await foot.isVisible(), true);
    assert.equal((await foot.innerText()).trim(), 'support@sightlift.ai');
    assert.deepEqual([...new Set(await o.f.locator('a[href^="mailto:"]').evaluateAll((all) => all.map((a) => a.getAttribute('href'))))], [mail]);
    clean(o);
    await o.close();
  }
  const site = await example();
  assert.equal(await site.f.locator('.rail .nav[data-tab="talk"]').count(), 0, 'Talk to SightLift is not in the rail');
  await site.f.click('#talkPill');
  assert.deepEqual(await site.f.locator('#pane-talk a[href^="mailto:"]').allInnerTexts(), ['Tell us what you think', 'Get help']);
  clean(site);
  await site.close();
});

// The bar of tabs ran off the right edge from 768 to 850px and from 1100 to 1230px (Michael, 2026-12-22), and on GitHub's Linux at 1280px too.
test('the bar of tabs fits the window at every width, on every tab, in wide letters too', async () => {
  const o = await open(dist('web.html'));
  await o.f.click('#example');
  await o.f.waitForSelector('#stSkip:visible');
  await o.f.click('#stSkip');
  const widths = [1440, 1280, 1230, 1160, 1100, 1000, 900, 850, 800, 768];
  let seen = 0;
  for (const letters of ['as they come', 'wide']) {
    if (letters === 'wide') await o.f.evaluate(() => { document.head.appendChild(document.createElement('style')).textContent = '.rail b, .rail .nav { letter-spacing: 1px !important; }'; });
    for (const tab of ['grade', 'explore', 'skills', 'share']) {
      for (const width of widths) {
        await o.page.setViewportSize({ width, height: 860 });
        // The tab is opened from the page, since a click waits for the bar to stop moving.
        const bar = await o.f.locator('.rail').evaluate((r, name) => new Promise((done) => {
          r.querySelector(`.nav[data-tab="${name}"]`).click();
          requestAnimationFrame(() => requestAnimationFrame(() => {
            const right = (q) => Math.max(...[...r.querySelectorAll(q)].filter((e) => e.offsetWidth).map((e) => e.getBoundingClientRect().right));
            done({ over: document.documentElement.scrollWidth - document.documentElement.clientWidth, spare: Math.round(r.querySelector('.rail-foot').getBoundingClientRect().left - right('.nav[data-tab]')),
              inside: right('.rail-foot > .nav') <= r.getBoundingClientRect().right, tabs: [...r.querySelectorAll('.nav[data-tab] span')].filter((e) => e.offsetWidth > 40).length, tall: r.offsetHeight, steps: r.className });
          }));
        }), tab);
        const at = `${tab} at ${width}px, letters ${letters}: ${JSON.stringify(bar)}`;
        assert.equal(bar.over, 0, 'nothing runs off the side, ' + at);
        assert.ok(bar.inside, 'the buttons stay in the bar, ' + at);
        assert.ok(bar.spare >= 0, 'no tab runs under the buttons, ' + at);
        assert.equal(bar.tabs, 4, 'every tab keeps its name, ' + at);
        assert.equal(bar.tall, 52, 'the bar stays one line, ' + at);
        seen += 1;
      }
    }
  }
  assert.equal(seen, 80);
  // With room again, the bar takes back what it gave up.
  await o.f.evaluate(() => document.head.lastElementChild.remove());
  await o.page.setViewportSize({ width: 768, height: 860 });
  await o.f.waitForSelector('.rail.fit2');
  await o.page.setViewportSize({ width: 1440, height: 860 });
  await o.f.waitForSelector('.rail:not(.fit2)');
  assert.equal((await o.f.locator('.rail [data-act="more"]').textContent()).trim(), 'Add more history', 'its name is whole for a screen reader');
  clean(o);
  await o.close();
});

test('on a phone the start and the report fit the screen', async () => {
  const o = await open(dist('web.html'), { viewport: { width: 390, height: 844 } });
  const wide = () => o.f.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  assert.ok(await wide() <= 0, 'the start fits');
  await o.f.click('#example');
  await reportOpens(o.f, true);
  assert.ok(await wide() <= 0, 'the report fits');
  await o.f.evaluate(() => document.querySelector('.rail [data-tab="explore"]').click());
  await o.f.locator('#work .wk-head').first().click();
  assert.ok(await wide() <= 0, 'What you work on fits, with a topic open');
  for (const [tab, name] of [['grade', 'How you stack up'], ['share', 'Show your team']]) {
    await o.f.$eval(`.rail .nav[data-tab="${tab}"]`, (b) => b.click());
    if (tab === 'share') await slidesDrawn(o.f);
    assert.ok(await wide() <= 0, name + ' fits');
  }
  clean(o);
  await o.close();
});

test('on a phone the chart over time says its headline in two lines, and "Partial" is whole and uncovered', async () => {
  for (const width of [390, 360]) {
    const o = await open(dist('web.html'), { viewport: { width, height: 844 } });
    await o.f.click('#example');
    await reportOpens(o.f, true);
    let marked = 0;
    const press = (mode, v) => o.f.$eval(`.toggle[data-mode="${mode}"] [data-v="${v}"]`, (b) => b.click());
    for (const view of ['own', 'auto', 'both']) for (const metric of ['conversations', 'tokens']) for (const by of ['topics', 'outputs']) {
      await press('view', view); await press('metric', metric); await press('timeby', by);
      const s = await o.f.evaluate(() => {
        const P = document.getElementById('timePanel'), f = P.querySelector('.find'), svg = P.querySelector('#topicChart:not([hidden]) svg, #outputChart:not([hidden]) svg');
        if (!P.offsetParent || !svg) return null;
        const box = (e) => e.getBoundingClientRect(), edge = box(svg), plot = Math.min(...[...svg.querySelectorAll('.grid')].map((g) => box(g).top));
        return { says: f.textContent, lines: Math.round(box(f).height / parseFloat(getComputedStyle(f).lineHeight)),
          parts: [...svg.querySelectorAll('text.part')].map(box).map((r) => r.left >= edge.left && r.right <= edge.right && r.top >= edge.top && r.bottom <= plot + 1) };
      });
      if (!s) continue;
      const at = [width, view, metric, by].join(' ') + ': ' + JSON.stringify(s);
      assert.ok(s.lines <= 2, at);
      assert.ok(s.parts.every(Boolean), at);
      marked += s.parts.length;
    }
    assert.ok(marked > 0, 'the example has a partial week to mark');
    clean(o);
    await o.close();
  }
});

test('a picture of a slide has no box shadow, which Safari draws as a dark slab beside the shape', async () => {
  const o = await open(dist('web.html'));
  await o.page.evaluate(() => {
    window.__pics = [];
    const src = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'src');
    Object.defineProperty(HTMLImageElement.prototype, 'src', { ...src, set(v) { if (/^data:image\/svg\+xml;charset/.test(v)) window.__pics.push(decodeURIComponent(v.slice(v.indexOf(',') + 1))); src.set.call(this, v); } });
  });
  await o.f.click('#example');
  await reportOpens(o.f, true);
  await o.f.$eval('.rail .nav[data-tab="share"]', (b) => b.click());
  await slidesDrawn(o.f);
  const pics = (await o.page.evaluate(() => window.__pics)).filter((x) => x.includes('snap-root'));
  assert.ok(pics.length >= 5, pics.length + ' slides drawn');
  const p = await browser.newPage();
  for (const pic of pics) {
    await p.setContent('<!DOCTYPE html>' + pic);
    assert.deepEqual(await p.evaluate(() => [...document.querySelectorAll('.snap-root *')].flatMap((e) => ['', '::before', '::after'].filter((q) => getComputedStyle(e, q || null).boxShadow !== 'none').map((q) => e.className + q))), []);
  }
  await p.close();
  clean(o);
  await o.close();
});

test('a folder read in the page counts what the command line counts: its skills, scheduled tasks and subagent tokens too', async () => {
  const dir = path.join(root, 'whole', '.claude'), proj = path.join(dir, 'projects', '-Users-me-app');
  for (let i = 0; i < 12; i++) write(path.join(proj, uuid(i) + '.jsonl'), session(1 + i * 2, ['draft the board memo ' + i, 'make it shorter']));
  // Two subagents of one conversation whose files are the same size: both count.
  for (const n of [1, 2]) write(path.join(proj, uuid(1), 'subagents', `agent-${n}.jsonl`), session(3, ['a subagent prompt']).replace('"input_tokens":4000', `"input_tokens":${n}000`));
  const def = (kind, name) => write(path.join(dir, kind, name, 'SKILL.md'), `---\nname: ${name}\ndescription: Use for ${name}.\n---\nDo it.\n`);
  def('skills', 'board-memo');
  def('scheduled-tasks', 'morning-brief');
  const out = path.join(root, 'whole-out');
  execFileSync(process.execPath, [path.join(here, 'cli.mjs'), 'work-with-ai', 'count', '--dir', out, dir]);
  const line = JSON.parse(fs.readFileSync(path.join(out, 'read.json'), 'utf8')).read;
  const o = await open(dist('web.html'), { picker: 'none' });
  await o.page.evaluate(() => {
    const W = window.Worker;
    window.Worker = function (...a) { const w = new W(...a); w.addEventListener('message', (e) => { if (e.data.type === 'result') window.__read = JSON.parse(JSON.stringify(e.data.result)); }); return w; };
  });
  await choose(o.f, 'code');
  await o.f.setInputFiles('#folderPicker', dir);
  await reportOpens(o.f);
  const page = await o.page.evaluate(() => window.__read);
  assert.ok(JSON.stringify(line.savedSkills).includes('board-memo'), 'the command line finds the skill');
  assert.equal(line.scheduled.length, 1);
  for (const k of ['conversations', 'savedSkills', 'skillsUsed', 'scheduled', 'models', 'steps', 'span', 'sources', 'grade']) assert.deepEqual(page[k], line[k], k);
  clean(o);
  await o.close();
});

test('a read with nothing tagged says so, fits a phone with a long address for a title, and names every day', async () => {
  const dir = path.join(root, 'untagged', '.claude');
  for (let i = 0; i < 12; i++) write(path.join(dir, 'projects', '-Users-me-app', uuid(i) + '.jsonl'), session(i * 2, ['https://example.com/' + 'a'.repeat(120) + i, 'このレポートを要約してください ' + i]));
  const o = await open(dist('web.html'), { picker: 'none', viewport: { width: 375, height: 844 } });
  await choose(o.f, 'code');
  await o.f.setInputFiles('#folderPicker', dir);
  await reportOpens(o.f);
  const says = await o.f.innerText('#pane-explore');
  assert.match(says, /has not tagged your conversations yet/);
  assert.match(says, /None tagged yet/);
  assert.doesNotMatch(says, /held 0|Claude tagged/, 'it holds twelve conversations');
  assert.ok(await o.f.evaluate(() => document.documentElement.scrollWidth - innerWidth) <= 0, 'the page fits');
  assert.equal(await o.f.$$eval('#cal button', (bs) => bs.filter((b) => !/\w{3}, \w{3} \d+: /.test(b.getAttribute('aria-label') || '')).length), 0, 'every day says its date and count');
  clean(o);
  await o.close();
});

test('dark mode looks the same from the computer\'s setting as from the page\'s own', async () => {
  const [sys, own] = await Promise.all(['dark', 'light'].map(async (colorScheme) => {
    const o = await open(dist('web.html'));
    await o.page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
    if (colorScheme === 'light') await o.f.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
    await o.f.click('#example');
    await reportOpens(o.f, true);
    return o;
  }));
  const paint = (o) => o.f.evaluate(() => [...document.querySelectorAll('body *')].filter((e) => e.offsetParent).map((e) => {
    const c = getComputedStyle(e);
    return [e.tagName + (e.id && '#' + e.id) + '.' + e.className, c.color, c.backgroundColor, c.borderTopColor].join(' ');
  }));
  for (const tab of ['grade', 'explore', 'skills', 'share']) {
    for (const o of [sys, own]) await o.f.$eval(`.rail .nav[data-tab="${tab}"]`, (b) => b.click());
    if (tab === 'share') await Promise.all([slidesDrawn(sys.f), slidesDrawn(own.f)]);
    const [a, b] = [await paint(sys), await paint(own)];
    assert.ok(a.length > 50, tab + ' is drawn');
    assert.deepEqual(a.filter((x) => !b.includes(x)), [], tab + ': a dark rule is missing its other half');
    assert.deepEqual(b.filter((x) => !a.includes(x)), [], tab + ': a dark rule is missing its other half');
  }
  for (const o of [sys, own]) { clean(o); await o.close(); }
});

test('on a phone each story screen fits, with its words inside their shapes and the badge at full size', async () => {
  const o = await open(dist('web.html'), { viewport: { width: 390, height: 844 } });
  await o.f.click('#example');
  await o.f.waitForSelector('#story:not([hidden])');
  const n = await o.f.locator('#stProg i').count();
  for (let i = 0; i < n; i++) {
    const s = await o.f.evaluate(() => {
      const box = (e) => e.getBoundingClientRect(), inside = (a, b) => a.left >= b.left - 1 && a.right <= b.right + 1 && a.top >= b.top - 1 && a.bottom <= b.bottom + 1;
      const words = (e) => { const r = document.createRange(); r.selectNodeContents(e); return box(r); };
      const out = [...document.querySelectorAll('#stBody .st-orb b, #stBody .st-msg b, #stBody .st-proof li, #stBody .gr-over-t .gr-pill')]
        .filter((e) => !inside(words(e), box(e.closest('.st-orb, .st-msg, .st-proof li, .gr-over-t')))).map((e) => e.textContent);
      const art = document.querySelector('#stBody .bdg-art');
      return { says: document.getElementById('stBody').textContent.slice(0, 40), wide: document.documentElement.scrollWidth - innerWidth, out,
        room: box(document.getElementById('stActs')).top - box(document.getElementById('stBody')).bottom, badge: art && art.offsetWidth };
    });
    assert.ok(s.wide <= 0 && s.room >= 0, s.says + ': ' + JSON.stringify(s));
    assert.deepEqual(s.out, [], s.says + ': words run out of their shape');
    if (s.badge !== null) assert.ok(s.badge >= 150, 'the badge is ' + s.badge + ' wide');
    if (i < n - 1) await o.f.press('#story', 'ArrowRight');
  }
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
  const ex = o.f.locator('#pane-explore .chart-ex:visible').first();
  await ex.click();
  await o.f.waitForFunction(() => window.__saves.length === 1);
  const saved = await o.f.evaluate(() => window.__saves[0]);
  assert.match(saved.filename, /^sightlift-free-.+\.csv$/);
  assert.ok(saved.size > 0, 'the file has the figures in it');
  await o.f.waitForFunction(() => /^Saved as /.test([...document.querySelectorAll('#pane-explore .chart-ex')].find((x) => x.offsetParent).dataset.tip));
  // The person says no in the viewer's prompt: the page says so, and not that it cannot save.
  await o.f.evaluate(() => { window.__dl = 'declined'; });
  await ex.click();
  await o.f.waitForFunction(() => [...document.querySelectorAll('#pane-explore .chart-ex')].find((x) => x.offsetParent).dataset.tip === 'Not saved.');
  clean(o);
  await o.close();
  // A viewer that does not declare downloads: the page says it cannot save there, rather than offer a link that does nothing.
  const n = await open(html, { where: 'claude', picker: 'native' });
  await reportOpens(n.f);
  await n.f.click('.rail .nav[data-tab="explore"]');
  await n.f.locator('#pane-explore .chart-ex:visible').first().click();
  await n.f.waitForFunction(() => [...document.querySelectorAll('#pane-explore .chart-ex')].find((x) => x.offsetParent).dataset.tip === 'This page cannot save a file here.');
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

// Michael, 2026-12-22: a tool the person brings to Claude by hand shows in How you stack up, with its page in Claude one click away.
function shopHistory(dir) {
  for (let d = 1; d <= 5; d++) {
    write(path.join(dir, 'projects', '-Users-me-shop', uuid(50 + d) + '.jsonl'),
      session(d, ['why is this order late', 'it is this one https://admin.shopify.com/store/secret-store/orders/98765']));
  }
  return dir;
}
async function seesConnect(o, job) {
  await o.f.click('.rail .nav[data-tab="grade"]');
  const row = o.f.locator('#pane-grade .gr-check', { hasText: /Tools to connect|Connect Shopify/ }).first();
  await row.locator('button').first().click();
  const text = await row.textContent();
  assert.match(text, /conversations where you brought Shopify to Claude by hand/);
  assert.ok(text.includes(job), text);
  const link = row.locator('a[href^="https://claude.ai/directory/80917cb7-"]');
  assert.equal(await link.isVisible(), true);
  assert.equal(await link.textContent(), 'Add Shopify in Claude');
  assert.equal(await link.getAttribute('target'), '_blank');
  assert.doesNotMatch(await o.f.content(), /secret-store|98765/, 'the link the person pasted is nowhere on the page');
  // "2 next steps", never "2 to fix" (Michael, 2026-12-22), in the report, the story and what the person shares.
  assert.match(await o.f.textContent('#pane-grade'), /\d next steps?(?!\w)/);
  assert.doesNotMatch(await o.f.evaluate(() => document.body.textContent.replace(/<script[\s\S]*/, '')), /\d+ to fix|To fix/);
  assert.doesNotMatch(await o.f.textContent('#pane-share'), /Shopify/, 'what the person shares never names the tool');
}

test('a tool the person brings to Claude by hand is suggested on the page Claude makes, with what Claude could do in it', async () => {
  const dir = shopHistory(path.join(root, 'shop')), out = path.join(root, 'shop-out'), cli = path.join(here, 'cli.mjs');
  assert.equal(spawnSync(process.execPath, [cli, 'work-with-ai', 'count', '--dir', out, path.join(dir, 'projects')]).status, 0);
  write(path.join(out, 'claude.json'), JSON.stringify({ topics: [{ label: 'Store orders', sentence: 'You chased late orders.', titles: [1, 2, 3, 4, 5] }],
    connect: [{ tool: 'Shopify', theirs: true, conversations: [1, 2, 3, 4, 5], job: 'read your orders and products from Shopify', listed: true, connected: false }] }));
  const p = spawnSync(process.execPath, [cli, 'work-with-ai', 'page', '--dir', out], { encoding: 'utf8' });
  assert.equal(p.status, 0, p.stderr);
  const o = await open(fs.readFileSync(path.join(out, 'work-with-ai.html'), 'utf8'), { where: 'claude', picker: 'native' });
  await reportOpens(o.f);
  await seesConnect(o, 'Claude can read your orders and products from Shopify. Add it from Claude\'s plugins menu.');
  if (process.env.SHOT) await o.page.screenshot({ path: process.env.SHOT, fullPage: true });
  clean(o);
  await o.close();
});

test('the page that reads a dropped folder itself makes the same suggestion, in its worker, with no request', async () => {
  const o = await open(dist('web.html'), { picker: 'select', pick: tree(shopHistory(path.join(root, 'shop-drop', '.claude'))) });
  await choose(o.f, 'code');
  await o.f.click('#steps .appbtn');
  await reportOpens(o.f);
  await seesConnect(o, 'Claude can open Shopify itself once it is connected.');
  clean(o);
  await o.close();
});

// Michael, 2026-12-22: Claude's file preview turns scripts off, and the finished page showed a start screen whose buttons did nothing.
test('with scripts off the page says to open it in a browser, and shows no start screen; with them on it says nothing', async () => {
  const said = 'This preview can\'t run the page.';
  for (const name of ['page.html', 'index.html']) {
    const context = await browser.newContext({ javaScriptEnabled: false, viewport: { width: 375, height: 700 } }), p = await context.newPage();
    await p.setContent(dist(name));
    assert.equal(await p.locator('.nojs h1').textContent(), said, name);
    assert.equal(await p.locator('.nojs').isVisible(), true, name);
    assert.match(await p.locator('.nojs p').textContent(), /Open the file in your browser to see your report\./);
    assert.equal(await p.locator('#start').isVisible(), false, name + ' shows no dead start');
    assert.equal(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth).catch(() => true), true, 'it fits a phone');
    await context.close();
  }
  assert.doesNotMatch(dist('web.html'), /<noscript/, 'sightlift.ai serves a page, not a file');
  const o = await open(dist('index.html'), { where: 'claude', picker: 'native' });
  assert.equal(await o.f.locator('.nojs').count(), 0);
  assert.equal(await o.f.isVisible('#example'), true);
  assert.equal(await o.f.isVisible('#shVid'), false, 'with no film there, the start shows no empty frame for one');
  for (const width of [480, 710, 760, 790]) {
    await o.page.setViewportSize({ width, height: 900 });
    const past = await o.f.evaluate(() => [...document.querySelectorAll('.choice')].filter((c) => {
      const words = document.createRange();
      return [...c.querySelectorAll('b, .ch-sub')].some((e) => { words.selectNodeContents(e); return words.getBoundingClientRect().right > c.getBoundingClientRect().right - 10; });
    }).map((c) => c.textContent));
    assert.deepEqual(past, [], `at ${width}, about as wide as Claude's side panel, every card holds its words`);
  }
  clean(o);
  await o.close();
});
