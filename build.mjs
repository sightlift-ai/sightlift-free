// Builds the page: page.html with count.js and the Jakarta font inlined,
// so the page is one file that asks no other host for anything.
import fs from 'node:fs';
import { strip, leftover } from './strip_comments.mjs';

const here = new URL('.', import.meta.url);
const text = (p) => fs.readFileSync(new URL(p, here), 'utf8');
const font = fs.readFileSync(new URL('fonts/jakarta-latin.woff2', here)).toString('base64');
// The connectors a read can suggest come first, so the count finds the list wherever it runs: in the page or in its worker.
const count = text('connectors.js') + '\n' + text('count.js');
if (count.includes('</script')) throw new Error('count.js and connectors.js must not hold a closing script tag');
// Function replacements, because count.js holds `$&`, which a string replacement would expand.
let html = text('page.html').replace('@JAKARTA@', () => font).replace('@COUNT@', () => count);
// The page only reads: it calls nothing that writes, deletes, or runs a program.
const writes = html.match(/\.(writeFile|appendFile|rm|rmdir|rename|copyFile|mkdir|trashItem|openPath)\(|childProcess|\bpty\b|\.shell\b/);
if (writes) throw new Error('the page calls ' + writes[0] + ', and the page only reads');
if (html.includes('—')) throw new Error('the page holds an em dash');
// The links out are sightlift.ai/for-companies, the demo on sightlift.ai's homepage, sightlift.ai/free, and the Anthropic pages the grade cites, and the one mail link is support's,
// each opened only by a click (D4, D28, D31);
// the page itself requests nothing, and neither link carries anything from the read.
const links = html.match(/https?:\/\/(?!www\.w3\.org)[^\s"'<>)]*/g) || [];
// The checks each link the page they are judged by, or the place to do what they ask (count.js, GRADE_SOURCES), opened only by a click, carrying nothing from the read:
// an Anthropic page, Gallup's survey of AI use at work, or Harmonic Security's report on what employees paste into AI tools,
// the published research the benchmarks cite (Michael, 2026-12-18 and 2026-12-21).
await import(new URL('count.js', here));
const sources = Object.values(globalThis.SLCount.GRADE_SOURCES).map((x) => x[1]);
if (sources.some((u) => !/^https:\/\/(platform\.claude\.com|code\.claude\.com|support\.claude\.com|claude\.com|claude\.ai|www\.anthropic\.com|www\.gallup\.com|www\.harmonic\.security)\/[^?#]*(#[\w-]+)?$/.test(u))) throw new Error('a grade source is not an Anthropic page, Gallup or Harmonic Security');
const OUT = ['https://sightlift.ai/for-companies?src=work-with-ai', 'https://sightlift.ai/?src=work-with-ai#demo', 'https://sightlift.ai/free', 'https://sightlift.ai/free/start',
  // A connector's own page in Claude, which count.js finishes with an id from the directory (toConnect), opened only by a click.
  'https://claude.ai/directory/', ...sources];
if (links.some((u) => !OUT.includes(u))) throw new Error('the page names another host');
const mails = html.match(/mailto:[^\s"'<>)]*/g) || [];
if (mails.some((u) => u !== 'mailto:support@sightlift.ai?subject=SightLift%20Free')) throw new Error('the page names another mail link');
if (/\b(fetch|sendBeacon|XMLHttpRequest|WebSocket|EventSource)\b/.test(html)) throw new Error('the page makes a request');
if (html.split('@READ@').length !== 2) throw new Error('the page must hold @READ@ once');
// Each script must parse, so a slipped quote fails here and not in a person's browser.
for (const [, js] of html.matchAll(/<script>([\s\S]*?)<\/script>/g)) {
  try { new Function(js.replace('@READ@', 'null').replace('@SAMPLE@', 'null').replace('@VIDEO@', 'null')); } catch (err) { throw new Error('a script on the page does not parse: ' + err.message); }
}
// The page ships without its comments and indentation, which the source keeps for the people who read it.
// strip_comments.mjs takes out every HTML, CSS and JS comment; it reads strings, template literals and regular expressions,
// stops on a script that does not parse before or after, and keeps Cloudflare's email_off markers.
// The holes the command line fills stand in as strings meanwhile, so each script it reads parses.
const HOLES = ['@READ@', '@SAMPLE@', '@VIDEO@'];
const filled = (page) => HOLES.reduce((p, h) => p.replace(h, () => `"@@hole${h}@@"`), page);
const holed = (page) => HOLES.reduce((p, h) => p.replace(`"@@hole${h}@@"`, () => h), page);
// Then each line loses its leading spaces, and blank lines go. Nothing else changes, so the page works the same.
// No script holds a template literal or a string that runs across lines, which is what makes this safe; the parse check below proves it.
const slim = (page) => page.split('\n').map((l) => l.trimStart()).filter(Boolean).join('\n');
const full = html;
html = slim(holed(strip(filled(html), '.html')));
for (const [, js] of html.matchAll(/<script>([\s\S]*?)<\/script>/g)) {
  try { new Function(js.replace('@READ@', 'null').replace('@SAMPLE@', 'null').replace('@VIDEO@', 'null')); } catch (err) { throw new Error('a slimmed script does not parse: ' + err.message); }
}
fs.mkdirSync(new URL('dist/', here), { recursive: true });
// dist/page.html keeps @READ@ for the command line to fill with a finished read;
// dist/index.html is the same page with no read, which counts dropped files itself.
// The example read is made up (sample.json). It rides only on the page that starts empty,
// since a finished read never shows the start.
if (html.split('@SAMPLE@').length !== 2) throw new Error('the page must hold @SAMPLE@ once');
const sample = JSON.stringify(JSON.parse(text('sample.json'))).replace(/[<\u2028\u2029]/g, (ch) => '\\u' + ch.charCodeAt(0).toString(16).padStart(4, '0'));
// The start's video rides only on dist/index.html too, and only once video/start.mp4 exists.
// It needs no still: the play screen covers the frame until the click, and the film's first frame is the same picture.
// It is built in as data, so showing it asks no host for anything.
if (html.split('@VIDEO@').length !== 2) throw new Error('the page must hold @VIDEO@ once');
const media = (p) => (fs.existsSync(new URL(p, here)) ? fs.readFileSync(new URL(p, here)) : null);
const mp4 = media('video/start.mp4');
if (mp4 && mp4.length > 8e6) throw new Error(`video/start.mp4 is ${(mp4.length / 1e6).toFixed(1)} MB; keep it under 8 MB, so the page stays under the artifact's 16 MB`);
const video = mp4 ? JSON.stringify({ src: 'data:video/mp4;base64,' + mp4.toString('base64') }) : 'null';
// The stills from the start film ride on every page, built in as data, so showing them asks no host for anything:
// one in the phone's menu, and one on each tab's strip for SightLift (Michael, 2026-12-22).
// They go in last, after the checks above, so a run of letters in their data cannot read as a request.
const still = (p) => `data:image/${p.endsWith('.webp') ? 'webp' : 'jpeg'};base64,` + fs.readFileSync(new URL(p, here)).toString('base64');
const STILLS = { '@CLAY_CHEER@': 'img/cheer.jpg', '@CLAY_TEAM@': 'img/team.webp', '@CLAY_DESK@': 'img/desk.webp', '@CLAY_TOOLS@': 'img/tools.webp', '@CLAY_LIFT@': 'img/lift.webp' };
const clay = (page) => Object.entries(STILLS).reduce((out, [hole, file]) => {
  if (out.split(hole).length !== 2) throw new Error('the page must hold ' + hole + ' once');
  return out.replace(hole, () => still(file));
}, page);
html = clay(html);
fs.writeFileSync(new URL('dist/page.html', here), html.replace('@SAMPLE@', 'null').replace('@VIDEO@', 'null'));
fs.writeFileSync(new URL('dist/index.html', here), html.replace('@SAMPLE@', () => sample).replace('@READ@', 'null').replace('@VIDEO@', () => video));
// dist/web.html is the page sightlift.ai/free/start serves: the same page with no read, for a person whose Claude cannot run the package or reach their history.
// Its film is the one sightlift.ai/free already serves, by path on the same site, so the page stays small; it asks no other host for anything.
// Cloudflare, which serves sightlift.ai, rewrites every email address it finds into a link to its own decoder, and the page's policy blocks that decoder, so each address showed as "[email protected]" and went nowhere.
// The email_off markers are Cloudflare's own way to leave the addresses inside them alone.
for (const tag of ['<body>', '</body>']) if (html.split(tag).length !== 2) throw new Error('the page must hold ' + tag + ' once');
// The notice for a file preview with scripts off speaks of a file, which this page is not, so it is left out here.
fs.writeFileSync(new URL('dist/web.html', here), html.replace(/<noscript>[\s\S]*?<\/noscript>\n?/g, '').replace('@SAMPLE@', () => sample).replace('@READ@', 'null')
  .replace('@VIDEO@', () => JSON.stringify({ src: '/assets/film/sightlift-free-start-film-v2.mp4' }))
  .replace('<body>', '<body>\n<!--email_off-->').replace('</body>', '<!--/email_off-->\n</body>'));
// A comment that survives, in any of the three, fails the build.
for (const name of ['page.html', 'index.html', 'web.html']) {
  const left = leftover(filled(fs.readFileSync(new URL('dist/' + name, here), 'utf8')), '.html');
  if (left.length) throw new Error(`dist/${name} still holds a comment: ${left.join('; ')}`);
}
console.log(`dist/page.html, dist/index.html, and dist/web.html, ${(Buffer.byteLength(html) / 1024).toFixed(0)} KB each, from ${(Buffer.byteLength(full) / 1024).toFixed(0)} KB before slimming` +
  (mp4 ? `; dist/index.html also holds the start's video, ${(mp4.length / 1e6).toFixed(1)} MB` : ''));
