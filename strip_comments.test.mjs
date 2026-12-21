// Tests for strip_comments.mjs, which sightlift-ai/sightlift-site (tools/) and sightlift-ai/sightlift-free both hold.
import test from 'node:test';
import assert from 'node:assert/strict';
import { strip, leftover } from './strip_comments.mjs';

const page = (body) => `<!DOCTYPE html>\n<html><body>\n${body}\n</body></html>\n`;

test('markup comments go, and a line left empty goes with them', () => {
  const out = strip(page('<p>a</p>\n  <!-- a note -->\n<p>b<!-- inline -->c</p> <!-- trailing -->'), '.html');
  assert.equal(out, page('<p>a</p>\n<p>bc</p>'));
  assert.deepEqual(leftover(out, '.html'), []);
});

test("Cloudflare's email_off markers stay", () => {
  const src = page('<!--email_off--><code>npx -y @sightlift/free</code><!--/email_off-->');
  assert.equal(strip(src, '.html'), src);
  assert.deepEqual(leftover(src, '.html'), []);
});

test('text that only looks like a comment stays', () => {
  const src = page('<a title="<!-- not one -->" href="/x">x</a>\n<textarea><!-- typed --></textarea>\n<title>a <!-- b --></title>\n<pre>/* CSS shown as text */</pre>');
  assert.equal(strip(src, '.html'), src);
});

test('JS comments go; strings, templates and regular expressions keep what looks like one', () => {
  const js = [
    'var u = "https://sightlift.ai/*x*/"; // a link',
    "var r = /\\/\\/|\\/\\*/g; /* a regex of slashes */",
    'var d = a / b / c; // division',
    'var t = `// ${ {k: "/*"}.k } ${`/* nested */`}`;',
    'if (x) return /[/]/.test(y);',
  ].join('\n');
  const out = strip(page(`<script>\nfunction f(x, y, a, b, c) {\n${js}\n}\n</script>`), '.html');
  assert.match(out, /var u = "https:\/\/sightlift\.ai\/\*x\*\/";\n/);
  assert.match(out, /var r = \/\\\/\\\/\|\\\/\\\*\/g;\n/);
  assert.match(out, /var d = a \/ b \/ c;\n/);
  assert.match(out, /var t = `\/\/ \$\{ \{k: "\/\*"\}\.k \} \$\{`\/\* nested \*\/`\}`;\n/);
  assert.match(out, /return \/\[\/\]\/\.test\(y\);/);
  assert.deepEqual(leftover(out, '.html'), []);
});

test('a /* */ comment that held a line break still ends the statement', () => {
  const out = strip('var a = 1 /* one\n two */ var b = 2\nvar c = a/**/+b\n', '.js');
  assert.equal(out, 'var a = 1 \n var b = 2\nvar c = a +b\n');
});

test('CSS comments go, unless taking one out would join two words', () => {
  assert.equal(strip('a { color: red; /* why */ }\n/* block */\nb{x:1}\n', '.css'), 'a { color: red; }\nb{x:1}\n');
  assert.throws(() => strip('a { margin: 0/**/auto }', '.css'), /would join them/);
});

test('a JSON script is left alone, and must be JSON', () => {
  const src = page('<script type="application/ld+json">{"a": "// not a comment"}</script>');
  assert.equal(strip(src, '.html'), src);
  assert.throws(() => strip(page('<script type="application/json">{"a": 1 /* no */}</script>'), '.html'), /does not parse as JSON/);
});

test('a script that does not parse stops the strip', () => {
  assert.throws(() => strip(page('<script>var a = ;</script>'), '.html'), /does not parse before stripping/);
});

test('SVG comments go and its styles lose theirs', () => {
  const out = strip('<svg xmlns="http://www.w3.org/2000/svg">\n  <!-- canvas -->\n  <style>.a{fill:red} /* note */</style>\n</svg>\n', '.svg');
  assert.equal(out, '<svg xmlns="http://www.w3.org/2000/svg">\n  <style>.a{fill:red} </style>\n</svg>\n');
});

test('the check names each comment left', () => {
  const left = leftover(page('<p>x</p><!-- left --><script>var a = 1; // also</script><style>/* and */</style>'), '.html');
  assert.equal(left.length, 3);
  assert.match(left[0], /html comment/);
});
