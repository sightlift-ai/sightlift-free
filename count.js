// Counts one person's whole history with Claude from files on their own computer:
// the session files Claude Code and Cowork keep.
// Chats live with the person's account, so Claude lists them with its own tool and passes the list in.
// The command line runs this file under Node, the page runs it in a Web Worker as the fallback,
// and the tests run the same file, so all three count the same way.
// A session file is read as bytes, and each line's kind is told from its first kilobyte,
// because tool output is most of the bytes and none of the read.
(function (root) {
  'use strict';

  var HEAD = 1024;              // bytes read from the start of a line to tell what it is
  var MAX_PARSE = 8e6;          // a longer prompt line carries a pasted file, and is not parsed
  var PHRASE_PROMPT_MAX = 1500; // a longer prompt is mostly a paste, so its phrases are not the person's
  var MIN_CONVS = 3;            // a phrase shows when it is in at least this many conversations
  var TITLE_MAX = 80;
  var EXCERPT_MAX = 300;
  // What Claude reads, in characters (about four to a token).
  // Depth goes only where skills are: the conversations behind the work the person repeats are read whole,
  // the person's messages and Claude's replies, up to FULL_BUDGET; every other conversation gets a line.
  // Reading the newest whole as well made a chat read slow and drafted no skill (Michael, 2026-12-17).
  // TASK_BUDGET goes to examples of the tasks the person asks for again, taken from the whole history before any of it is cut.
  var FULL_BUDGET = 100000;
  var TASK_BUDGET = 30000;
  // Every other conversation gets one line: its title, its counts, what it wrote, and the start of its first message,
  // so Claude sorts and tags all of them, not the newest few (Michael's read, 2026-12-17: 380 conversations, 333 of them by title).
  var LINE_BUDGET = 100000;
  var FIRST_MAX = 120;          // the start of a first message, on a conversation's line
  var FOCUS_EACH = 3;           // the conversations read whole for each request or task the person repeats
  var CONV_MAX = 12000;         // one conversation's share, so one long thread does not take the whole read
  var TURN_MAX = 1500;          // Claude's reply in one turn keeps its last this many characters, its conclusion
  var REPLY_KEEP = 4000;        // Claude's text kept per turn while reading
  var u8indexOf = Uint8Array.prototype.indexOf;
  // Prompts you retype, by the product's rule (`api/pipeline/content.py` and `RETYPER_MIN_CONVS` in sightlift):
  // the first message of each conversation becomes a TF-IDF vector, which joins the earliest cluster it reaches at cosine SEMANTIC_DUP,
  // and a cluster of at least RETYPER_MIN_CONVS conversations is a request the person retypes.
  var SEMANTIC_DUP = 0.55;
  var RETYPER_MIN_CONVS = 6;
  var MIN_TOKENS = 3;           // a first message with fewer meaningful words is left out
  var OPENING_MAX = 2000;       // a first message is compared by its first this many characters
  var RETYPED_MAX = 5;
  // Tasks the person asks for again: a request typed anywhere in at least TASK_MIN_CONVS conversations.
  var TASK_MIN_CONVS = 3;
  var TASKS_MAX = 6;
  var TASK_PROMPTS = 6000;      // the newest this many requests are compared
  var EXAMPLE_MAX = 2000;       // one example: the request, the end of Claude's reply, and the person's next message
  var EXAMPLE_REPLY = 800;
  var EXAMPLE_NEXT = 600;
  // A task is asked for in a sentence: a shorter message, or one that opens by approving, only steers the conversation.
  var TASK_MIN_WORDS = 6;
  var STEER = /^\W*(yes|yeah|yep|yup|no|nope|ok|okay|sure|great|perfect|thanks|thank you|sounds good|looks good|lgtm|go ahead|do it|please do)\b/i;
  // The product's words that carry no topic (`_STOP` in content.py).
  var DUP_STOP = words('a an the to of for and or but in on at by with from as is are was were be ' +
    'been being this that these those it its we you they he she them his her our ' +
    'their have has had do does did will would can could should may might please ' +
    'help me my your need want make create write give show tell let about into ' +
    'how what why when where who which can like just get use using');
  // Claude Code's own commands, which are not skills the person runs.
  var BUILTIN = words('add-dir agents bashes bug clear compact config context cost doctor effort exit export fast ' +
    'feedback help hooks ide init install-github-app login logout mcp memory migrate-installer model output-style ' +
    'permissions plugin plugins pr-comments privacy-settings quit release-notes resume rewind sandbox status ' +
    'statusline terminal-setup theme todos upgrade usage vim');
  var SKILLS_MAX = 8;
  // A prompt that starts a read: the npx command, the sightlift.ai/free prompt, or what the person asks a saved skill.
  // The conversation it starts, and any earlier read, is left out of the read.
  // A run of this read: its command, its page's line, or a request for it that ends there or goes on after a comma or a stop,
  // but not "Update my work with AI section of the deck".
  // ("Show me my work with AI, using the attached package..." ran as a test and was taken for a request the person retypes, 2026-12-17).
  var LAUNCH = /work-with-ai(@[\w.-]+)? instructions|sightlift\.ai\/free\b|@sightlift\/free\b|(^|\])\s*(please\s+)?(show|update|refresh|see|run)( me)? my work with ai\s*([.!,;:]|$)/im;

  // Words a phrase never starts or ends with, so "make sure the" and "the plan and" never show.
  var STOP = words('a an the and or but so if then than that this these those there here ' +
    'i me my mine you your yours we us our it its he she him her they them their ' +
    'is are was were be been being am do does did have has had having ' +
    'can could would should will may might must shall ' +
    'to of in on at for with from by as into onto about over under up down out off via per ' +
    'what which who whom when where why how ' +
    'please just also very really too ok okay yes yeah oh well hey hi ' +
    'all any some each more most other such same both either ' +
    "it's i'm i'll i've i'd you're you'll we're we'll that's there's let's " +
    "don't doesn't didn't can't won't isn't " +
    'im ive id youre thats theres lets dont doesnt didnt cant wont isnt');
  // Words that do not make a phrase the person's own, so "let me know" and "go ahead" never show.
  var WEAK = words('let know think want need like see look go going get got make made take ' +
    'thing things something anything everything way lot bit sure good great nice fine right ' +
    'new now still again first next last different kind sort stuff one two use used using ' +
    'ahead gonna wanna gotta maybe actually basically');
  // STOP words a repeated rule often starts with.
  var OPENERS = words("don't do");

  // Cowork keeps each session's title in a file beside the session's folder, local_<id>.json,
  // and the session itself under local_<id>/.claude/projects/.
  var COWORK_META = /(^|\/)(local_[0-9a-f-]+)\.json$/i;
  var COWORK_DIR = /(^|\/)(local_[0-9a-f-]+)\/\.claude\/projects\//i;
  var TITLE_RECORD = /^(custom-title|ai-title|agent-name|summary)$/;

  function words(s) { return new Set(s.split(' ')); }
  function pad(n) { return n < 10 ? '0' + n : String(n); }
  function nameOf(path) { return path.slice(path.lastIndexOf('/') + 1); }

  function dayKey(ts) {
    var d = new Date(ts);
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  }

  // Whole days from one day key to a later one.
  function daysBetween(a, b) {
    var p = a.split('-'), q = b.split('-');
    return Math.round((Date.UTC(+q[0], q[1] - 1, +q[2]) - Date.UTC(+p[0], p[1] - 1, +p[2])) / 864e5);
  }

  // A main session file: a .jsonl that is not a subagent's, not Cowork's audit log, and not Claude Code's list of past prompts.
  function isTranscript(path) {
    var name = nameOf(path);
    return /\.jsonl$/i.test(name) && name.lastIndexOf('agent-', 0) !== 0 && name !== 'audit.jsonl' && name !== 'history.jsonl' &&
      path.indexOf('/subagents/') < 0;
  }

  // A subagent's session file, beside its parent's: <session>/subagents/agent-<id>.jsonl.
  // The read takes only its tokens, which count toward the parent conversation's spend.
  var SUBAGENT = /(^|\/)([^\/]+)\/subagents\/agent-[^\/]*\.jsonl$/i;

  // A scheduled task or a skill the person keeps: <...>/scheduled-tasks/<name>/SKILL.md or <...>/skills/<name>/SKILL.md,
  // and the list of Cowork's scheduled tasks. The read takes their names and descriptions, never the rest of the file.
  var DEF = /(^|\/)(scheduled-tasks|skills)\/([^\/]+)\/SKILL\.md$/i;
  var TASK_LIST = /(^|\/)scheduled-tasks\.json$/i;
  // Folders that hold nothing the read needs: caches, logs, backups, snapshots, and the app's own storage.
  // A folder of these names is never opened, so dropping a whole Claude folder stays quick and reads only what it should.
  var SKIP_DIRS = ['tool-results', 'outputs', 'uploads', 'uploads-tmp', 'file-history', 'shell-snapshots', 'session-env', 'debug',
    'telemetry', 'cache', 'backups', 'paste-cache', 'downloads', 'statsig', 'todos', 'ide', 'shim-lib', 'shim-perm', 'node_modules', '.git',
    'Cache', 'Code Cache', 'GPUCache', 'DawnGraphiteCache', 'DawnWebGPUCache', 'GraphiteDawnCache', 'GPUPersistentCache', 'IndexedDB',
    'Local Storage', 'Session Storage', 'WebStorage', 'Shared Dictionary', 'SharedStorage', 'blob_storage', 'Crashpad', 'Partitions',
    'Service Worker', 'File System', 'vm_bundles', 'uv-runtime', 'scratch-workspaces', 'git-shadow', 'worktree-dep-seed', 'fcache',
    'dxt-staging', 'sentry', 'logs', 'Cookies'];

  // Whether a file found in a dropped folder is one the read needs.
  function wanted(path) { return isTranscript(path) || SUBAGENT.test(path) || COWORK_META.test(path) || DEF.test(path) || TASK_LIST.test(path); }

  // What to read from the files a person dropped or picked:
  // session files with the app they came from, and Cowork's titles.
  // When the person dropped a whole .claude folder, only the session files under projects/ are kept.
  function pickFiles(list) {
    var t = list.filter(function (f) { return isTranscript(f.path) || SUBAGENT.test(f.path); });
    var under = t.filter(function (f) { return /(^|\/)projects\//.test(f.path); });
    var jobs = (under.length ? under : t).map(function (f) {
      var cw = COWORK_DIR.exec(f.path), sub = SUBAGENT.exec(f.path), source = cw ? 'cowork' : 'code';
      if (sub) return { kind: 'usage', parent: source + ':' + sub[2], path: f.path, size: f.size, file: f.file };
      return { kind: 'transcript', id: nameOf(f.path).replace(/\.jsonl$/i, ''), source: source,
        cowork: cw ? cw[2] : '', path: f.path, size: f.size, file: f.file };
    });
    list.forEach(function (f) {
      var m = COWORK_META.exec(f.path), d = DEF.exec(f.path);
      if (m) jobs.push({ kind: 'meta', cowork: m[2], path: f.path, size: f.size, file: f.file });
      // A skill inside one Cowork session's folder is a copy of one kept elsewhere, so only the kept ones count.
      else if (d && !COWORK_DIR.test(f.path) && !/(^|\/)local_[0-9a-f-]+\//i.test(f.path) && f.size < 2e6) {
        jobs.push({ kind: 'def', def: /^scheduled/i.test(d[2]) ? 'task' : 'skill', name: d[3], path: f.path, size: f.size, file: f.file,
          plugin: /(^|\/)(plugins|cowork_plugins|rpm|skills-plugin)\//i.test(f.path) });
      } else if (TASK_LIST.test(f.path) && f.size < 5e6) jobs.push({ kind: 'tasklist', path: f.path, size: f.size, file: f.file });
    });
    return jobs;
  }

  function newStore() { return { sessions: new Map(), titles: new Map(), subagents: new Map(), defs: new Map(), files: 0, listed: 0 }; }

  // A SKILL.md's name and description, from its front matter. Nothing else in the file is kept.
  function frontOf(text) {
    var m = /^---\s*\n([\s\S]*?)\n---/.exec(text.replace(/\r\n?/g, '\n')), out = {};
    if (!m) return out;
    m[1].split('\n').forEach(function (line) {
      var kv = /^(name|description):\s*(.*)$/.exec(line);
      if (kv) out[kv[1]] = kv[2].replace(/^["']|["']$/g, '').trim();
    });
    return out;
  }
  // A long text cut at the last whole word, with an ellipsis.
  function clip(t, n) { return t.length <= n ? t : t.slice(0, n).replace(/\s+\S*$/, '').replace(/[,;:.\s]+$/, '') + '…'; }
  function addDef(store, def, name, description, plugin) {
    name = cutChars(String(name || '').trim(), 80);
    if (!name) return;
    var key = def + ':' + name.toLowerCase(), had = store.defs.get(key);
    if (had && (had.description || !description)) return;
    store.defs.set(key, { def: def, name: name, description: clip(String(description || '').replace(/\s+/g, ' ').trim(), 220), plugin: !!plugin });
  }

  // The conversations Claude listed with its own tool for past chats, one row each: a title, its address, and when it was last updated.
  // They carry no text here; Claude reads the newest of them itself.
  function addListed(store, rows) {
    (Array.isArray(rows) ? rows : []).forEach(function (row) {
      var ts = row && Date.parse(row.updated_at), m = row && /\/chat\/([0-9a-f-]{36})/.exec(String(row.url || ''));
      // A chat saved by an earlier read in chat comes back with a key in place of its address, so a read in Claude Code keeps it.
      var key = !m && row && row.saved === true && /^[0-9a-f]{16}$/.test(String(row.key)) ? row.key : '';
      if (!(m || key) || !(ts > 0)) return;
      var id = 'chat:' + (m ? m[1] : '#' + key);
      if (store.sessions.has(id)) return;
      // A chat with no turns is empty: no conversation.
      var turns = row.turns === undefined || row.turns === null ? NaN : Math.round(Number(row.turns));
      if (turns === 0) { store.empty = (store.empty || 0) + 1; return; }
      var s = newSession(id, 'chat');
      s.custom = typeof row.title === 'string' ? row.title.trim() : '';
      if (m) s.link = m[1];
      else { s.saved = true; s.key = key; }
      s.listed = true;
      s.at = ts;
      s.turns = turns > 0 && turns <= 100000 ? turns : 0;
      // Claude's quick pass reads a chat's first turn and its count of turns, which alternate between the person and Claude.
      // The chat then counts as the person's messages, its first one in their words; the others are counted, not read.
      // None has a time of its own, only the chat's last update, so none counts toward the hours a person works.
      var first = typeof row.first === 'string' ? row.first.replace(/^\s*Human:\s*/, '').trim() : '';
      // Claude marks a chat that ran this read, however it was worded, so the count leaves it out.
      if (row.run === true) s.launch = true;
      if (turns > 0 && turns <= 100000) {
        s.counted = true;
        for (var k = 0; k < Math.ceil(turns / 2); k++) {
          var text = k ? '' : cutChars(first, OPENING_MAX);
          if (!k && text && !relayedText(text)) { s.opening = text; s.openingWords = (text.match(/\S+/g) || []).length; }
          s.prompts.push({ text: text, ts: ts, long: false, seq: k, untimed: true, words: (text.match(/\S+/g) || []).length });
        }
        s.n = s.prompts.length;
      } else s.prompts.push({ text: '', ts: ts, long: false, seq: 0, untimed: true });
      store.sessions.set(id, s);
      store.listed += 1;
    });
  }

  // The chats a read keeps, for the next read to carry: no message text and no address, only a title, a day, and a count.
  // The address goes as a link for the command to turn into a key; a chat already saved keeps its key.
  function savedChats(store) {
    var out = [];
    store.sessions.forEach(function (s) {
      if (!s.listed || s.out) return;
      var row = { title: s.custom, updated_at: new Date(s.at).toISOString() };
      if (s.turns) row.turns = s.turns;
      if (s.link) row.link = s.link; else row.key = s.key;
      out.push(row);
    });
    return out;
  }

  function newSession(id, source) {
    return { id: id, source: source || 'code', cowork: '', custom: '', meta: '', ai: '', summary: '', agent: '', scheduled: '', runAt: 0,
      steps: 0, prompts: [], replies: [], n: 0, opening: '', openingWords: 0, skills: [], sent: 0, auto: false, launch: false,
      usage: new Map(), tools: [], effort: {} };
  }

  // A message the person passed on rather than wrote: a brief another session wrote, pasted in whole,
  // or a line that only points Claude at such a file ("Read ~/.claude/briefs/x.md and do it").
  // The app marks a brief only when a session sends it; one the person pastes, or a terminal starts a session with,
  // arrives as theirs (Jason's read, 2026-12-15, showed both as requests he retypes).
  // It still counts as a message of theirs, but no retyped request, task or phrase is told from it.
  var BRIEF_HEAD = /^#{1,3}[ \t]+\S/;
  var POINTER_WORDS = new Set(('read follow do run execute carry out it this that the brief instructions task and then please ' +
    'now go ahead start continue implement work through file at in from with to').split(' '));
  function relayedText(text) {
    var t = text.trim();
    if (BRIEF_HEAD.test(t) && t.split('\n').filter(function (l) { return l.trim(); }).length >= 3) return true;
    var words = t.split(/\s+/);
    if (words.length > 16) return false;
    var file = false;
    var rest = words.filter(function (w) {
      w = w.replace(/^[`'"“‘(\[]+|[`'"”’)\].,;:!]+$/g, '');
      if (/\.(md|txt)$/i.test(w) && /[\/\\]/.test(w)) { file = true; return false; }
      return w !== '';
    });
    return file && rest.every(function (w) { return POINTER_WORDS.has(w.toLowerCase().replace(/[^a-z]/g, '')); });
  }

  // A long prompt keeps only its start, for a title, because its phrases are not counted.
  // The first message keeps more, because a retyped request is told from it.
  // A conversation another session or the app started has no first message of the person's,
  // and nor does one the person started with a brief they passed on.
  function addPrompt(sess, text, ts) {
    var long = text.length > PHRASE_PROMPT_MAX, relayed = relayedText(text);
    if (!sess.opening && !sess.auto && !sess.prompts.length && !relayed) {
      sess.opening = cutChars(text, OPENING_MAX);
      sess.openingWords = (text.match(/\S+/g) || []).length;
    }
    sess.prompts.push({ text: long ? text.slice(0, 2 * TITLE_MAX) : text, ts: ts, long: long, relayed: relayed, seq: sess.n++,
      words: (text.match(/\S+/g) || []).length });
  }

  // Claude's words, kept short, so a conversation can be read whole with the tool output left out.
  function addReply(sess, text, ts) {
    text = text.trim();
    if (text) sess.replies.push({ text: text.length > REPLY_KEEP ? text.slice(-REPLY_KEEP) : text, ts: ts, seq: sess.n++ });
  }

  function scanFile(bytes, sess, dec) {
    var n = bytes.length, s = 0, e;
    while (s < n) {
      e = u8indexOf.call(bytes, 10, s);
      if (e < 0) e = n;
      if (e - s > 1) scanLine(bytes, s, e, sess, dec);
      s = e + 1;
    }
  }

  // A subagent's file: each reply's tokens and model, and nothing else.
  function scanUsage(bytes, into, dec) {
    var n = bytes.length, s = 0, e;
    while (s < n) {
      e = u8indexOf.call(bytes, 10, s);
      if (e < 0) e = n;
      if (e - s > 1 && bytes[s] === 123) {
        var head = dec.decode(bytes.subarray(s, Math.min(e, s + HEAD)));
        if (head.indexOf('"role":"assistant"') > 0) usageLine(bytes, s, e, head, into, dec);
      }
      s = e + 1;
    }
  }

  function parse(b, s, e, dec) {
    try { return JSON.parse(dec.decode(b.subarray(s, e))); } catch (err) { return null; }
  }

  function scanLine(b, s, e, sess, dec) {
    if (b[s] !== 123) return;
    var head = dec.decode(b.subarray(s, Math.min(e, s + HEAD)));
    var kind = /^\{"type":"([a-z_-]+)"/.exec(head);
    if (kind && kind[1] !== 'user' && kind[1] !== 'assistant') {
      // A record about the session rather than a message: keep only the titles.
      if (TITLE_RECORD.test(kind[1])) titleFrom(sess, parse(b, s, e, dec));
      // A request Claude Code sent keeps its thinking level at the line's end; only that word is read, never the request.
      else if (kind[1] === 'api-request-blob') {
        var ef = /"output_config":\{[^{}]*"effort":"(low|medium|high|xhigh|max)"[^{}]*\}\}\}\s*$/.exec(dec.decode(b.subarray(Math.max(s, e - 160), e)));
        if (ef) sess.effort[ef[1]] = (sess.effort[ef[1]] || 0) + 1;
      }
      return;
    }
    if (head.indexOf('"isSidechain":true') >= 0) return;
    var m = head.indexOf('"message":{');
    if (m < 0) return;
    var t = head.indexOf('"type":"user"');
    if (t >= 0 && t < m) { userLine(b, s, e, head, m, sess, dec); return; }
    if (head.indexOf('"role":"assistant"', m) < 0) return;
    usageLine(b, s, e, head, sess, dec);
    // A step is a tool the AI ran, and a run of the Skill tool is a skill the person used.
    if (head.indexOf('"type":"tool_use"', m) > 0) {
      sess.steps += 1;
      toolLine(head, m, sess, tailTs(b, s, e, dec));
      if (head.indexOf('"name":"Skill"', m) > 0 && e - s <= MAX_PARSE) skillCall(sess, parse(b, s, e, dec));
    }
    if (head.indexOf('"type":"text"', m) > 0 && e - s <= MAX_PARSE) {
      var r = parse(b, s, e, dec), c = r && r.message && r.message.content, ts = r && Date.parse(r.timestamp);
      if (Array.isArray(c) && ts > 0) {
        c.forEach(function (bl) { if (bl && bl.type === 'text' && typeof bl.text === 'string') addReply(sess, bl.text, ts); });
      }
    }
  }

  var SCHEDULED = /<scheduled-task name=\\"([^"\\]{1,80})\\"/;
  function userLine(b, s, e, head, m, sess, dec) {
    // A run of a scheduled task starts with the task itself, which the app sends, so it names the task and holds no words of the person's.
    if (!sess.scheduled) {
      var st = SCHEDULED.exec(head);
      if (st && /[a-z0-9]/i.test(st[1])) {
        var at = tailTs(b, s, e, dec);
        if (!at && e - s <= MAX_PARSE) { var rr = parse(b, s, e, dec); at = (rr && Date.parse(rr.timestamp)) || 0; }
        sess.scheduled = st[1];
        sess.runAt = at;
        return;
      }
    }
    // A slash command the person ran: the app records it as tags, which hold no words of theirs.
    if (/"content":"<command-|"text":"<command-/.test(head) && head.indexOf('<command-name>') > 0) { if (e - s <= MAX_PARSE) commandLine(sess, parse(b, s, e, dec)); return; }
    var c = head.indexOf('"content":', m);
    if (c > 0) {
      var ch = head.charAt(c + 10);
      if (ch === '[') {
        var first = head.substr(c + 11, 24);
        if (first.indexOf('"tool_use_id"') >= 0 || first.indexOf('"type":"tool_result"') >= 0) return;
      } else if (ch !== '"') return;
    }
    if (e - s > MAX_PARSE) return;
    var r = parse(b, s, e, dec);
    if (!r) return;
    var ts = Date.parse(r.timestamp);
    var text = ts > 0 ? humanText(r) : null;
    if (text === null) return;
    if (sentFor(r, text)) {
      if (!sess.prompts.length) sess.auto = true;
      if (LAUNCH.test(text)) sess.launch = true;
      sess.sent += 1;
      return;
    }
    addPrompt(sess, text, ts);
  }

  // A message the person did not type: the brief another session started this one with, a message between sessions,
  // or one a script sent through the Agent SDK. The app marks each, so none is counted as the person's words.
  var SENT_ORIGIN = /^(host_synthetic|sdk|peer|scheduled)$/;
  var SENT_TEXT = /^(Background|Task) \(from the session that started this one\)/;
  function sentFor(r, text) {
    return SENT_ORIGIN.test(String(r.turnOrigin || '')) || /^sdk-/.test(String(r.entrypoint || '')) || SENT_TEXT.test(text);
  }

  // The words the person typed, or null for tool output, commands, and text the app added.
  function humanText(r) {
    if (r.type !== 'user' || r.isMeta || r.isSidechain || r.isCompactSummary ||
        r.isVisibleInTranscriptOnly || r.toolUseResult) return null;
    if (r.origin && r.origin.kind && r.origin.kind !== 'human') return null;
    var c = r.message && r.message.content, text = '';
    if (typeof c === 'string') text = c;
    else if (Array.isArray(c)) {
      for (var i = 0; i < c.length; i++) {
        var bl = c[i];
        if (!bl) continue;
        if (bl.type === 'tool_result') return null;
        if (bl.type === 'text' && typeof bl.text === 'string') text += (text ? '\n' : '') + bl.text;
      }
    } else return null;
    return ownWords(text);
  }

  // The app wraps context around a prompt in tagged blocks (a reminder, the artifact in view, a paste),
  // and a command or a notice is nothing but such blocks, so what is left is the person's own words.
  function ownWords(text) {
    text = text.replace(/<([a-zA-Z_-]+)(?:\s[^>]*)?>[\s\S]*?<\/\1>/g, ' ').trim();
    if (!text || text.charAt(0) === '<' || text.lastIndexOf('Caveat:', 0) === 0 ||
        text.indexOf('[Request interrupted') >= 0) return null;
    return text;
  }

  // The tokens one reply used, and its model, read from the end of the line, where Claude Code writes `usage`
  // after the reply's content. Claude Code writes a reply with several blocks as several lines that repeat
  // the same message id and usage, so each message id counts once.
  var USAGE = [34, 117, 115, 97, 103, 101, 34, 58, 123];   // "usage":{
  function lastIndexOfBytes(b, s, e, pat) {
    for (var i = e - pat.length; i >= s; i--) {
      if (b[i] !== pat[0]) continue;
      var k = 1;
      while (k < pat.length && b[i + k] === pat[k]) k++;
      if (k === pat.length) return i;
    }
    return -1;
  }
  // A record's time, which Claude Code writes after the message, with more fields after it in newer versions.
  // The last "timestamp" key on the line is the record's own, so it is found by a byte search from the end.
  var TS_KEY = new TextEncoder().encode('"timestamp":"');
  var EFFORT_KEY = new TextEncoder().encode('"effort":"');
  function tailTs(b, s, e, dec) {
    var at = lastIndexOfBytes(b, s, e, TS_KEY);
    if (at < 0) return 0;
    var ts = /^"timestamp":"([^"]+)"/.exec(dec.decode(b.subarray(at, Math.min(e, at + 60))));
    return ts ? Date.parse(ts[1]) || 0 : 0;
  }
  function usageLine(b, s, e, head, sess, dec) {
    var id = /"id":"(msg_[A-Za-z0-9_-]+)"/.exec(head), model = /"model":"([a-z0-9.\-]+)"/.exec(head);
    if (!id || !model || model[1] === '<synthetic>' || sess.usage.has(id[1])) return;
    var u = lastIndexOfBytes(b, s, e, USAGE);
    if (u < 0) return;
    var text = dec.decode(b.subarray(u, Math.min(e, u + 700)));
    var num = function (k) { var x = new RegExp('"' + k + '":(\\d+)').exec(text); return x ? +x[1] : 0; };
    sess.usage.set(id[1], { model: model[1], ts: tailTs(b, s, e, dec), input: num('input_tokens'), output: num('output_tokens'),
      cacheRead: num('cache_read_input_tokens'), cacheWrite: num('cache_creation_input_tokens'),
      cacheWrite1h: num('ephemeral_1h_input_tokens'), cacheWrite5m: num('ephemeral_5m_input_tokens') });
    // Newer versions also write the reply's thinking level as a field of the line; only that word is read, once a reply.
    var ea = lastIndexOfBytes(b, s, e, EFFORT_KEY);
    var ef = ea < 0 ? null : /^"effort":"(low|medium|high|xhigh|max)"/.exec(dec.decode(b.subarray(ea, Math.min(e, ea + 24))));
    if (ef) sess.effort[ef[1]] = (sess.effort[ef[1]] || 0) + 1;
  }

  // What a tool step did, from its name and the start of its input: a command Claude ran, or a file it wrote.
  function toolLine(head, m, sess, ts) {
    var name = /"type":"tool_use",(?:"id":"[^"]*",)?"name":"([^"]+)","input":\{/.exec(head.slice(m));
    if (!name) return;
    var rest = head.slice(m + name.index + name[0].length);
    var cmd = /^"command":"((?:[^"\\]|\\.){0,400})/.exec(rest), file = /"(?:file_path|notebook_path)":"((?:[^"\\]|\\.){1,300})"/.exec(rest);
    sess.tools.push({ name: name[1], ts: ts, command: cmd ? cmd[1].replace(/\\n/g, '\n').replace(/\\"/g, '"') : '', file: file ? file[1] : '' });
  }

  function useSkill(sess, name, ts) {
    name = String(name || '').trim().replace(/^\//, '');
    if (!name || name.length > 80 || !(ts > 0) || BUILTIN.has(name) || /(^|:)work-with-ai$/.test(name)) return;
    sess.skills.push({ name: name, ts: ts });
  }
  function skillCall(sess, r) {
    var c = r && r.message && r.message.content, ts = r && Date.parse(r.timestamp);
    if (!Array.isArray(c)) return;
    c.forEach(function (bl) {
      if (bl && bl.type === 'tool_use' && bl.name === 'Skill' && bl.input) useSkill(sess, bl.input.skill, ts);
    });
  }
  function commandLine(sess, r) {
    var c = r && r.message && r.message.content, text = typeof c === 'string' ? c : '';
    if (Array.isArray(c)) c.forEach(function (bl) { if (bl && bl.type === 'text' && typeof bl.text === 'string') text += bl.text; });
    var m = /<command-name>\/?([^<\s]+)<\/command-name>/.exec(text);
    if (m && r.type === 'user' && !r.isSidechain) useSkill(sess, m[1], Date.parse(r.timestamp));
  }

  function titleFrom(sess, r) {
    if (!r) return;
    var str = function (v) { return typeof v === 'string' ? v.trim() : ''; };
    if (str(r.customTitle)) sess.custom = str(r.customTitle);
    if (str(r.aiTitle)) sess.ai = str(r.aiTitle);
    if (str(r.agentName)) sess.agent = str(r.agentName);
    if (r.type === 'summary' && str(r.summary)) sess.summary = str(r.summary);
  }

  // Reads one file into the store.
  // A job carries the file, or its bytes when the command line read them.
  async function readJob(store, job, dec) {
    var bytes = job.bytes || new Uint8Array(await job.file.arrayBuffer());
    if (job.kind === 'def') {
      var fm = frontOf(dec.decode(bytes.subarray(0, 8000)));
      addDef(store, job.def, fm.name || job.name, fm.description, job.plugin);
      return;
    }
    if (job.kind === 'tasklist') {
      var tl = null;
      try { tl = JSON.parse(dec.decode(bytes)); } catch (err) { return; }
      var items = Array.isArray(tl) ? tl : tl && (tl.scheduledTasks || tl.tasks);
      (Array.isArray(items) ? items : items && typeof items === 'object' ? Object.values(items) : []).forEach(function (t) {
        if (t && typeof t === 'object') addDef(store, 'task', t.name || t.title || t.taskName || t.id, t.description || '', false);
      });
      return;
    }
    if (job.kind === 'meta') {
      var meta = null;
      try { meta = JSON.parse(dec.decode(bytes)); } catch (err) { return; }
      if (meta && typeof meta.title === 'string' && meta.title.trim()) store.titles.set(job.cowork, meta.title.trim());
      return;
    }
    if (job.kind === 'usage') {
      var into = store.subagents.get(job.parent);
      if (!into) store.subagents.set(job.parent, into = { usage: new Map(), effort: {} });
      scanUsage(bytes, into, dec);
      return;
    }
    var s = newSession(job.source + ':' + job.id, job.source);
    s.cowork = job.cowork || '';
    scanFile(bytes, s, dec);
    store.sessions.set(s.id, s);
    store.files += 1;
  }

  function titleOf(sess) {
    var t = sess.custom || sess.meta || sess.ai || sess.summary || sess.agent;
    if (!t && sess.prompts.length) t = sess.prompts[0].text.replace(/\s+/g, ' ');
    t = t || 'A conversation with no title';
    return t.length > TITLE_MAX ? cutChars(t, TITLE_MAX - 1).trim() + '…' : t;
  }

  // Phrases: runs of three to five words, counted once per conversation.
  function segmentsOf(text) {
    var t = text.toLowerCase().replace(/[‘’]/g, "'")
      .replace(/```[\s\S]*?```/g, ' . ')
      .replace(/`[^`\n]*`/g, ' . ')
      .replace(/https?:\/\/\S+/g, ' . ')
      .replace(/\S+@\S+\.\S+/g, ' . ')
      .replace(/(^|\s)[~.]?\/\S+/g, ' . ');
    return t.split(/[^a-z0-9' -]+/);
  }

  function goodGram(tk, i, n) {
    var first = tk[i], last = tk[i + n - 1], content = 0;
    if (STOP.has(last) || (STOP.has(first) && !OPENERS.has(first))) return false;
    for (var j = i; j < i + n; j++) {
      var w = tk[j];
      if (/\d/.test(w) || w.length > 24) return false;
      if (!STOP.has(w) && !WEAK.has(w)) content++;
    }
    return content >= 2;
  }

  function gramsOf(text, into) {
    var segs = segmentsOf(text);
    for (var g = 0; g < segs.length; g++) {
      var tk = segs[g].match(/[a-z0-9]+(?:['-][a-z0-9]+)*/g) || [];
      for (var n = 3; n <= 5; n++) {
        for (var i = 0; i + n <= tk.length; i++) if (goodGram(tk, i, n)) into.add(tk.slice(i, i + n).join(' '));
      }
    }
  }

  // The phrases in the most conversations, then in the most prompts.
  // A longer phrase stands in for the shorter one inside it
  // when it is in at least three quarters as many conversations.
  // A person with fewer than 20 conversations gets phrases from two conversations, not three.
  function phrasesOf(convs, limit) {
    var count = new Map(), inPrompts = new Map();
    var min = convs.length >= 20 ? MIN_CONVS : 2;
    convs.forEach(function (c) {
      var set = new Set();
      c.prompts.forEach(function (p) {
        if (p.long || p.relayed) return;
        var one = new Set();
        gramsOf(p.text, one);
        one.forEach(function (g) { set.add(g); inPrompts.set(g, (inPrompts.get(g) || 0) + 1); });
      });
      set.forEach(function (g) { count.set(g, (count.get(g) || 0) + 1); });
    });
    var cand = new Map();
    count.forEach(function (n, g) { if (n >= min) cand.set(g, n); });
    var absorbed = new Set();
    cand.forEach(function (n, g) {
      var w = g.split(' ');
      if (w.length < 4) return;
      [w.slice(1).join(' '), w.slice(0, -1).join(' ')].forEach(function (sub) {
        var m = cand.get(sub);
        if (m && n >= 0.75 * m) absorbed.add(sub);
      });
    });
    var ranked = [];
    cand.forEach(function (n, g) {
      if (!absorbed.has(g)) ranked.push({ text: g, conversations: n, prompts: inPrompts.get(g) });
    });
    ranked.sort(function (a, b) {
      return b.conversations - a.conversations || b.prompts - a.prompts ||
        b.text.split(' ').length - a.text.split(' ').length || (a.text < b.text ? -1 : 1);
    });
    var picked = [];
    for (var i = 0; i < ranked.length && picked.length < limit; i++) {
      var g = ' ' + ranked[i].text + ' ';
      var overlaps = picked.some(function (p) {
        var q = ' ' + p.text + ' ';
        return q.indexOf(g) >= 0 || g.indexOf(q) >= 0;
      });
      if (!overlaps) picked.push(ranked[i]);
    }
    return picked;
  }

  // Up to `max` of the person's prompts that hold the phrase, from different conversations,
  // the shortest first, so Claude sees the phrase in the person's own sentences.
  // `shown` is the phrase as the person typed it the first time, capitals included.
  function excerptsFor(convs, phrase, max) {
    var esc = function (w) { return w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); };
    var re = new RegExp(phrase.split(' ').map(esc).join("[^a-z0-9']+"), 'i');
    var hits = [], shown = '';
    convs.forEach(function (c) {
      var best = null;
      c.prompts.forEach(function (p) {
        if (p.long || p.relayed) return;
        var flat = p.text.replace(/[‘’]/g, "'").replace(/\s+/g, ' ');
        var m = re.exec(flat);
        if (!m) return;
        if (!shown) shown = m[0];
        if (!best || flat.length < best.length) best = cut(flat, m.index);
      });
      if (best) hits.push(best);
    });
    hits.sort(function (a, b) { return a.length - b.length; });
    return { excerpts: hits.slice(0, max), shown: shown || phrase };
  }

  function cut(flat, at) {
    if (flat.length <= EXCERPT_MAX) return flat;
    var from = Math.max(0, Math.min(at - 100, flat.length - EXCERPT_MAX));
    return (from > 0 ? '…' : '') + flat.slice(from, from + EXCERPT_MAX).trim() +
      (from + EXCERPT_MAX < flat.length ? '…' : '');
  }

  // ---- Prompts you retype ----
  function dupTokens(text) {
    return text.toLowerCase().replace(/[^a-z0-9]+/g, ' ').split(' ').filter(function (t) {
      return t.length >= 3 && !DUP_STOP.has(t) && !/^[0-9]+$/.test(t);
    });
  }
  function vectorOf(toks, idf) {
    var tf = new Map(), v = new Map(), norm = 0;
    toks.forEach(function (t) { tf.set(t, (tf.get(t) || 0) + 1); });
    tf.forEach(function (c, t) { var w = (1 + Math.log(c)) * idf.get(t); v.set(t, w); norm += w * w; });
    norm = Math.sqrt(norm) || 1;
    v.forEach(function (w, t) { v.set(t, w / norm); });
    return v;
  }
  function cosine(a, b) {
    if (a.size > b.size) { var x = a; a = b; b = x; }
    var sum = 0;
    a.forEach(function (w, t) { var o = b.get(t); if (o) sum += w * o; });
    return sum;
  }
  // The clusters of first messages, as the product places them: in conversation-id order,
  // each joins the representative it is most similar to at SEMANTIC_DUP or above, the earliest on a tie,
  // or becomes a representative itself.
  function clustersOf(convs) {
    var docs = convs.map(function (c) { return { c: c, toks: dupTokens(c.opening) }; })
      .filter(function (d) { return d.toks.length >= MIN_TOKENS; })
      .sort(function (a, b) { return a.c.id < b.c.id ? -1 : a.c.id > b.c.id ? 1 : 0; });
    return clusterDocs(docs).map(function (m) { return m.map(function (d) { return d.c; }); });
  }
  // Documents in their given order, each joined to the representative it is most similar to.
  // A representative that shares no word with a document scores 0, so only those that share one are compared.
  function clusterDocs(docs) {
    var df = new Map();
    docs.forEach(function (d) { new Set(d.toks).forEach(function (t) { df.set(t, (df.get(t) || 0) + 1); }); });
    var idf = new Map(), n = docs.length || 1;
    df.forEach(function (k, t) { idf.set(t, Math.log(n / k) + 1); });
    var reps = [], members = [], index = new Map();
    docs.forEach(function (d) {
      var v = vectorOf(d.toks, idf), best = 0, at = -1, near = new Set();
      v.forEach(function (w, t) { (index.get(t) || []).forEach(function (i) { near.add(i); }); });
      Array.from(near).sort(function (a, b) { return a - b; }).forEach(function (i) {
        var sim = cosine(v, reps[i]);
        if (sim > best) { best = sim; at = i; }
      });
      if (at < 0 || best < SEMANTIC_DUP) {
        at = reps.length; reps.push(v); members.push([]);
        v.forEach(function (w, t) { if (!index.has(t)) index.set(t, []); index.get(t).push(at); });
      }
      members[at].push(d);
    });
    return members;
  }
  // A first message as the page shows it: flattened and cut as a title is.
  function flat(text) { return text.replace(/\s+/g, ' ').trim(); }
  // A cut that never leaves half of a character made of two code units, such as an emoji.
  function cutChars(text, max) {
    var out = text.slice(0, max), last = out.charCodeAt(out.length - 1);
    return last >= 0xd800 && last <= 0xdbff ? out.slice(0, -1) : out;
  }
  function asTitle(text) {
    text = flat(text);
    if (text.length <= TITLE_MAX) return text;
    // Cut at the end of a word where one is near, so a request never ends inside a word.
    var cut = cutChars(text, TITLE_MAX - 1), at = cut.lastIndexOf(' ');
    return (at > TITLE_MAX - 20 ? cut.slice(0, at) : cut).replace(/[\s,;:]+$/, '') + '…';
  }

  // Each request in at least RETYPER_MIN_CONVS conversations: the newest wording, cut as a title,
  // the day of each conversation it started, the middle length in words, and its conversations in the read's list.
  // `examples` are for Claude alone: up to three of the wordings, newest first.
  function retypedOf(convs, numberOf) {
    var out = clustersOf(convs).filter(function (m) { return m.length >= RETYPER_MIN_CONVS; }).map(function (m) {
      m = m.slice().sort(function (a, b) { return b.prompts[0].ts - a.prompts[0].ts || (a.id < b.id ? -1 : 1); });
      var lens = m.map(function (c) { return c.openingWords; }).sort(function (a, b) { return a - b; });
      var seen = new Set(), examples = [];
      m.forEach(function (c) {
        var t = flat(c.opening);
        if (examples.length < 3 && !seen.has(t)) { seen.add(t); examples.push(t.length > 2 * EXCERPT_MAX ? t.slice(0, 2 * EXCERPT_MAX) + '…' : t); }
      });
      return {
        shown: asTitle(m[0].opening),
        conversations: m.length,
        days: m.map(function (c) { return dayKey(c.prompts[0].ts); }).sort(),
        words: lens[Math.floor((lens.length - 1) / 2)],
        titles: m.map(function (c) { return numberOf.get(c); }).filter(Boolean).sort(function (a, b) { return a - b; }),
        examples: examples,
        convs: m
      };
    });
    out.sort(function (a, b) {
      var al = a.days[a.days.length - 1], bl = b.days[b.days.length - 1];
      return b.conversations - a.conversations || (al < bl ? 1 : al > bl ? -1 : 0) ||
        (a.shown < b.shown ? -1 : 1);
    });
    return out.slice(0, RETYPED_MAX);
  }

  // ---- Tasks the person asks for again ----
  // Every request the person typed, wherever it falls in a conversation, compared as first messages are,
  // so a task asked for in the middle of many conversations shows as well as one that starts them.
  // Claude gets examples of each from the whole history, before any conversation is cut to fit:
  // the request, the end of Claude's reply, and the person's next message, which is often a correction.
  // A task that is mostly the first message of a retyped request is left to that request.
  function tasksOf(convs, retyped, numberOf) {
    var opens = new Set();
    retyped.forEach(function (x) { x.convs.forEach(function (c) { opens.add(c); }); });
    var docs = [];
    convs.forEach(function (c) {
      c.prompts.forEach(function (p) {
        if (p.long || p.relayed || !p.text || p.words < TASK_MIN_WORDS || STEER.test(p.text)) return;
        var toks = dupTokens(p.text);
        if (toks.length >= MIN_TOKENS) docs.push({ c: c, p: p, toks: toks });
      });
    });
    docs.sort(function (a, b) { return b.p.ts - a.p.ts || (a.c.id < b.c.id ? -1 : a.c.id > b.c.id ? 1 : a.p.seq - b.p.seq); });
    docs = docs.slice(0, TASK_PROMPTS).reverse();
    var out = [];
    clusterDocs(docs).forEach(function (m) {
      var by = new Map();
      m.forEach(function (d) { var x = by.get(d.c); if (!x || d.p.ts > x.p.ts) by.set(d.c, d); });
      var one = Array.from(by.values());
      if (one.length < TASK_MIN_CONVS) return;
      var opened = one.filter(function (d) { return opens.has(d.c) && d.p === d.c.prompts[0]; }).length;
      if (opened * 2 >= one.length) return;
      one.sort(function (a, b) { return b.p.ts - a.p.ts || (a.c.id < b.c.id ? -1 : 1); });
      var days = one.map(function (d) { return dayKey(d.p.ts); }).sort();
      out.push({ shown: asTitle(one[0].p.text), conversations: one.length, from: days[0], to: days[days.length - 1],
        titles: one.map(function (d) { return numberOf.get(d.c); }).filter(Boolean).sort(function (a, b) { return a - b; }),
        found: one });
    });
    out.sort(function (a, b) {
      return b.conversations - a.conversations || (a.to < b.to ? 1 : a.to > b.to ? -1 : 0) || (a.shown < b.shown ? -1 : 1);
    });
    out = out.slice(0, TASKS_MAX);
    // The budget goes round the tasks one example at a time, so each gets its newest before any gets a third.
    var left = TASK_BUDGET;
    out.forEach(function (x) { x.examples = []; });
    for (var k = 0; k < 3; k++) {
      out.forEach(function (x) {
        var d = x.found[k];
        if (!d || left <= 0) return;
        var ex = exampleOf(d.c, d.p);
        if (ex.length > left) return;
        left -= ex.length;
        x.examples.push(ex);
      });
    }
    return out.filter(function (x) { return x.examples.length; }).map(function (x) {
      x.convs = x.found.map(function (d) { return d.c; });
      delete x.found;
      return x;
    });
  }

  // One request as it happened: what the person typed, the end of Claude's reply, and what the person typed next.
  function exampleOf(c, p) {
    var asked = c.prompts.slice().sort(function (a, b) { return a.seq - b.seq; });
    var next = asked[asked.indexOf(p) + 1], until = next ? next.seq : Infinity, said = '';
    c.replies.forEach(function (r) { if (r.seq > p.seq && r.seq < until) said += (said ? '\n' : '') + r.text; });
    if (said.length > EXAMPLE_REPLY) said = '…' + said.slice(-EXAMPLE_REPLY).trim();
    var then = next ? (next.long ? flat(next.text) + ' [a long paste, cut]' : flat(next.text)) : '';
    if (then.length > EXAMPLE_NEXT) then = cutChars(then, EXAMPLE_NEXT - 1) + '…';
    var out = 'Person: ' + p.text.trim() + (said ? '\nClaude: ' + said : '') + (then ? '\nPerson, next: ' + then : '');
    return out.length > EXAMPLE_MAX ? cutChars(out, EXAMPLE_MAX - 1) + '…' : out;
  }

  // ---- What the work shipped ----
  // Read from the commands Claude ran and the files it wrote.
  // The code counts (commits, pushes, pull requests, test runs, files changed) come from Claude Code alone:
  // a Cowork task that runs git is rare, and calling its files "changed" reads as code it never was (Michael, 2026-12-10).
  // What the work made besides code (documents, decks, spreadsheets, emails) counts in Claude Code and Cowork both.
  var SHIPPED = [
    ['commit', /(^|[;&|(]\s*|\s)git\s+(-C\s+\S+\s+)?commit\b/],
    ['push', /(^|[;&|(]\s*|\s)git\s+(-C\s+\S+\s+)?push\b(?![^\n;&|]*--dry-run)/],
    ['prOpened', /(^|[;&|(]\s*|\s)gh\s+pr\s+create\b/],
    ['prMerged', /(^|[;&|(]\s*|\s)gh\s+pr\s+merge\b/],
    ['tests', /(^|[;&|(]\s*|\s)(pytest|jest|vitest|mocha|rspec|phpunit|go test|cargo test|bun test|node --test|(npm|yarn|pnpm) (run )?test|just test|make test)\b/]
  ];
  // Installing a test runner is not running the tests.
  var INSTALL = /\b(pip3?|npm|uv|yarn|pnpm|brew|bun)\s+(install|add|i)\b/;
  var WRITES = { Edit: 1, Write: 1, MultiEdit: 1, NotebookEdit: 1 };
  // What the work made besides code: the documents, decks, and spreadsheets Claude wrote, by file type,
  // and the emails it drafted or sent through a mail connector, by the tool's action alone.
  var MADE = [['docs', /\.(docx?|pdf|rtf|pages|odt)$/i], ['decks', /\.(pptx?|key|odp)$/i], ['sheets', /\.(xlsx?|csv|numbers|ods)$/i]];
  var MAIL = /^mcp__.+__(create_draft|draft_email|send_email|reply|reply_all|forward|send_mail)$/;
  // The three of Claude Code's own tools Claude ran most in a conversation, by name.
  // A connector's tool is left out, since its name says which connectors the person has.
  function toolsOf(c) {
    var n = {};
    c.tools.forEach(function (t) { if (t.name.lastIndexOf('mcp__', 0) !== 0) n[t.name] = (n[t.name] || 0) + 1; });
    return Object.keys(n).sort(function (a, b) { return n[b] - n[a] || (a < b ? -1 : 1); }).slice(0, 3);
  }

  // What a conversation wrote, by kind: code files, web pages, documents, and emails drafted or sent through a mail connector.
  // A title alone hides it: a session titled for a voice memo can be mostly code, and one titled "build" can be a plan (Jason's read, 2026-12-16).
  // A web page is its own kind: it may be a site's source, a chart, or an artifact, so it is not counted as code.
  var CODE_FILE = /\.(m?js|cjs|tsx?|jsx|py|sh|css|sql|go|rs|rb|java|kt|swift|php|c|cc|cpp|h|vue|svelte)$/i, PAGE_FILE = /\.html?$/i;
  var DOC_FILE = /\.(md|txt|docx?|pdf|rtf|pages|odt|pptx?|key|odp|xlsx?|csv|numbers|ods)$/i;
  function wroteOf(c) {
    var code = new Set(), pages = new Set(), docs = new Set(), mail = 0;
    c.tools.forEach(function (t) {
      if (MAIL.test(t.name)) mail += 1;
      if (!WRITES[t.name] || !t.file) return;
      if (CODE_FILE.test(t.file)) code.add(t.file); else if (PAGE_FILE.test(t.file)) pages.add(t.file); else if (DOC_FILE.test(t.file)) docs.add(t.file);
    });
    return { code: code.size, pages: pages.size, docs: docs.size, emails: mail };
  }

  function shippedOf(convs, numberOf) {
    var out = { conversations: 0, files: 0, commit: 0, push: 0, prOpened: 0, prMerged: 0, tests: 0, withCommit: [], withPR: [], byDay: {},
      made: { emails: 0, docs: 0, decks: 0, sheets: 0 }, madeIn: { emails: [], docs: [], decks: [], sheets: [] } };
    convs.forEach(function (c) {
      if (c.source === 'chat') return;
      var code = c.source === 'code';
      if (code) out.conversations += 1;
      var files = new Set(), hit = {}, kinds = {};
      c.tools.forEach(function (t) {
        if (WRITES[t.name] && t.file) files.add(t.file);
        if (MAIL.test(t.name)) { out.made.emails += 1; kinds.emails = 1; }
        if (!code || !t.command) return;
        SHIPPED.forEach(function (k) {
          if (!k[1].test(t.command) || (k[0] === 'tests' && INSTALL.test(t.command))) return;
          out[k[0]] += 1;
          hit[k[0]] = 1;
          if (k[0] === 'commit') {
            var d = dayKey(t.ts || c.prompts[c.prompts.length - 1].ts);
            out.byDay[d] = (out.byDay[d] || 0) + 1;
          }
        });
      });
      if (code) out.files += files.size;
      files.forEach(function (f) { MADE.forEach(function (k) { if (k[1].test(f)) { out.made[k[0]] += 1; kinds[k[0]] = 1; } }); });
      var n = numberOf.get(c);
      // The page names a few of these conversations by title on What you delivered, so it shows what was made, not only how many.
      Object.keys(kinds).forEach(function (k) { if (n) out.madeIn[k].push(n); });
      if (hit.commit) out.withCommit.push(n || 0);
      if (hit.prOpened) out.withPR.push(n || 0);
    });
    out.convsWithCommit = out.withCommit.length;
    out.convsWithPR = out.withPR.length;
    out.withCommit = out.withCommit.filter(Boolean);
    out.withPR = out.withPR.filter(Boolean);
    return out;
  }

  // ---- Models and tokens ----
  // Anthropic's list prices per million tokens, input and output, as the product prices spend (pipeline/pricing.py).
  // A cache read costs a share of the input price, and a cache write 1.25 times it for five minutes or 2 times for an hour.
  var PRICES = [
    ['opus-5-5', 4, 20, 0.05], ['opus-5', 5, 25], ['opus-4-8', 5, 25], ['opus-4-7', 5, 25], ['opus-4-6', 5, 25], ['opus-4-5', 5, 25],
    ['sonnet-5-5', 2, 10, 0.05], ['sonnet-5', 2, 10], ['sonnet-4-6', 3, 15], ['sonnet-4-5', 3, 15],
    ['haiku-5-5', 0.1, 0.5], ['haiku-4-5', 1, 5],
    // Retired models, at the product's rates, so an older history is priced too.
    ['opus-4-1', 15, 75], ['opus-4-0', 15, 75], ['opus-4', 15, 75], ['sonnet-4-0', 3, 15], ['sonnet-4', 3, 15],
    ['3-7-sonnet', 3, 15], ['3-5-haiku', 0.8, 4], ['3-haiku', 0.25, 1.25],
    ['fable-5-2', 8, 40, 0.025], ['fable-5-1', 10, 50, 0.025], ['fable-5', 10, 50],
    ['mythos-5-2', 8, 40, 0.025], ['mythos-5-1', 10, 50, 0.025], ['mythos-5', 10, 50]
  ];
  function priceOf(model) {
    var m = /^claude-(.+?)(-\d{8})?$/.exec(model);
    if (!m) return null;
    for (var i = 0; i < PRICES.length; i++) if (PRICES[i][0] === m[1]) return PRICES[i];
    return null;
  }
  // A cache write that does not say how long it lasts is left unpriced, as the product leaves it.
  function dollars(x, p) {
    return (x.input * p[1] + x.output * p[2] + x.cacheRead * p[1] * (p[3] || 0.1) +
      x.cacheWrite5m * p[1] * 1.25 + x.cacheWrite1h * p[1] * 2) / 1e6;
  }
  // Each reply's tokens, by model and by week, from Claude Code's and Cowork's session files.
  // A resumed session repeats replies from the one it resumed, so each reply counts once across the read.
  // Spend is priced at list prices for the replies whose model the table knows, by day and in all.
  function modelsOf(convs, now) {
    var by = new Map(), seen = new Set(), last30 = now - 30 * 864e5, prior = now - 60 * 864e5, byDay = {};
    convs.forEach(function (c) {
      c.usage.forEach(function (u, id) {
        if (seen.has(id)) return;
        seen.add(id);
        var x = by.get(u.model);
        if (!x) by.set(u.model, x = { model: u.model, replies: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cacheWrite1h: 0,
          cacheWrite5m: 0, conversations: new Set(), last30: 0, prior30: 0, usd: 0, priced: !!priceOf(u.model) });
        x.replies += 1;
        x.input += u.input; x.output += u.output; x.cacheRead += u.cacheRead; x.cacheWrite += u.cacheWrite;
        x.cacheWrite1h += u.cacheWrite1h; x.cacheWrite5m += u.cacheWrite5m;
        x.conversations.add(c.id);
        if (u.ts > last30 && u.ts <= now) x.last30 += 1; else if (u.ts > prior && u.ts <= last30) x.prior30 += 1;
        var p = priceOf(u.model);
        if (p) {
          var usd = dollars(u, p);
          x.usd += usd;
          if (u.ts > 0) { var d = dayKey(u.ts); byDay[d] = (byDay[d] || 0) + usd; }
        }
      });
    });
    var list = Array.from(by.values()).sort(function (a, b) { return b.replies - a.replies || (a.model < b.model ? -1 : 1); })
      .map(function (x) { var o = Object.assign({}, x); o.conversations = x.conversations.size; o.usd = Math.round(x.usd * 100) / 100; return o; });
    Object.keys(byDay).forEach(function (d) { byDay[d] = Math.round(byDay[d] * 100) / 100; });
    return { list: list, byDay: byDay, usd: Math.round(list.reduce(function (t, x) { return t + x.usd; }, 0) * 100) / 100,
      unpriced: list.filter(function (x) { return !x.priced; }).reduce(function (t, x) { return t + x.replies; }, 0) };
  }

  // The skills the person ran in Claude Code and Cowork, by the Skill tool or a slash command:
  // runs in all, in the 30 days to `now`, and in the 30 days before those.
  function skillsUsedOf(convs, now, numberOf) {
    var by = new Map(), d30 = now - 30 * 864e5, d60 = now - 60 * 864e5;
    convs.forEach(function (c) {
      c.skills.forEach(function (u) {
        var x = by.get(u.name);
        if (!x) by.set(u.name, x = { name: u.name, runs: 0, last30: 0, prior30: 0, last: 0, conversations: new Set(), titles: [] });
        x.runs += 1;
        if (u.ts > d30 && u.ts <= now) x.last30 += 1;
        else if (u.ts > d60 && u.ts <= d30) x.prior30 += 1;
        if (u.ts > x.last) x.last = u.ts;
        x.conversations.add(c.id);
        var n = numberOf && numberOf.get(c);
        if (n && x.titles.indexOf(n) < 0) x.titles.push(n);
      });
    });
    return Array.from(by.values()).sort(function (a, b) {
      return b.last30 - a.last30 || b.runs - a.runs || (a.name < b.name ? -1 : 1);
    }).slice(0, SKILLS_MAX).map(function (x) {
      return { name: x.name, runs: x.runs, last30: x.last30, prior30: x.prior30, last: dayKey(x.last), conversations: x.conversations.size,
        titles: x.titles.sort(function (p, q) { return p - q; }) };
    });
  }

  // The longest conversation ranks first: by tool steps, as My AI ranks it, then by the person's prompts.
  // Each conversation's spend at list prices and the model that wrote most of its replies.
  // A reply counts once across the read, in the order modelsOf counts it, so the conversations add up to the total.
  // The thinking level most of a conversation's requests ran at; a tie goes to the higher level.
  var EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
  function effortOf(c) {
    var top = '';
    EFFORTS.forEach(function (k) { if ((c.effort && c.effort[k]) && (!top || c.effort[k] >= c.effort[top])) top = k; });
    return top;
  }
  function costsOf(convs) {
    var seen = new Set(), out = new Map();
    convs.forEach(function (c) {
      var usd = 0, by = {}, top = '';
      c.usage.forEach(function (u, id) {
        if (seen.has(id)) return;
        seen.add(id);
        by[u.model] = (by[u.model] || 0) + 1;
        if (!top || by[u.model] > by[top]) top = u.model;
        var p = priceOf(u.model);
        if (p) usd += dollars(u, p);
      });
      out.set(c, { usd: Math.round(usd * 100) / 100, model: top });
    });
    return out;
  }
  // The one change that would cut the person's spend most, from Claude Code's and Cowork's token counts, or null.
  // Two are measured, and the larger one is named:
  // "model": quick conversations (Simple or Medium) that ran on a model priced above Sonnet,
  //   with what they cost and an estimate of what they would have cost on Sonnet, at list prices;
  // "long": what Claude spent re-reading long conversations (Deep), the cache reads that grow with every reply,
  //   measured at list prices and not estimated, since a shorter conversation's cost cannot be known.
  // Either has to be worth saying: at least $5 and a tenth of all spend, so a small history names nothing.
  var CHEAPER = 'sonnet-5-5';
  function saverOf(convs, total) {
    var seen = new Set(), sonnet = PRICES.filter(function (p) { return p[0] === CHEAPER; })[0];
    var quick = { conversations: 0, usd: 0, cheaper: 0, models: {} }, long = { conversations: 0, usd: 0 };
    convs.forEach(function (c) {
      var tier = complexityOf(c.prompts.length, c.steps), hit = false, deep = false;
      c.usage.forEach(function (u, id) {
        if (seen.has(id)) return;
        seen.add(id);
        var p = priceOf(u.model);
        if (!p) return;
        if ((tier === 'Simple' || tier === 'Medium') && p[1] > sonnet[1]) {
          quick.usd += dollars(u, p);
          quick.cheaper += dollars(u, sonnet);
          quick.models[u.model] = (quick.models[u.model] || 0) + 1;
          hit = true;
        }
        if (tier === 'Deep') {
          long.usd += u.cacheRead * p[1] * (p[3] || 0.1) / 1e6;
          deep = true;
        }
      });
      if (hit) quick.conversations += 1;
      if (deep) long.conversations += 1;
    });
    var saves = quick.usd - quick.cheaper, floor = Math.max(5, total / 10), top = '';
    Object.keys(quick.models).forEach(function (m) { if (!top || quick.models[m] > quick.models[top]) top = m; });
    var round = function (x) { return Math.round(x * 100) / 100; };
    var pick = [];
    if (saves >= floor) pick.push({ kind: 'model', usd: round(saves), conversations: quick.conversations, spent: round(quick.usd), model: top, to: 'claude-' + CHEAPER });
    if (long.usd >= floor) pick.push({ kind: 'long', usd: round(long.usd), conversations: long.conversations });
    pick.sort(function (a, b) { return b.usd - a.usd; });
    return pick[0] || null;
  }
  function bySize(a, b) {
    return b.steps - a.steps || b.prompts.length - a.prompts.length || (a.id < b.id ? -1 : 1);
  }

  // One conversation as Claude reads it: each of the person's messages, then the end of Claude's reply.
  // A long one keeps its first turns and its last, so its start and where it ended both show.
  function transcriptOf(c) {
    // A reply belongs to the prompt before it in the file, which is the order the conversation ran.
    var asked = c.prompts.slice().sort(function (a, b) { return a.seq - b.seq; });
    var turns = asked.map(function (p, i) {
      var until = i + 1 < asked.length ? asked[i + 1].seq : Infinity, said = '';
      c.replies.forEach(function (r) { if (r.seq > p.seq && r.seq < until) said += (said ? '\n' : '') + r.text; });
      if (said.length > TURN_MAX) said = '…' + said.slice(-TURN_MAX).trim();
      return 'Person: ' + p.text.trim() + (p.long ? ' [a long paste, cut]' : '') + (said ? '\nClaude: ' + said : '');
    });
    var whole = turns.join('\n\n');
    if (whole.length <= CONV_MAX) return whole;
    var head = [], tail = [], n = 0, i = 0, j = turns.length - 1;
    while (i <= j && n + turns[i].length <= CONV_MAX / 2) { n += turns[i].length; head.push(turns[i++]); }
    while (j >= i && n + turns[j].length <= CONV_MAX) { n += turns[j].length; tail.unshift(turns[j--]); }
    var left = j - i + 1;
    return head.concat(left > 0 ? ['[' + left + (left === 1 ? ' turn' : ' turns') + ' left out]'] : [], tail).join('\n\n');
  }

  // The conversations Claude reads, newest first: whole while FULL_BUDGET lasts, then by title.
  function forClaude(convs, focusList) {
    var focus = new Set(focusList || []);
    var sorted = convs.slice().sort(function (a, b) {
      return b.prompts[b.prompts.length - 1].ts - a.prompts[a.prompts.length - 1].ts || (a.id < b.id ? -1 : 1);
    });
    // Whole only where the skills are: the conversations behind the work the person repeats.
    var whole = new Map(), full = 0;
    var pick = function (c) {
      if (whole.has(c) || c.listed || full >= FULL_BUDGET) return;
      var text = transcriptOf(c);
      if (!text || (full + text.length > FULL_BUDGET && whole.size)) return;
      full += text.length;
      whole.set(c, text);
    };
    (focusList || []).forEach(pick);
    // Then every conversation in order, newest first, the others as one line each, while LINE_BUDGET lasts.
    var out = [], lines = 0;
    for (var i = 0; i < sorted.length; i++) {
      var c = sorted[i], text = whole.get(c) || '';
      if (!text && (lines += lineSize(c)) > LINE_BUDGET) break;
      out.push({ conv: c, text: text, focus: focus.has(c) });
    }
    return out;
  }
  // About how much of LINE_BUDGET one conversation's line takes.
  function lineSize(c) { return 90 + Math.min(TITLE_MAX, titleOf(c).length) + (c.listed && !c.counted ? 50 : Math.min(FIRST_MAX, firstOf(c).length)); }
  // The start of a conversation's first message, on one line, for Claude to tag it by.
  function firstOf(c) {
    var t = c.opening || (c.prompts[0] && !c.prompts[0].long && c.prompts[0].text) || '';
    return clip(String(t).replace(/\s+/g, ' ').trim(), FIRST_MAX);
  }

  // The read of everything in the store, from the day of the person's first prompt to `now`.
  function finish(store, now) {
    var convs = [], days = new Set(), byDay = {}, sources = {}, prompts = 0, steps = 0, first = Infinity, runs = [], sent = [];
    var runsLeft = 0;
    store.sessions.forEach(function (s) {
      if (s.scheduled && !s.runAt) s.usage.forEach(function (u) { if (u.ts > 0 && (!s.runAt || u.ts < s.runAt)) s.runAt = u.ts; });
      if (s.scheduled && s.runAt > 0) {
        var subR = store.subagents.get(s.id);
        if (subR) subR.usage.forEach(function (u, id) { if (!s.usage.has(id)) s.usage.set(id, u); });
        runs.push(s);
      }
      // A session the person never typed in, started by another session or a script, is no conversation of theirs,
      // but its spend is spend all the same.
      if (!s.prompts.length) {
        if (s.sent && !s.scheduled) {
          var subS = store.subagents.get(s.id);
          if (subS) subS.usage.forEach(function (u, id) { if (!s.usage.has(id)) s.usage.set(id, u); });
          sent.push(s);
        }
        return;
      }
      // The conversation that runs this read is not part of it, nor is an earlier run.
      if (s.launch || s.prompts.some(function (p) { return LAUNCH.test(p.text); })) { if (s.listed) runsLeft += 1; s.out = true; return; }
      if (s.cowork) s.meta = store.titles.get(s.cowork) || '';
      var sub = store.subagents.get(s.id);
      if (sub) sub.usage.forEach(function (u, id) { if (!s.usage.has(id)) s.usage.set(id, u); });
      s.prompts.sort(function (a, b) { return a.ts - b.ts; });
      var own = new Set();
      s.prompts.forEach(function (p) { own.add(dayKey(p.ts)); });
      own.forEach(function (d) { days.add(d); byDay[d] = (byDay[d] || 0) + 1; });
      if (s.prompts[0].ts < first) first = s.prompts[0].ts;
      if (!s.listed || s.counted) prompts += s.prompts.length;
      steps += s.steps;
      sources[s.source] = (sources[s.source] || 0) + 1;
      convs.push(s);
    });
    var to = dayKey(now), from = convs.length ? dayKey(first) : to;
    if (from > to) from = to;
    // A chat the quick pass counted adds its first message: enough to tell a request the person retypes.
    var typed = convs.filter(function (c) { return !c.listed || c.counted; }), phrases = phrasesOf(typed, 5);
    phrases.forEach(function (p) {
      var x = excerptsFor(typed, p.text, 2);
      p.excerpts = x.excerpts;
      p.shown = x.shown;
    });
    var cost = costsOf(convs);
    var info = function (c) {
      var k = cost.get(c) || { usd: 0, model: '' };
      // A chat Claude listed by title carries no messages here: its count is 0 and it is marked listed, never shown as one message.
      return { title: titleOf(c), source: c.source, steps: c.steps, prompts: c.listed && !c.counted ? 0 : c.prompts.length, tools: toolsOf(c),
        listed: !!c.listed, counted: !!c.counted, saved: !!c.saved, wrote: wroteOf(c), ask: firstOf(c),
        first: dayKey(c.prompts[0].ts), last: dayKey(c.prompts[c.prompts.length - 1].ts), usd: k.usd, model: k.model, effort: effortOf(c) };
    };
    // The work the person repeats is found first, across the whole history, so the read can go deep where the skills are.
    // Round by round, so each request and task gets its newest conversation read whole before any gets a second.
    var retyped = retypedOf(typed, new Map()), tasks = tasksOf(typed, retyped, new Map()), focus = [];
    for (var k = 0; k < FOCUS_EACH; k++) {
      retyped.concat(tasks).forEach(function (x) { var c = x.convs[k]; if (c && focus.indexOf(c) < 0) focus.push(c); });
    }
    var read = forClaude(convs, focus), numberOf = new Map();
    read.forEach(function (x, i) { numberOf.set(x.conv, i + 1); });
    var numbers = function (cs) { return cs.map(function (c) { return numberOf.get(c); }).filter(Boolean).sort(function (a, b) { return a - b; }); };
    retyped.forEach(function (x) { x.titles = numbers(x.convs); });
    tasks.forEach(function (x) { x.titles = numbers(x.convs); delete x.convs; });
    // Scheduled runs have no typed prompt but are spend all the same, so the total holds them.
    var models = modelsOf(convs.concat(runs.filter(function (r) { return convs.indexOf(r) < 0; }), sent), now);
    return {
      // Small counts of how the person writes to Claude, for the story's moments: never the words, only how often.
      habits: habitsOf(typed),
      span: { from: from, to: to, days: daysBetween(from, to) + 1 },
      sources: sources,
      files: store.files,
      conversations: convs.length,
      activeDays: days.size,
      // How many conversations ran on each day, for the calendar and the charts over time.
      byDay: byDay,
      prompts: prompts,
      steps: steps,
      // Only conversations with real counts: a listed chat's size is not known here.
      longest: convs.filter(function (c) { return !c.listed; }).sort(bySize).slice(0, 3).map(info),
      phrases: phrases,
      // Requests the person typed to start several conversations, and the skills they ran.
      retyped: retyped.map(function (x) { var o = Object.assign({}, x); delete o.examples; delete o.convs; return o; }),
      skillsUsed: skillsUsedOf(convs, now, numberOf),
      shipped: shippedOf(convs, numberOf),
      models: models,
      // The one change that would cut spend most, or null.
      saver: saverOf(convs, models.usd),
      titles: read.map(function (x) { var t = info(x.conv); t.whole = !!x.text; t.focus = x.focus; return t; }),
      // The conversations' text and links, for Claude only: the command line leaves them out of read.json and the page.
      transcripts: read.map(function (x) { return x.text; }),
      links: read.map(function (x) { return x.conv.link || ''; }),
      retypedExamples: retyped.map(function (x) { return x.examples; }),
      // Tasks the person asks for again, with examples from the whole history, for Claude only.
      tasks: tasks,
      // The chats from Claude's own tool that the read keeps, and those it left out: empty ones, and runs of this read.
      listed: convs.filter(function (c) { return c.listed; }).length,
      listedOut: { empty: store.empty || 0, runs: runsLeft },
      // Scheduled tasks: each with its runs, and the tasks kept that have not run. Then the skills the person keeps.
      scheduled: scheduledOf(runs, store.defs, now),
      savedSkills: savedSkillsOf(store.defs)
    };
  }

  // Each scheduled task's runs: how many, when, the steps Claude took, and the spend at list prices.
  function scheduledOf(runs, defs, now) {
    var by = new Map(), d30 = now - 30 * 864e5, d60 = now - 60 * 864e5, cost = costsOf(runs);
    runs.forEach(function (s) {
      var key = s.scheduled.toLowerCase(), x = by.get(key);
      if (!x) by.set(key, x = { name: s.scheduled, runs: 0, last30: 0, prior30: 0, first: Infinity, last: 0, steps: 0, usd: 0, days: new Set() });
      x.runs += 1;
      x.steps += s.steps;
      x.usd += (cost.get(s) || { usd: 0 }).usd;
      if (s.runAt > d30 && s.runAt <= now) x.last30 += 1;
      else if (s.runAt > d60 && s.runAt <= d30) x.prior30 += 1;
      x.first = Math.min(x.first, s.runAt);
      x.last = Math.max(x.last, s.runAt);
      x.days.add(dayKey(s.runAt));
    });
    defs.forEach(function (d) {
      if (d.def !== 'task') return;
      var key = d.name.toLowerCase();
      if (!by.has(key)) by.set(key, { name: d.name, runs: 0, last30: 0, prior30: 0, first: 0, last: 0, steps: 0, usd: 0, days: new Set() });
    });
    return Array.from(by.values()).sort(function (a, b) { return b.runs - a.runs || (a.name < b.name ? -1 : 1); }).map(function (x) {
      var d = defs.get('task:' + x.name.toLowerCase());
      return { name: x.name, description: d ? d.description : '', runs: x.runs, last30: x.last30, prior30: x.prior30, days: x.days.size,
        first: x.runs ? dayKey(x.first) : '', last: x.runs ? dayKey(x.last) : '', steps: x.steps, usd: Math.round(x.usd * 100) / 100 };
    });
  }
  function savedSkillsOf(defs) {
    var out = [];
    defs.forEach(function (d) { if (d.def === 'skill') out.push({ name: d.name, description: d.description, plugin: d.plugin }); });
    return out.sort(function (a, b) { return a.plugin - b.plugin || (a.name < b.name ? -1 : 1); });
  }

  // How a person writes to Claude, counted from what they typed: thanks, please, questions, the hour, a reply of one word.
  // Only counts leave this function, and a one-word reply only when it is one of these common words.
  var THANKS = /\b(thanks|thank you|thank u|thx|ty)\b/i, PLEASE = /\b(please|pls|plz)\b/i;
  var ONE_WORD = ['continue', 'yes', 'ok', 'okay', 'go', 'proceed', 'perfect', 'great', 'next', 'done', 'nice', 'sure', 'yep', 'yeah',
    'again', 'retry', 'more', 'why', 'thanks', 'shorter', 'better', 'try again', 'keep going', 'go ahead', 'do it', 'looks good', 'lgtm'];
  function habitsOf(convs) {
    var h = { prompts: 0, thanks: 0, please: 0, questions: 0, late: 0, latest: '', longestWords: 0, one: null,
      byHour: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], firstByDay: {} }, ones = {}, latest = -1;
    convs.forEach(function (c) {
      c.prompts.forEach(function (p) {
        var t = String(p.text || '').trim();
        if (!t || !(p.ts > 0) || p.untimed) return;
        h.prompts += 1;
        if (THANKS.test(t)) h.thanks += 1;
        if (PLEASE.test(t)) h.please += 1;
        if (/\?["')\]]*$/.test(t)) h.questions += 1;
        var d = new Date(p.ts), hr = d.getHours();
        if (hr >= 22 || hr < 5) h.late += 1;
        h.byHour[hr] += 1;
        // A day's first message, from five in the morning, so a night's work counts on the day before.
        var dk = dayKey(p.ts - 5 * 36e5), hm = pad(hr) + ':' + pad(d.getMinutes());
        if (!h.firstByDay[dk] || ((+hm.slice(0, 2) + 19) % 24) * 60 + +hm.slice(3) < ((+h.firstByDay[dk].slice(0, 2) + 19) % 24) * 60 + +h.firstByDay[dk].slice(3)) h.firstByDay[dk] = hm;
        // The latest message counts a night from five in the morning, so 1:48 a.m. is later than 11 p.m.
        var at = ((hr + 19) % 24) * 60 + d.getMinutes();
        if (at > latest) { latest = at; h.latest = pad(hr) + ':' + pad(d.getMinutes()); }
        if ((p.words || 0) > h.longestWords) h.longestWords = p.words || 0;
        var w = t.toLowerCase().replace(/[.!?,]+$/, '').replace(/\s+/g, ' ');
        if (ONE_WORD.indexOf(w) >= 0) ones[w] = (ones[w] || 0) + 1;
      });
    });
    Object.keys(ones).sort().forEach(function (w) { if (ones[w] >= 3 && (!h.one || ones[w] > h.one.times)) h.one = { word: w, times: ones[w] }; });
    // The usual start is the middle of the days' first messages, on weekdays.
    var starts = Object.keys(h.firstByDay).filter(function (k) { var g = parseDay(k).getDay(); return g > 0 && g < 6; })
      .map(function (k) { var x = h.firstByDay[k]; return +x.slice(0, 2) * 60 + +x.slice(3); }).sort(function (a, b) { return a - b; });
    if (starts.length) { var mid = starts[Math.floor(starts.length / 2)]; h.usualStart = pad(Math.floor(mid / 60)) + ':' + pad(mid % 60); }
    return h;
  }

  // The complexity tiers and output types Claude tags each conversation with, the app's own (Explore, Data).
  var COMPLEXITY = ['Simple', 'Medium', 'Complex', 'Deep'];
  var OUTPUTS = ['Answer / explanation', 'Code', 'Documentation', 'Email', 'Memo / report', 'Plan / strategy',
    'Analysis / chart', 'Spreadsheet', 'Slide deck', 'Meeting notes', 'Proposal', 'Product copy', 'Blog / article',
    'Social post', 'Design / mockup', 'Contract / legal', 'Other'];

  // What the read calls each app, shared by the page and the command line.
  var NAMES = { code: 'Claude Code', cowork: 'Cowork', chat: 'chat' };
  function listWords(a) { return a.length < 3 ? a.join(' and ') : a.slice(0, -1).join(', ') + ', and ' + a[a.length - 1]; }
  function dayLabel(key) {
    var p = key.split('-');
    return new Date(+p[0], +p[1] - 1, +p[2]).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  }

  // What Claude is asked to write from a read: the topics and subtopics, a tag for each conversation,
  // wins, two things to try, skills from the tasks they repeat, three cards, and two questions.
  // Claude gets the conversations in `r.transcripts`, whole,
  // the titles of older ones, and the phrases' excerpts, nothing else.
  function promptFor(r) {
    var texts = r.transcripts || [], links = r.links || [], retyped = r.retyped || [], used = r.skillsUsed || [];
    var examples = r.retypedExamples || [], tasks = r.tasks || [];
    var where = listWords(Object.keys(r.sources).map(function (k) { return NAMES[k]; }));
    var whole = texts.filter(Boolean).length, lined = r.titles.length - whole;
    var L = [
      "You are reading one person's conversations with Claude, in " + where + ', from ' +
        dayLabel(r.span.from) + ' to ' + dayLabel(r.span.to) + ', newest first. ' +
        (whole ? whole + ' of them are below in full, the ones behind the work the person repeats: ' +
          'what the person typed, and the end of each reply Claude gave, with tool output and long pastes left out. ' : '') +
        (lined ? (whole ? 'The other ' + lined + ' have' : 'Each has') + ' one line: the title, how many messages the person sent, ' +
          'Claude\'s tool steps and what it wrote, and the start of the person\'s first message.' : '') +
        (r.conversations > r.titles.length ? ' The ' + (r.conversations - r.titles.length) + ' oldest are not here; they are counted on the page.' : ''),
      'Read all of it, then tell them what they used AI for, tag each conversation, and draft skills from the tasks they repeat.'];
    var marked = r.titles.filter(function (t, i) { return links[i] && t.focus; }).length;
    if (links.some(Boolean) && !marked) {
      L.push('', 'The conversations with an id came from your own tool for past chats. ' +
        'None of them is marked to read whole, because none holds work the person repeats: do not read any of them, and work from their lines.');
    } else if (links.some(Boolean)) {
      // Claude reads whole only the chats behind the work the person repeats: the skills come from them,
      // and the quick pass has already counted the newest chats' messages (a timing test, 2026-12-17: 22 chats read whole took 2 of the 5 minutes).
      L.push('', 'The conversations with an id came from your own tool for past chats and carry no text here. ' +
        'Before you answer, read whole, with your tool for reading a past conversation, the ' + (marked === 1 ? 'chat' : marked + ' chats') +
        ' marked "read this one whole", and no other: they hold the work the person repeats, and the skills you draft come from them. ' +
        'Read each one to its end: when the tool returns a page token, ask for the next page until there is none. ' +
        'Read what the person typed and what Claude answered; skip tool output. Write from what you read.',
        '', '"read": one entry for every conversation with an id that you read whole, ' +
        '{"n": its number below, "messages": how many messages the person sent in it, counted, such as the turns that start with "Human:", ' +
        '"steps": how many times Claude used a tool in it, such as a web search, a file it read, or an artifact it made, ' +
        'counted, such as the tool calls inside Claude\'s turns, 0 if none, ' +
        '"tools": the tools Claude used in it, by name, such as "web_search" or "artifacts", or [] if none}. ' +
        'Count the messages and steps; never estimate them. Leave out any conversation you did not read whole.');
    }
    L.push(
      '',
      'Answer with one JSON object, with these parts.',
      '',
      '"summary": one short sentence to the person on what this history shows about how they work with AI, ' +
        'specific to them, in 16 words at most, with one comma at most and no numbers.',
      '',
      '"topics": what they used AI for, in four to eight topics, ordered by how many conversations they hold. Each has:',
      '- "label": two to four plain words, such as "Sales call notes" or "Pricing page".',
      '- "sentence": one sentence to the person that starts with "You" and says what the work was, ' +
        'as specific as the conversations allow, with no numbers.',
      '- "subtopics": two to four parts of the topic, never one, each {"label": two to four words, "titles": the numbers of its conversations}.',
      'Every conversation below goes in exactly one subtopic. Put the ones that fit no topic in a last topic labeled "Other".',
      'Keep "Other" small, under a fifth of the conversations: when it grows past that, make another topic from what it holds.',
      'No topic holds more than a quarter of the conversations: split a bigger one into two or more topics.',
      '',
      '"tags": one entry for every conversation below, {"n": its number, "complexity": one of ' + quoted(COMPLEXITY) +
        ', "output": one of ' + quoted(OUTPUTS) + '}.',
      'Complexity: Simple is one quick ask; Medium is a few rounds of drafting or fixing; ' +
        'Complex is many turns with real judgment or several sources; Deep is a long working session that built or decided something.',
      'Complexity is the person\'s effort, told first from how many messages they sent: one message is Simple, or Medium at most, ' +
        'however many tool steps Claude took to answer it. ' +
        'A chat\'s line has no tool steps, because they are not counted in chat: that is not zero. ' +
        'Tell a one-message chat from its first message: a quick question is Simple, and a request for research or a full draft is Medium.',
      'Output is what the conversation produced. Where a conversation says what it wrote, go by that: code files made Code, ' +
        'documents made a document, emails made Email, whatever its title says. ' +
        'A web page may be a site\'s source, a chart, or a page of copy: judge which from what the person asked. ' +
        'A title names its subject before its output: a blog post about a board slide is a Blog / article, and an agent that drafts emails is not an Email.',
      'Code means the conversation wrote or changed software: a script, an app, a site\'s source, a query, a test. ' +
        'Formatting or editing a document, a Notion or Google page, or a spreadsheet is not Code, and neither is a plan to build something.',
      'Tag every conversation from what you have of it: its text, or its line. ' +
        'A chat with no message count that you did not read gets no tag.',
      '',
      '"wins": up to three things their AI work delivered that the conversations show, each ' +
        '{"head": a short sentence that names the result, which the page sets in bold, "sentence": one more sentence on what it took}. ' +
        'Write plain text in every field but a skill\'s instructions, with no Markdown. ' +
        'State facts from the conversations, not praise.',
      '',
      '"skills": up to three skills, most repeated first, so Claude does each task without the person explaining it again. ' +
        (retyped.length || tasks.length ? 'Draft them first from the ' + (retyped.length && tasks.length ? 'requests and tasks' : retyped.length ? 'requests' : 'tasks') +
          ' listed at the end, which were counted across the person\'s whole history, then from' : 'Draft them from') +
        ' tasks you see the person ask for in at least three of the conversations above' +
        (r.phrases.length ? ', using the phrases they keep typing, listed at the end, as clues' : '') + '. ' +
        'Write each from its examples: the steps the person asks for, what they correct in their next message, and what they expect back. ' +
        'Draft one only for real work the person hands Claude again and again. Leave out a request that only steers a conversation, ' +
        'such as approving, continuing, committing, or asking for a retry, and anything another program wrote. Each has:',
      // A read with no request retyped has no such list, so the field is 0 (a read in Claude Code, 2026-12-18).
      retyped.length ? '- "retyped": the number of the request it comes from in the list of requests that start conversations, or 0.'
        : '- "retyped": 0, since this read found no request the person retypes.',
      '- "task": the number of the task it comes from in the list of tasks asked for again, or 0.',
      '- "conversations": the numbers of the conversations where the person asked for it.',
      '- "name": two to four lowercase words joined by hyphens.',
      '- "say": the three to eight words the person would say to Claude to run it, in their own voice, such as "turn this call into CRM notes".',
      '- "description": one or two sentences that start with "Use when" and say when Claude should run it, specific about what sets it off.',
      '- "instructions": the skill\'s body in Markdown, under 400 words: what Claude gathers or asks for first, the steps as a numbered list, ' +
        'what it produces, and the cases to watch for, in the person\'s own words where the conversations show them, ' +
        'with the corrections they made along the way. ' +
        'Write any person, company, email address, or figure from the conversations as a placeholder such as [customer] or [amount].',
      'If no task repeats in three conversations, give an empty list.');
    if (r.sources.code) {
      L.push('',
        '"agents": up to two Claude Code agents, for work the person asks Claude for in at least three of the conversations ' +
          'that takes many steps with tools (each conversation lists its steps and the tools Claude ran most), ' +
          'such as research that reads several sources, or a change that edits, tests, and opens a pull request. ' +
          'An agent works through several steps on its own; a skill is one well-defined task, so leave out work a skill above covers. Each has:',
        '- "conversations": the numbers of the conversations that show the work.',
        '- "name", "say", and "description" as a skill has them.',
        '- "problem": one sentence on what the person does by hand today, from the conversations.',
        '- "steps": three to six short steps the agent takes, each starting with a verb.',
        '- "tools": the Claude Code tools it needs, from Read, Grep, Glob, Edit, Write, Bash, WebFetch, and WebSearch.',
        '- "risks": one sentence on what the person should check in its work.',
        '- "success": up to three short signs it works, such as "the pull request passes its checks".',
        '- "instructions": the agent\'s system prompt in Markdown, under 400 words, written to the agent: its job, the steps, ' +
          'what it hands back, and when to stop and ask, with placeholders as a skill\'s instructions have them.',
        'If no such work repeats in three conversations, give an empty list.');
    }
    if (used.length && retyped.length) {
      L.push('', '"covered": when a skill the person already runs, listed at the end, does the same task as a request they retype, ' +
        'draft no skill for that request, and add {"retyped": its number, "skill": the skill\'s name} here instead.');
    }
    L.push(
      '',
      '"moments": three or four moments from these conversations that this person would laugh at, recognize at once, and want to post. ' +
        'Tell each the way a friend who watched over their shoulder would: specific, warm, and a little funny, with the real detail, ' +
        'such as the hour, the count, the deadline, or the thing they kept asking for. ' +
        'Good moments: a request reworded five times in one afternoon, a deck finished eleven minutes before the meeting, ' +
        'a task handed to Claude the same way every Monday, a long back-and-forth that ended with one perfect line. Each has ' +
        '{"kicker": two to five words, "hero": the one figure or word the screen shows huge, twelve characters at most, such as "4×", "11 min", or "Monday", ' +
        '"big": the rest of the moment in six to twelve words, read after the hero, ' +
        '"line": the detail in under 60 characters, then the punchline in under 50, so each fits on one line, ' +
        '"say": the same moment and the same punchline as one or two sentences the person would post, in their own voice, starting with "I" or "My"}. ' +
        'The data is the smart part, so the words are there to be funny. The kicker sets up the joke, the way a friend leans in: ' +
        '"A perfectly normal thing to feel strongly about," "Cutting it close." The punchline lands it: pithy, sharp, and specific, ' +
        'the teasing of a friend who knows them well, never cruel. Aim the joke at the work or the habit, never at Claude. ' +
        'Joke with them, not at them: we can be the butt of the joke ' +
        '("We also write our grocery lists in the parking lot."), and a short question can land. ' +
        'For a request made shorter four times: "Who wrote the final draft? The world may never know." ' +
        'No soft "X, but for Y" lines and no explaining the joke. ' +
        'Include one moment about a small thing they insist on every time, and make the last one sincere, kicker "Jokes aside": ' +
        'something they are good at, with the evidence, that they would be glad to post. ' +
        'The joke is in the situation, never at the person\'s expense: no title, type, or label for them, and nothing that makes them look careless or slow. ' +
        'Write any person, company, product, or figure from the conversations as a placeholder such as [customer], ' +
        'or leave it out, since a coworker may read it. Give no spend and no count the conversations do not show.',
      '',
      '"questions": two questions this person might ask about their own AI use, in their voice, ' +
        'that the topics and tags can answer.',
      '',
      'Leave runs and tests of this read itself out of the wins, moments, skills, and agents.',
      '',
      'Write plainly, to the person. No praise, no grade, no score, and no em dashes.',
      'Answer with the JSON object alone, in this shape:',
      '{"summary":"","topics":[{"label":"","sentence":"","subtopics":[{"label":"","titles":[1]}]}],' +
        '"tags":[{"n":1,"complexity":"Medium","output":"Code"}],"wins":[{"head":"","sentence":""}],' +
        '"skills":[{"retyped":1,"task":0,"conversations":[1],"name":"","say":"","description":"","instructions":""}],' +
        (used.length && retyped.length ? '"covered":[{"retyped":1,"skill":""}],' : '') +
        (r.sources.code ? '"agents":[{"conversations":[1],"name":"","say":"","description":"","problem":"","steps":[""],' +
          '"tools":["Read"],"risks":"","success":[""],"instructions":""}],' : '') +
        '"moments":[{"kicker":"","hero":"","big":"","line":"","say":""}],"questions":["",""]}',
      '',
      'The conversations, newest first:');
    r.titles.forEach(function (t, i) {
      // The person's messages, Claude's steps, and what it wrote, so a conversation is tagged from counts, not from its title.
      var w = t.wrote || {}, made = [];
      if (w.code) made.push('wrote ' + plural(w.code, 'code file', 'code files'));
      if (w.pages) made.push('wrote ' + plural(w.pages, 'web page', 'web pages'));
      if (w.docs) made.push('wrote ' + plural(w.docs, 'document', 'documents'));
      if (w.emails) made.push('drafted or sent ' + plural(w.emails, 'email', 'emails'));
      L.push('', '## ' + (i + 1) + '. ' + t.title + ' (' + NAMES[t.source] + ', ' + dayLabel(t.last) + ', ' +
        (t.listed && !t.counted ? 'listed' : plural(t.prompts, 'message', 'messages') + ' from the person' +
          (t.steps ? ', ' + plural(t.steps, 'tool step', 'tool steps') + (t.tools && t.tools.length ? ': ' + t.tools.join(', ') : '') : '') +
          (made.length ? '; ' + made.join(', ') : '')) + ')');
      if (links[i]) L.push('conversation id: ' + links[i] + (t.focus ? ', read this one whole' : ''));
      if (texts[i]) L.push(texts[i]);
      else if (t.ask) L.push('First message: ' + t.ask);
    });
    if (retyped.length) {
      L.push('', 'Requests the person typed to start several conversations, counted from the first message of each, with its newest wordings:');
      retyped.forEach(function (x, i) {
        L.push((i + 1) + '. In ' + x.conversations + ' conversations, from ' + dayLabel(x.days[0]) + ' to ' + dayLabel(x.days[x.days.length - 1]) +
          (x.titles.length ? '; in the list above: ' + x.titles.join(', ') : ''));
        (examples[i] || [x.shown]).forEach(function (t) { L.push('   - ' + t); });
      });
    }
    if (tasks.length) {
      L.push('', 'Tasks the person asked for in several conversations, anywhere in them, from the whole history, with examples as they happened, newest first. ' +
        'Each example is the request, the end of Claude\'s reply, and what the person typed next:');
      tasks.forEach(function (x, i) {
        L.push('', 'Task ' + (i + 1) + '. In ' + x.conversations + ' conversations, from ' + dayLabel(x.from) + ' to ' + dayLabel(x.to) +
          (x.titles.length ? '; in the list above: ' + x.titles.join(', ') : ''));
        x.examples.forEach(function (t) { L.push('---', t); });
      });
    }
    if (used.length) {
      L.push('', 'Skills the person already runs in Claude Code or Cowork, with their runs: ' +
        used.map(function (u) { return u.name + ' (' + u.runs + ')'; }).join(', ') + '.');
    }
    if (r.phrases.length) {
      L.push('', 'Phrases the person typed in several conversations, with prompts that hold them:');
      r.phrases.forEach(function (p, i) {
        L.push((i + 1) + '. "' + p.shown + '", in ' + p.conversations + ' conversations');
        p.excerpts.forEach(function (x) { L.push('   - ' + x); });
      });
    }
    return L.join('\n');
  }
  // ---- What leaves the page ----
  // A card's text, for a channel, and a skill's message, for a teammate, are the two things a person passes on.
  // Each is built here from counts and from words the page shows before it copies them.
  var SITE = 'sightlift.ai/free';
  // Every share ends with the way in, worded as what the reader gets, then what it asks of them and where their history goes.
  var ASK = 'Paste one sentence into Claude. Your data never leaves Claude.';
  // The way in is worded as what the reader gets: the same words on a card and in its text.
  function wayIn(r, card) {
    if (card && card.kind === 'moment') return card.m.from === 'typed' ? 'Find what you retype' : 'Get yours';
    if (card && card.kind === 'phrase') return card.typed ? 'Find what you retype' : 'Find what you say most';
    return (r.retyped || []).length ? 'Find what you retype' : 'Get yours';
  }
  function back(get) { return [get + ': ' + SITE, ASK]; }
  function parseDay(k) { var p = String(k).split('-'); return new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2])); }
  function keyDay(d) { return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }
  function plusDays(d, n) { var x = new Date(d); x.setDate(x.getDate() + n); return x; }
  // Each day of the last weeks as a level from 0 to 4, weekdays down and weeks across; -1 is a day after the read.
  function dayLevels(r, weeks) {
    var byDay = r.byDay || {}, end = parseDay(r.span.to);
    var start = plusDays(end, -((end.getDay() + 6) % 7) - 7 * (weeks - 1)), max = 0, grid = [], d;
    for (d = start; d <= end; d = plusDays(d, 1)) max = Math.max(max, byDay[keyDay(d)] || 0);
    for (var i = 0; i < 7; i++) {
      var line = [];
      for (var w = 0; w < weeks; w++) {
        d = plusDays(start, 7 * w + i);
        var n = byDay[keyDay(d)] || 0;
        line.push(d > end ? -1 : n ? Math.min(4, Math.ceil(4 * n / Math.max(max, 1))) : 0);
      }
      grid.push(line);
    }
    return grid;
  }
  // The same days as squares that paste as plain text: the shape of the work, and none of it.
  function squares(r, weeks) {
    return dayLevels(r, weeks || 12).map(function (line) {
      return line.map(function (lv) { return lv < 0 ? '' : lv === 0 ? '⬜' : lv < 3 ? '🟧' : '🟫'; }).join('');
    }).filter(Boolean).join('\n');
  }
  function longestStreak(byDay) {
    var keys = Object.keys(byDay || {}).sort(), best = 0, run = 0, prev = null;
    keys.forEach(function (k) {
      run = prev && keyDay(plusDays(parseDay(prev), 1)) === k ? run + 1 : 1;
      best = Math.max(best, run);
      prev = k;
    });
    return best;
  }
  // The three figures the opening and the summary card both show.
  function figures(r) {
    var out = [[r.conversations, r.conversations === 1 ? 'conversation' : 'conversations'],
      [r.activeDays, r.activeDays === 1 ? 'day with AI' : 'days with AI']];
    var commits = r.shipped && r.shipped.commit, run = longestStreak(r.byDay), top = (r.retyped || [])[0];
    // The third count is the one a coworker can ask about. A request typed again and again comes first,
    // because it is what the page turns into a skill and what a reader can find in their own history.
    // Commits follow, for a person who codes with Claude: one commit for every four conversations.
    // A run of days is a count only from five, and a short history has two counts.
    // A third part is the count as a sentence, for the text a person pastes.
    if (top) out.push([top.conversations, 'times you typed one request', 'one request typed ' + count(top.conversations) + ' times']);
    else if (commits && commits * 4 >= r.conversations) out.push([commits, commits === 1 ? 'commit' : 'commits']);
    else if (run >= 5) out.push([run, 'days in a row']);
    else if (commits) out.push([commits, commits === 1 ? 'commit' : 'commits']);
    return out;
  }
  function count(n) { return Number(n).toLocaleString('en-US'); }
  function clock(hm) {
    var p = String(hm).split(':'), h = +p[0], m = p[1];
    return (h % 12 || 12) + ':' + m + (h < 12 ? ' a.m.' : ' p.m.');
  }
  // Conversations by weekday, Monday first, with the busiest and quietest days and the share on weekends.
  var WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
  function weekOf(byDay) {
    var c = [0, 0, 0, 0, 0, 0, 0], all = 0;
    Object.keys(byDay || {}).forEach(function (k) { var n = byDay[k] || 0; c[(parseDay(k).getDay() + 6) % 7] += n; all += n; });
    if (all < 10) return null;
    var top = 0, low = 0;
    c.forEach(function (n, i) { if (n > c[top]) top = i; if (n < c[low]) low = i; });
    if (c[top] === c[low]) return null;
    var wkend = Math.round((c[5] + c[6]) / all * 100);
    return { counts: c, top: top, busiest: WEEKDAYS[top] + 's',
      facts: ['Busiest on ' + WEEKDAYS[top] + 's', 'Quietest on ' + WEEKDAYS[low] + 's', wkend ? wkend + '% on weekends' : 'Weekends off'] };
  }
  function weekday(k) {
    return parseDay(k).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' });
  }
  function clean(x, max) { return typeof x === 'string' ? cutChars(x.replace(/\s+/g, ' ').trim(), max) : ''; }
  var LABEL = /\b(you are|you're|you’re|archetype|persona|personality|type of|kind of person|title|badge|grade|score|rank)\b/i;
  // The story's moments: one true thing each, a card a person might pass on, from the counts and from Claude's own moments.
  // Each has a kicker, a big line, one more line, and "say", the sentence it pastes as, in the person's voice.
  // "from" says what of the person's it holds, so the page can say so before it is copied.
  // extra: {topic: {label, pct}} from the page, which knows the topics' shares.
  // A line for the one-word reply a person sends most, said warmly and never at their expense.
  // Each is a short, sharp joke about the word, aimed at the situation, never cruel.
  var KISS = 'Claude is framing that one.', AGAIN = 'Claude tried again. It always does.', OK = 'Claude takes that as a standing ovation.';
  var ONE_LINE = { why: 'Claude has met toddlers with fewer follow-ups.', better: 'Claude has never once heard “best.”',
    shorter: 'Like asking your barber for a little more off the top.', perfect: KISS, great: KISS, nice: KISS, 'looks good': KISS,
    lgtm: 'The four most beautiful letters in software.', thanks: 'Claude says you’re welcome. Every time.',
    again: AGAIN, retry: AGAIN, 'try again': AGAIN, more: 'Claude has never once said “that’s enough.”',
    yes: OK, ok: OK, okay: OK, sure: OK, yep: OK, yeah: OK, done: 'Claude hears that as “I love you.”' };
  // In the person's own voice, a question to them does not work, so a word with one gets its own line.
  var ONE_SAY = {};
  function spelled(n) { return ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'][n] || count(n); }
  function moments(r, a, extra) {
    var out = [], h = r.habits || {}, typed = (r.retyped || [])[0], best = null;
    Object.keys(r.byDay || {}).sort().forEach(function (k) { if (!best || r.byDay[k] > r.byDay[best]) best = k; });
    if (best && r.byDay[best] >= 3) {
      out.push({ id: 'busiest', from: 'counts', kicker: 'Your busiest day', hero: count(r.byDay[best]),
        big: 'conversations on ' + weekday(best), line: 'Your busiest day with Claude. Lunch was optional.',
        say: 'Lunch was optional on ' + weekday(best) + ', when I had ' + plural(r.byDay[best], 'conversation', 'conversations') + ' with Claude.' });
    }
    var t = extra && extra.topic;
    if (t && t.label) {
      out.push({ id: 'topic', from: 'topic', kicker: 'What you use Claude for most', hero: t.pct + '%', big: t.label,
        line: 'Of your conversations, more than any other topic. It might need its own calendar.',
        say: t.label + ' takes up ' + t.pct + '% of my conversations with Claude, more than anything else I do with it.' });
    }
    // Once Claude has answered, the request shows only when Claude drafted a skill for it or found one the person runs,
    // so a request that is no real task, such as a reply, never becomes the greatest hit.
    var mine1 = function (list) { return Array.isArray(list) && list.some(function (x) { return x && Number(x.retyped) === 1; }); };
    if (typed && a && Array.isArray(a.skills) && !mine1(a.skills) && !mine1(a.covered)) typed = null;
    if (typed) {
      out.push({ id: 'typed', from: 'typed', quote: true, kicker: 'Your greatest hit', big: typed.shown,
        line: 'You typed it to start ' + plural(typed.conversations, 'conversation', 'conversations') +
          '. Claude could finish it for you. Now it will.', punch: 'Claude could finish it for you. Now it will.',
        say: 'My greatest hit with Claude: “' + typed.shown + '” I typed it to start ' + plural(typed.conversations, 'conversation', 'conversations') +
          '. Claude could finish it for me by now.' });
    }
    // Claude's moments and the small counts take turns, so the story alternates its kinds.
    var mine = [], fun = [];
    (Array.isArray(a && a.moments) ? a.moments : []).slice(0, 4).forEach(function (m, i) {
      var kicker = clean(m && m.kicker, 60), big = clean(m && m.big, 110), line = clean(m && m.line, 200), say = clean(m && m.say, 240),
        hero = clean(m && m.hero, 12);
      if (!big || !say || LABEL.test(kicker + ' ' + big + ' ' + say)) return;
      mine.push({ id: 'claude' + i, from: 'claude', kicker: kicker || 'A moment', hero: hero, big: big, line: line, say: say });
    });
    var base = out;
    out = fun;
    if (h.thanks >= 5) {
      var nice = 'When the machines take over, they’ll remember you kindly.';
      out.push({ id: 'thanks', from: 'counts', kicker: 'Raised right', hero: count(h.thanks), big: 'times you said “thank you” to Claude',
        line: (h.please >= 3 ? 'And “please” ' + count(h.please) + ' times. ' : '') + nice,
        say: 'I\'ve said “thank you” to Claude ' + count(h.thanks) + ' times' + (h.please >= 3 ? ' and “please” ' + count(h.please) + ' times' : '') +
          ', so I’m counting on a kind memory when the machines take over.' });
    }
    if (h.one) {
      out.push({ id: 'one', from: 'counts', kicker: 'Your favorite word', hero: '“' + h.one.word + '”', big: 'your favorite one-word message to Claude',
        // After the thank-yous, the line calls back to them: a message of one word has no please in it.
        line: 'Sent on its own ' + count(h.one.times) + ' times' + (h.thanks >= 5 && h.please >= 3 ? ', never with a “please.” ' : '. ') +
          (ONE_LINE[h.one.word] || 'Enough said.'),
        say: 'My favorite one-word message to Claude is “' + h.one.word + '.” I\'ve sent it on its own ' + count(h.one.times) + ' times. ' +
          (ONE_SAY[h.one.word] || ONE_LINE[h.one.word] || '') });
    }
    var hr = h.latest ? +h.latest.split(':')[0] : 12;
    if (h.late >= 3 && (hr >= 22 || hr < 5)) {
      out.push({ id: 'late', from: 'counts', kicker: 'After hours', hero: clock(h.latest), big: 'your latest message to Claude',
        line: count(h.late) + ' messages after 10 p.m. Claude doesn’t sleep. That wasn’t a challenge.',
        punch: 'Claude doesn’t sleep. That wasn’t a challenge.',
        say: 'Claude doesn’t sleep, and I tested that at ' + clock(h.latest) });
    }
    if (h.questions >= 10 && h.prompts) {
      var every = Math.max(2, Math.round(h.prompts / h.questions));
      out.push({ id: 'questions', from: 'counts', kicker: 'Curious', hero: count(h.questions), big: 'questions you asked Claude',
        line: 'One in every ' + spelled(every) + ' of your messages ends in a question mark. That’s not a habit. That’s a method.', punch: 'That’s not a habit. That’s a method.', sayPunch: 'That’s not a habit. That’s a method.',
        say: 'One in every ' + spelled(every) + ' of my messages to Claude is a question, ' + count(h.questions) + ' so far. Call it a method.' });
    }
    if (h.longestWords >= 300) {
      var pages = Math.max(1, Math.round(h.longestWords / 500));
      out.push({ id: 'longest', from: 'counts', kicker: 'The long one', hero: count(h.longestWords), big: 'words in one message',
        line: 'About ' + spelled(pages) + (pages === 1 ? ' page' : ' pages') + ' in one go. We hope you didn’t type that with your hands.',
        say: 'Yes, I typed all ' + count(h.longestWords) + ' words of my longest message to Claude.' });
    }
    // Two that are simply good news: a run of days, and the range of work Claude does for the person.
    var run = longestStreak(r.byDay || {}), wk = weekOf(r.byDay);
    if (run >= 5) {
      out.push(Object.assign({ id: 'run', from: 'counts', kicker: 'On a roll', hero: count(run), big: 'days in a row with Claude',
        line: 'Your longest run. Your gym would be thrilled.',
        say: 'My gym would envy this streak: ' + count(run) + ' days in a row with Claude' + (wk ? ', busiest on ' + wk.busiest : '') + '.' },
        wk ? { week: wk.counts, weekTop: wk.top, facts: wk.facts } : {}));
    }
    // Commits come only from Claude Code, so a read with Claude Code and a few commits says so, however many other conversations it holds.
    var commits = r.shipped && r.shipped.commit;
    if (commits >= 5) {
      var prs = r.shipped.prOpened || 0;
      out.push({ id: 'shipped', from: 'counts', kicker: 'Shipped', hero: count(commits), big: commits === 1 ? 'commit made with Claude' : 'commits made with Claude',
        line: (prs ? plural(prs, 'pull request', 'pull requests') + ' opened along the way. ' : '') + 'Your standup just got a lot shorter.',
        say: 'Claude and I shipped ' + plural(commits, 'commit', 'commits') + (prs ? ' and opened ' + plural(prs, 'pull request', 'pull requests') : '') + '.' });
    }
    // The scheduled tasks: work that started without the person starting it.
    var sch = (r.scheduled || []).filter(function (x) { return x.runs > 0; }), runs = sch.reduce(function (n, x) { return n + x.runs; }, 0);
    if (runs >= 5) {
      var topTask = taskName(sch[0].name);
      out.push({ id: 'scheduled', from: 'counts', kicker: 'On a schedule', hero: count(runs), big: 'runs of your scheduled tasks',
        line: plural(sch.length, 'task', 'tasks') + ' on a schedule, and ' + topTask + ' ran most. That’s a lot of work you didn’t have to start.',
        say: 'While I was busy with other things, Claude ran my ' + plural(sch.length, 'scheduled task', 'scheduled tasks') + ' ' + plural(runs, 'time', 'times') + '.' });
    }
    // The human moments lead, and the plain counts (the busiest day, the top topic) come last, after the request typed most.
    var lead = [];
    // The one-word message follows the thank-yous, which its line calls back to.
    if (fun[0] && fun[1] && fun[0].id === 'thanks' && fun[1].id === 'one') { lead.push(fun.shift()); }
    for (var i = 0; i < Math.max(mine.length, fun.length); i++) {
      if (fun[i]) lead.push(fun[i]);
      if (mine[i]) lead.push(mine[i]);
    }
    var typedOnes = base.filter(function (m) { return m.id === 'typed'; }), plain = base.filter(function (m) { return m.id !== 'typed'; });
    return lead.concat(typedOnes, plain);
  }

  // card: {kind}, with the words its kind needs. Every text ends with the way in.
  function shareText(r, card) {
    var sameYear = r.span.from.slice(0, 4) === r.span.to.slice(0, 4), L = [], kind = card && card.kind;
    function shortDay(k) { return sameYear ? dayLabel(k).replace(/, \d{4}$/, '') : dayLabel(k); }
    var span = shortDay(r.span.from) + ' to ' + shortDay(r.span.to);
    if (kind === 'moment') L.push(card.m.say);
    else if (kind === 'phrase') L.push(card.typed ? 'What I type to Claude most: “' + card.phrase + '” (to start ' + plural(card.conversations, 'conversation', 'conversations') + ')'
      : 'What I say to Claude most: “' + card.phrase + '” (' + plural(card.conversations, 'conversation', 'conversations') + ')');
    else {
      L.push('My work with AI, ' + span, squares(r, 12),
        figures(r).map(function (f) { return f[2] || count(f[0]) + ' ' + f[1]; }).join(' · '));
      // The topics are on it only when the person chose them.
      if (card && card.topics && card.topics.length) L.push('Mostly: ' + card.topics.join(' · '));
    }
    return L.concat(back(wayIn(r, card))).join('\n');
  }
  // d: {name, say, desc, body, tools, retyped, from}; what: 'skill' or 'agent'. It reads as a note, not a file:
  // what it is, how to keep it, and where it came from, then the steps Claude follows, and one line with its name and when Claude uses it.
  // The way in is the last line, so the gift is read first and the message holds one thing to paste.
  function teammateMessage(d, what) {
    what = what === 'agent' ? 'agent' : 'skill';
    var L = ['A Claude ' + what + ' for you: ' + (d.say ? '“' + d.say + '.”' : d.name + '.'),
      what === 'agent'
        ? 'To build it, paste this whole message into Claude and say “build this agent.” Claude Code saves it as an agent; elsewhere, Claude saves it as a skill.'
        : 'To keep it, paste this whole message into Claude and say “save this skill.”',
      d.retyped ? 'My own Claude found it in a request I typed ' + d.retyped + ' times.'
        : 'My own Claude drafted it from ' + plural(d.from, 'conversation', 'conversations') + ' of mine.',
      '', String(d.body || '').trim(), '', 'Name it ' + d.name + '.' + (d.desc ? ' ' + d.desc : '')];
    if (d.tools && d.tools.length) L.push('Tools: ' + d.tools.join(', '));
    L.push('', (d.retyped ? 'Find what you retype' : 'See what your Claude drafts for you') + ': ' + SITE);
    return L.join('\n');
  }
  // ---- Topics when Claude has not sorted the conversations ----
  // The page sorts the titles itself, by the kind of work a title names and the tools the conversation used
  // (a CRM, a mailbox, a meeting recorder), so a read that Claude never tagged still shows what the person works on.
  // The first rule that matches wins; a title nothing matches stays out of the topics.
  var SORT = [
    ['Legal and security', [[/\b(dpa|nda|contract|terms|legal|subprocessor)/, 'Contracts'], [/\b(soc ?2|security|password|device|privacy|compliance|vendor)/, 'Security and compliance']]],
    ['Sales and customers', [[/follow[- ]?up|nudge|check[- ]in/, 'Follow-ups'], [/\b(call prep|prep\b|agenda|briefing)/, 'Call prep'],
      [/\b(pipeline|deal|crm|hubspot|forecast)/, 'Pipeline'], [/\b(proposal|pricing|quote|order form|pilot)/, 'Proposals and pricing'],
      [/\b(prospect|lead|icp|outreach|linkedin)/, 'Prospecting'], [/\b(demo|pitch|customer|account|onboarding|renewal|sales)/, 'Customers']]],
    ['Email and messages', [[/\b(email|e-mail|inbox|reply|intro\b|introduction|thank-you|letter)/, 'Emails'], [/\b(message|slack|dm\b|post to)/, 'Messages']]],
    ['Meetings', [[/\b(transcript|recap|notes\b|summary)/, 'Notes and recaps'], [/\b(schedul|calendar|invite|join|auto-admit)/, 'Scheduling'],
      [/\b(meeting|call\b|calls\b|1:1|standup|interview|voice)/, 'Calls and meetings']]],
    ['Decks and documents', [[/\b(deck|slide|presentation)/, 'Decks'], [/\b(memo|brief|one-pager|doc\b|document|report|runbook|guide|plan\b|notion|google docs?|confluence|formatting)/, 'Documents'],
      [/\b(blog|post|article|copy|newsletter|page)/, 'Writing']]],
    ['Data and analysis', [[/\b(chart|dashboard|visuali)/, 'Charts and dashboards'], [/\b(export|spreadsheet|sheet|csv)/, 'Exports and sheets'],
      [/\b(usage|metric|token|spend)/, 'Usage and metrics'], [/\b(analysis|analyze|data)/, 'Analysis']]],
    ['Code and fixes', [[/\b(fix|bug|error|crash)/, 'Fixes'], [/\b(test|ci\b)/, 'Tests'], [/\b(build|deploy|release)/, 'Builds and deploys'],
      [/\b(merge|pr\b|wave|step \d|review)/, 'Pull requests'], [/\b(refactor|api|code|repo|script)/, 'Code']]],
    ['Strategy and planning', [[/\b(positioning|messaging|narrative)/, 'Positioning'], [/\b(roadmap|plan\b|okr|goal|prioriti)/, 'Plans'],
      [/\b(strategy)/, 'Strategy']]],
    ['Research', [[/\b(compare|evaluate|options|vs\b)/, 'Comparisons'], [/\b(research|find|search|look up)/, 'Research']]]
  ];
  var SORT_TOOLS = [[/__(search_crm_objects|get_crm_objects|manage_crm_objects|crm_property_history)$/, 'Sales and customers', 'Pipeline'],
    [/__(create_draft|get_thread|search_threads|send_message|reply|forward)$/, 'Email and messages', 'Emails'],
    [/__(get_meetings?|get_meeting_transcript|search_meetings|list_meetings)$/, 'Meetings', 'Notes and recaps']];
  var SORT_OUT = [[/^blog\b|\bblog post\b/, 'Blog / article'], [/\bagent\b/, 'Plan / strategy'], [/\b(email|reply|intro\b|thank-you|follow[- ]?up email|nudge)/, 'Email'], [/\b(deck|slide)/, 'Slide deck'], [/\b(proposal|quote)/, 'Proposal'],
    [/\b(memo|brief|report)/, 'Memo / report'], [/\b(doc\b|document|runbook|guide)/, 'Documentation'], [/\b(plan|strategy|roadmap)/, 'Plan / strategy'],
    [/\b(analysis|chart|dashboard)/, 'Analysis / chart'], [/\b(contract|dpa|nda|terms)/, 'Contract / legal'], [/\b(blog|article)/, 'Blog / article'],
    [/\b(linkedin|blog|social) post/, 'Social post']];
  // The wide subtopics the page sorts into when nothing narrower matches: a place to count work, too wide to be a skill.
  var BROAD = ['Customers', 'Writing', 'Documents', 'Analysis', 'Code', 'Research', 'Strategy', 'Messages', 'Calls and meetings'];
  // A conversation's complexity when Claude has not tagged it, from how many messages the person sent and how many steps Claude took.
  // The person's messages lead: one ask that Claude answered in 30 tool steps was still one ask (Jason's read, 2026-12-16).
  function complexityOf(prompts, steps) {
    prompts = prompts || 0; steps = steps || 0;
    if (prompts > 12 || steps >= 150) return 'Deep';
    if (prompts <= 1) return steps <= 15 ? 'Simple' : 'Medium';
    if (prompts <= 4) return steps <= 60 ? 'Medium' : 'Complex';
    return 'Complex';
  }
  function sortLocally(titles) {
    var topics = {}, order = [], tags = [];
    (titles || []).forEach(function (t, i) {
      var s = String(t.title || '').toLowerCase(), hit = null;
      SORT.some(function (g) { return g[1].some(function (r) { if (r[0].test(s)) { hit = [g[0], r[1]]; return true; } return false; }); });
      if (!hit) (t.tools || []).some(function (name) { return SORT_TOOLS.some(function (r) { if (r[0].test(name)) { hit = [r[1], r[2]]; return true; } return false; }); });
      // What a conversation wrote comes before its title's words: code files made Code, whatever the title names.
      // A chat known only by its title gets no output here: a title names a subject, not what the work made.
      var w = t.wrote || {};
      if (w.code && w.code >= (w.docs || 0)) tags.push({ n: i + 1, output: 'Code' });
      else if (!t.listed) SORT_OUT.some(function (r) { if (r[0].test(s)) { tags.push({ n: i + 1, output: r[1] }); return true; } return false; });
      if (!hit) return;
      if (!topics[hit[0]]) { topics[hit[0]] = {}; order.push(hit[0]); }
      (topics[hit[0]][hit[1]] = topics[hit[0]][hit[1]] || []).push(i + 1);
    });
    return {
      topics: order.map(function (label) {
        return { label: label, subtopics: Object.keys(topics[label]).map(function (k) { return { label: k, titles: topics[label][k] }; }) };
      }),
      tags: tags, local: true
    };
  }
  function plural(n, one, many) { return n + ' ' + (n === 1 ? one : many); }
  // A task or skill's folder name as words: post-call-loop reads "Post call loop".
  // A saved name as words: "exec-ai-update" reads "Exec AI update."
  var ACRONYMS = /^(ai|crm|pr|prs|api|qa|ui|ux|ci|sql|kpi|okr|qbr|seo|gtm|csm|sdr|mcp)$/i;
  function taskName(name) {
    var t = String(name || '').replace(/^[a-z0-9-]+:/i, '').replace(/[-_]+/g, ' ').trim()
      .split(' ').map(function (w) { return ACRONYMS.test(w) ? w.toUpperCase() : w; }).join(' ');
    return t.charAt(0).toUpperCase() + t.slice(1);
  }
  function quoted(list) { return list.map(function (x) { return '"' + x + '"'; }).join(', '); }

  root.SLCount = {
    NAMES: NAMES, COMPLEXITY: COMPLEXITY, OUTPUTS: OUTPUTS, promptFor: promptFor, listWords: listWords, transcriptOf: transcriptOf,
    dayKey: dayKey, isTranscript: isTranscript, SKIP_DIRS: SKIP_DIRS, sortLocally: sortLocally, BROAD: BROAD, complexityOf: complexityOf, wanted: wanted, pickFiles: pickFiles,
    newStore: newStore, addListed: addListed, savedChats: savedChats, newSession: newSession, scanFile: scanFile,
    readJob: readJob, scanUsage: scanUsage, finish: finish, phrasesOf: phrasesOf,
    SITE: SITE, dayLevels: dayLevels, squares: squares, figures: figures, moments: moments, wayIn: wayIn, shareText: shareText, teammateMessage: teammateMessage, taskName: taskName
  };
})(typeof self !== 'undefined' ? self : globalThis);
