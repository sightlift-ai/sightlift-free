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
  // so Claude sorts and tags all of them, not the newest few (beta feedback, 2026-12-17).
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
        appsIn(s, first);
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
    return { id: id, source: source || 'code', cowork: '', custom: '', meta: '', ai: '', summary: '', agent: '', scheduled: '', runAt: 0, cwd: '',
      steps: 0, prompts: [], replies: [], n: 0, opening: '', openingWords: 0, skills: [], sent: 0, auto: false, launch: false,
      usage: new Map(), tools: [], effort: {}, compacts: 0, plan: 0, refused: 0, refusedBy: {}, stops: 0, sensitive: {},
      apps: {}, have: new Set(), haveKinds: {} };
  }

  // A message the person passed on rather than wrote: a brief another session wrote, pasted in whole,
  // or a line that only points Claude at such a file ("Read ~/.claude/briefs/x.md and do it").
  // The app marks a brief only when a session sends it; one the person pastes, or a terminal starts a session with,
  // arrives as theirs (beta feedback, 2026-12-15, showed both as requests the person retypes).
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
    // Claude Code marks where it compacted a session, by hand or on its own, in a record with no message; only the mark is read.
    if (head.indexOf('"subtype":"compact_boundary"') > 0 && head.indexOf('"type":"system"') > 0 && head.indexOf('"message":{') < 0) { sess.compacts += 1; return; }
    // Plan mode, where the record says so near its start; Claude's plan-mode exit tool counts it too (toolsOf).
    if (head.indexOf('"permissionMode":"plan"') > 0) sess.plan += 1;
    // Which connectors the session could use, whether or not Claude called one: the app's own record of their names.
    if (/"attachment":\{"type":"(?:mcp_instructions_delta|deferred_tools_delta)"/.test(head)) { if (e - s <= MAX_PARSE) haveLine(sess, parse(b, s, e, dec)); return; }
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
    // The folder the session ran in, by its last name only, so an automation can be checked against the person's own work there.
    if (!sess.cwd) { var cw = /"cwd":"([^"]{1,400})"/.exec(head); if (cw) sess.cwd = cw[1].split(/[\\/]+/).filter(Boolean).pop() || ''; }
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
  var REFUSED = "The user doesn't want to proceed with this tool use";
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
        if (first.indexOf('"tool_use_id"') >= 0 || first.indexOf('"type":"tool_result"') >= 0) {
          // A tool call the person turned down at its permission prompt: counted with the tool's name, never what it would have done.
          if (head.indexOf(REFUSED, c) > 0) {
            sess.refused += 1;
            var tid = /"tool_use_id":"([^"]+)"/.exec(head), tn = tid && sess.ids && sess.ids[tid[1]];
            if (tn) sess.refusedBy[tn] = (sess.refusedBy[tn] || 0) + 1;
          }
          return;
        }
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
    var brought = pastedWords(r);
    sensitiveIn(sess, brought);
    appsIn(sess, brought);
  }

  // What the person typed and pasted, with the app's own blocks taken out: a reminder or a file in view is not theirs,
  // and holds their own email address, but a paste is.
  function pastedWords(r) {
    var c = r.message && r.message.content, text = '';
    if (typeof c === 'string') text = c;
    else if (Array.isArray(c)) c.forEach(function (bl) { if (bl && bl.type === 'text' && typeof bl.text === 'string') text += '\n' + bl.text; });
    return text.slice(0, SCAN_MAX).replace(/<([a-zA-Z_-]+)(?:\s[^>]*)?>([\s\S]*?)<\/\1>/g, function (all, tag, inner) { return /^pasted/i.test(tag) ? ' ' + inner + ' ' : ' '; });
  }

  // Secrets and personal data in a message the person sent: each kind counted once a message, and the words never kept.
  // A key needs a digit and no long run of one character, so a placeholder such as sk-ant-xxxx is not one.
  var SCAN_MAX = 1e6;
  var SECRET = /\b(?:sk-ant-[A-Za-z0-9_-]{20,}|sk-(?:proj-)?[A-Za-z0-9_-]{32,}|[sr]k_live_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}|gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,}|xox[abprs]-[A-Za-z0-9-]{10,}|AIza[0-9A-Za-z_-]{35})\b|\b[a-z][a-z0-9+.-]*:\/\/[^\s:@\/]+:[^\s:@\/]{4,}@|\b(?:password|passwd|pwd)\s*[:=]\s*["']?[^\s"'`$(){}\[\]<>*.,;]{6,}/g;
  var PRIVATE_KEY = /-----BEGIN (?:[A-Z]+ )?PRIVATE KEY-----/;
  var GOV_ID = /(?<![\d-])(?!000|666|9\d\d)\d{3}-(?!00)\d{2}-(?!0000)\d{4}(?![\d-])/;
  var CARD = /(?<![\d-])(?:\d[ -]?){12,18}\d(?![\d-])/g;
  var EMAIL = /\b[A-Za-z0-9._%+-]+@([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,})\b/g;
  var PHONE = /(?<![\d-])(?:\+?1[ .-]?)?\(?[2-9]\d{2}\)?[ .-]\d{3}[ .-]\d{4}(?![\d-])/;
  function realKey(k) { return /\d/.test(k) && /[a-z]/i.test(k.replace(/^[a-z]+[-_]/i, '')) && !/(.)\1{7}/.test(k); }
  function luhn(d) {
    var sum = 0;
    for (var i = d.length - 1, alt = false; i >= 0; i--, alt = !alt) { var x = +d[i]; if (alt) { x *= 2; if (x > 9) x -= 9; } sum += x; }
    return sum % 10 === 0;
  }
  function cardIn(text) {
    var m;
    CARD.lastIndex = 0;
    while ((m = CARD.exec(text))) {
      var d = m[0].replace(/\D/g, '');
      // A card's own prefix and check digit; a test number such as 4242 4242 4242 4242 repeats too few digits to count.
      if (d.length >= 13 && d.length <= 19 && /^(4|5[1-5]|2[2-7]|3[47]|6011|65)/.test(d) && luhn(d) && new Set(d).size >= 4) return true;
    }
    return false;
  }
  function sensitiveIn(sess, text) {
    if (!text) return;
    var add = function (k) { sess.sensitive[k] = (sess.sensitive[k] || 0) + 1; }, m, key = PRIVATE_KEY.test(text);
    SECRET.lastIndex = 0;
    while (!key && (m = SECRET.exec(text))) {
      var k = m[0];
      if (k.indexOf('://') > 0 ? !/:(pass(word)?|password123|\*+|x+)@$/i.test(k) : /^(password|passwd|pwd)/i.test(k) ? /\d/.test(k) : realKey(k)) key = true;
    }
    if (key) add('secret');
    if (GOV_ID.test(text)) add('id');
    if (cardIn(text)) add('card');
    var contact = PHONE.test(text);
    EMAIL.lastIndex = 0;
    while (!contact && (m = EMAIL.exec(text))) if (!/^(example\.(com|org|net)|users\.noreply\.github\.com|anthropic\.com)$/i.test(m[1]) && !/^(git|noreply|no-reply)@/i.test(m[0])) contact = true;
    if (contact) add('contact');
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
    var name = /"type":"tool_use",(?:"id":"([^"]*)",)?"name":"([^"]+)","input":\{/.exec(head.slice(m));
    if (!name) return;
    // Each call's id names its tool, so a call the person turns down is known by its tool.
    if (name[1]) { if (!sess.ids) sess.ids = {}; sess.ids[name[1]] = name[2]; }
    name = [name[0], name[2]];
    name.index = /"type":"tool_use",/.exec(head.slice(m)).index;
    var rest = head.slice(m + name.index + name[0].length);
    var cmd = /^"command":"((?:[^"\\]|\\.){0,400})/.exec(rest), file = /"(?:file_path|notebook_path)":"((?:[^"\\]|\\.){1,300})"/.exec(rest);
    // A page Claude opened in a browser, told only for whether it is the person's own account in a tool on the list.
    var page = BROWSER.test(name[1]) ? /"url":"(https?:[^"\\]{1,300})"/.exec(rest) : null;
    if (page) appsIn(sess, page[1]);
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
    var count = new Map(), inPrompts = new Map(), tok = new Map();
    var min = convs.length >= 20 ? MIN_CONVS : 2;
    convs.forEach(function (c) {
      var set = new Set(), ct = 0;
      // The tokens of the conversations a phrase is in, so the page can weigh phrases by tokens as well as by conversations.
      c.usage.forEach(function (u) { ct += u.input + u.output + u.cacheRead + u.cacheWrite5m + u.cacheWrite1h; });
      c.prompts.forEach(function (p) {
        if (p.long || p.relayed) return;
        var one = new Set();
        gramsOf(p.text, one);
        one.forEach(function (g) { set.add(g); inPrompts.set(g, (inPrompts.get(g) || 0) + 1); });
      });
      set.forEach(function (g) { count.set(g, (count.get(g) || 0) + 1); tok.set(g, (tok.get(g) || 0) + ct); });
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
      if (!absorbed.has(g)) ranked.push({ text: g, conversations: n, prompts: inPrompts.get(g), tokens: tok.get(g) || 0 });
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
  // A title alone hides it: a session titled for a meeting can be mostly code, and one titled "build" can be a plan (beta feedback, 2026-12-16).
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

  // The commits Claude made in Claude Code sessions the person did not start: one another app started through the Agent SDK,
  // one another session briefed, a scheduled task, or a bot. They are no work of the person's typing, so they are not in the count,
  // and the page says how many there were (beta feedback, 2026-12-18).
  function commitsIn(sessions) {
    var n = 0, sess = 0;
    sessions.forEach(function (c) {
      if (c.source !== 'code') return;
      var k = 0;
      c.tools.forEach(function (t) { if (t.command && SHIPPED[0][1].test(t.command)) k += 1; });
      if (k) { n += k; sess += 1; }
    });
    return { commits: n, sessions: sess };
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
    var by = new Map(), seen = new Set(), last30 = now - 30 * 864e5, prior = now - 60 * 864e5, byDay = {}, tokensByDay = {};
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
        if (u.ts > 0) { var td = dayKey(u.ts); tokensByDay[td] = (tokensByDay[td] || 0) + u.input + u.output + u.cacheRead + u.cacheWrite5m + u.cacheWrite1h; }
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
    return { list: list, byDay: byDay, tokensByDay: tokensByDay, usd: Math.round(list.reduce(function (t, x) { return t + x.usd; }, 0) * 100) / 100,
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
      var usd = 0, by = {}, top = '', tokens = 0;
      c.usage.forEach(function (u, id) {
        if (seen.has(id)) return;
        seen.add(id);
        tokens += u.input + u.output + u.cacheRead + u.cacheWrite5m + u.cacheWrite1h;
        by[u.model] = (by[u.model] || 0) + 1;
        if (!top || by[u.model] > by[top]) top = u.model;
        var p = priceOf(u.model);
        if (p) usd += dollars(u, p);
      });
      out.set(c, { usd: Math.round(usd * 100) / 100, model: top, tokens: tokens });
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
    var quick = { conversations: 0, usd: 0, cheaper: 0, models: {} }, long = { conversations: 0, usd: 0, tokens: 0 }, all = 0;
    convs.forEach(function (c) {
      var tier = complexityOf(c.prompts.length, c.steps), hit = false, deep = false;
      c.usage.forEach(function (u, id) {
        if (seen.has(id)) return;
        seen.add(id);
        all += u.input + u.output + u.cacheRead + u.cacheWrite5m + u.cacheWrite1h;
        if (tier === 'Deep') long.tokens += u.cacheRead;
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
    // `share` is the part of all the person's tokens that went to re-reading: on a flat plan it is what fills the usage limit sooner,
    // which a person feels where a dollar figure means little to them (beta feedback, 2026-12-17 and 18).
    if (long.usd >= floor) pick.push({ kind: 'long', usd: round(long.usd), conversations: long.conversations, share: all ? Math.round(100 * long.tokens / all) / 100 : 0 });
    pick.sort(function (a, b) { return b.usd - a.usd; });
    return pick[0] || null;
  }
  // ---- The grade's signals ----
  // What the "Get more from Claude" tab is drawn from: counts only, each with the numbers of its conversations.
  // Five parts, each judged by a source Anthropic publishes, named on its card (GRADE_SOURCES).
  // Each model's place by size, by family: Haiku, Sonnet, Opus, then Fable and Mythos at the top.
  function familyOf(model) {
    var m = /^claude-(.+?)(-\d{8})?$/.exec(model || ''), id = m ? m[1] : '';
    if (/haiku/.test(id)) return 1;
    if (/sonnet/.test(id)) return 2;
    if (/opus/.test(id)) return 3;
    if (/fable|mythos/.test(id)) return 4;
    return 0;
  }
  // The sizes of model Anthropic's guide to choosing one puts each size of work on (platform.claude.com, read 2026-12-17):
  // Haiku and Sonnet for quick asks, up to Opus for a few rounds, Sonnet up for complex work, and Opus or Fable for long agentic sessions.
  var FIT = { Simple: [1, 2], Medium: [1, 3], Complex: [2, 4], Deep: [3, 4] };
  // Each model's status on Anthropic's model deprecations page (platform.claude.com, read 2026-12-17), and its replacement.
  // A deprecated model still runs and is no longer recommended; a retired one no longer runs. A model not listed is current.
  var MODEL_STATUS = {
    'opus-4-5': ['deprecated', 'opus-5-5'], 'mythos-preview': ['deprecated', ''],
    'opus-4-1': ['retired', 'opus-4-8'], 'opus-4': ['retired', 'opus-4-8'], 'opus-4-0': ['retired', 'opus-4-8'],
    'sonnet-4-5': ['retired', 'sonnet-5-5'], 'sonnet-4': ['retired', 'sonnet-5-5'], 'sonnet-4-0': ['retired', 'sonnet-5-5'],
    '3-7-sonnet': ['retired', 'sonnet-5-5'], '3-5-haiku': ['retired', 'haiku-4-5'], '3-haiku': ['retired', 'haiku-4-5']
  };
  function statusOf(model) {
    var m = /^claude-(.+?)(-\d{8})?$/.exec(model || ''), x = m && MODEL_STATUS[m[1]];
    return x ? { status: x[0], to: x[1] ? 'claude-' + x[1] : '' } : { status: 'current', to: '' };
  }
  // Habits Claude Code's best practices list under "What you can stop doing" (code.claude.com, read 2026-12-17):
  // IMPORTANT or ALL CAPS on a rule, "think hard" or "be thorough" in place of the thinking level, and "don't be lazy" or "loop until done".
  // "ultrathink" still works, and "continue" is what the page says to type, so neither counts.
  var SHOUT = /\b(IMPORTANT|CRITICAL|NEVER|ALWAYS|MUST)\b|\b[A-Z]{3,}\s+[A-Z]{3,}\s+[A-Z]{3,}\b/;
  var THINK = /\b(think (really )?hard(er)?|be thorough)\b/i;
  var NUDGE = /\b(don'?t be lazy|do not be lazy|loop until( it'?s)? done|keep going until)\b/i;
  // A role at the start of an ask, as in "Act as a senior marketer" or "You are an expert editor".
  // No fault: Anthropic still lists a role as a technique. The read coaches it as a tip, never in the score (Michael, 2026-12-18).
  var ROLE = /^\s*(?:please\s+)?(?:act as|you are|you're|pretend (?:to be|you(?:'re| are))|imagine (?:you(?:'re| are)))\s+(?:an?\s+|the\s+|my\s+|our\s+)?(?:[\w-]+\s+){0,3}?(?:expert|specialist|consultant|analyst|engineer|developer|programmer|writer|copywriter|editor|marketer|manager|coach|teacher|tutor|lawyer|attorney|designer|strategist|researcher|scientist|recruiter|advis[eo]r|architect|assistant|professor|reviewer|auditor|accountant|planner|officer|director|executive|ceo|cto|cfo)s?\b/i;
  // A command that checks work: a test runner, a type check, or a linter.
  var CHECK_CMD = /\b(test|tests|pytest|jest|vitest|mocha|rspec|phpunit|playwright|tsc|eslint|ruff|mypy|lint|cargo check|go vet)\b/;
  var DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  // A chat past this many of the person's messages, 40 turns, is a long one.
  var LONG_CHAT = 20;
  // The Claude apps' own tool servers, which are not connectors the person added.
  var APP_SERVER = /^(ccd[_-]|claude[_-](?!ai_)|Claude[_-]|computer-use|visualize|scheduled-tasks|mcp-registry|plugin[_:]|(workspace|session_info|dispatch|cowork|skills|plugins|terminal|easel)$)/;
  // A first message under this many words is a short opening.
  var SHORT_OPENING = 8;

  // A connector's kind, from the name of the tool Claude called on it, so the read never needs the connector's own name.
  var CONNECTOR_KINDS = [
    ['email', /__(search_threads|get_thread|create_draft|update_draft|list_drafts|get_draft|draft_email|send_email|send_mail|reply|reply_all|forward|send_message|get_message|outlook_email_search)$/],
    ['calendar', /__(outlook_calendar_search|list_events|create_event|get_event|update_event|delete_event|search_events|suggest_time|respond_to_event|list_calendars)$/],
    ['meetings', /__(get_meetings?|list_meetings|search_meetings|get_meeting_transcript|search_transcripts|follow_meeting_transcript)$/],
    ['chat', /__slack_|__(post_message|send_chat_message|list_channels)$/],
    ['CRM', /__(search_crm_objects|get_crm_objects|manage_crm_objects|query_crm_data)$|salesforce|hubspot/i],
    ['store', /__(get-shop-info|list-orders|get-order|create-product|update-product|set-inventory|create-discount)$|shopify/i],
    ['docs', /__(read_file_content|search_files|create_file|download_file_content|list_recent_files|get_file_metadata|notion[a-z_-]*)$|notion|google_docs|gdocs/i]];
  var BROWSER = /^mcp__(claude-in-chrome|Claude_Browser)__/;
  // A connector's name: its own when the tool names carry one, or the product its tools match when the app names it by an id.
  var CONNECTOR_SIGNS = [['Gmail', /^(label_thread|search_threads|get_thread|list_drafts)$/], ['Google Calendar', /^(list_events|suggest_time|list_calendars)$/],
    ['Google Drive', /^(read_file_content|search_files|list_recent_files|download_file_content)$/],
    ['Granola', /^(query_granola_meetings|get_meetings|search_transcripts|list_meeting_folders)$/], ['Claude Meetings', /^(follow_meeting_transcript|get_meeting_action_items)$/],
    ['Slack', /^slack_/], ['HubSpot', /^(search_crm_objects|manage_crm_objects|query_crm_data)$/],
    ['Shopify', /^(get-shop-info|set-inventory|create-discount)$/], ['SightLift', /^(work_profile|explain_score|my_summary)$/],
    ['Notion', /notion/i], ['Salesforce', /soql|salesforce/i], ['Linear', /^(list_issues|create_issue|get_issue)$/],
    ['Certified queries', /certified_quer/], ['Claude Docs', /^batch$/]];
  // Whether a connector's tool changes something, from the first word in its name that says so: create-product, notion-create-pages
  // and createJiraIssue all do, and get_post does not. Tool names come with underscores, hyphens or capitals, by who made the connector.
  // The build refuses the usual word for a web request anywhere on the page, so it is not among the words that read.
  var READS = words('get list search read query find describe view show check suggest discover count lookup explain preview validate download');
  var CHANGES = words('send create update delete trash reply forward post share manage label unlabel mark move copy upload schedule respond add remove set import ' +
    'write edit draft publish archive cancel refund fulfill approve invite assign rename mutation');
  function changesSomething(tool) {
    var w = String(tool).replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase().split(/[_-]+/);
    for (var i = 0; i < w.length; i++) { if (READS.has(w[i])) return false; if (CHANGES.has(w[i])) return true; }
    return false;
  }
  function connectorName(server, tools) {
    if (/^claude_ai_/.test(server)) return server.slice(10).replace(/_/g, ' ');
    if (!/^[0-9a-f]{8}-?[0-9a-f]{4}/i.test(server)) return server.replace(/[_-]+/g, ' ').replace(/\b\w/g, function (x) { return x.toUpperCase(); });
    for (var i = 0; i < CONNECTOR_SIGNS.length; i++) if (tools.some(function (t) { return CONNECTOR_SIGNS[i][1].test(t); })) return CONNECTOR_SIGNS[i][0];
    return 'Connector with ' + tools[0].replace(/_/g, ' ');
  }

  // ---- Connectors the person could add ----
  // A tool the person works in themselves and brings to Claude by hand, which a connector would let Claude open itself (Michael, 2026-12-22).
  // It is told from their own account: a link to a signed-in page of it, such as admin.shopify.com, typed, pasted or opened by Claude in a browser,
  // or an export of its records pasted in. A mention is no sign: people often name a tool they do not use.
  // Only the tool's name and which conversations are kept, never the link or the export.
  // OWN_SIGNS holds the products whose pages need a sign of their own: [place in the directory, name, sites, the host and path of a signed-in page, columns of an export].
  // A page anyone can be sent, such as a Zoom link to join, a shared Dropbox file or a Google booking page, is no sign. Shopify's columns are from its help page (read 2026-12-22), and Mailchimp's from its older exports.
  // Every other connector comes from connectors.js, with its maker's website, and the general rule in ownPage.
  var OWN_SIGNS = [
    ['gmail', 'Gmail', 'google.com', /^mail\.google\.com\/mail/],
    ['google-calendar', 'Google Calendar', 'google.com', /^calendar\.google\.com\/calendar\/(u\/\d+\/r|r)\b/],
    ['google-drive', 'Google Drive', 'google.com', /^(docs\.google\.com\/(document|spreadsheets|presentation)\/(u\/\d+\/)?d\/(?!e\/)|drive\.google\.com\/(drive|file|open))/],
    ['microsoft-365', 'Microsoft 365', 'office.com office365.com live.com sharepoint.com microsoft.com cloud.microsoft',
      /^(outlook\.(office|office365|live)\.com\/(mail|calendar)|outlook\.cloud\.microsoft\/|[\w-]+\.sharepoint\.com\/|onedrive\.live\.com\/|teams\.microsoft\.com\/(?!l\/meetup-join|meet\/))/],
    ['dropbox-connector', 'Dropbox', 'dropbox.com', /^(www\.)?dropbox\.com\/(home|work)\b/],
    ['box-connector', 'Box', 'box.com', /^([\w-]+\.)?app\.box\.com\//],
    ['slack-connector', 'Slack', 'slack.com', /^(app\.slack\.com\/client|[\w-]+(\.enterprise)?\.slack\.com\/(archives|canvas|docs|lists)\b)/],
    ['zoom-for-claude', 'Zoom', 'zoom.us zoom.com', /^([\w-]+\.)?zoom\.(us|com)\/(meeting|recording|profile|account|myhome)\b/],
    ['granola', 'Granola', 'granola.ai', /^(notes|app)\.granola\.ai\//],
    ['fireflies', 'Fireflies', 'fireflies.ai', /^app\.fireflies\.ai\//],
    ['gong', 'Gong', 'gong.io', /^([\w-]+\.)?app\.gong\.io\//],
    ['hubspot', 'HubSpot', 'hubspot.com', /^app(-[\w]+)?\.hubspot\.com\//],
    ['salesforce-connector', 'Salesforce', 'force.com salesforce.com', /^[\w.-]+\.(lightning\.force|my\.salesforce)\.com/],
    ['zendesk-mcp-bridge', 'Zendesk', 'zendesk.com', /^[\w-]+\.zendesk\.com\/(agent|admin)\b/],
    ['intercom-connector', 'Intercom', 'intercom.com', /^app(\.\w+)?\.intercom\.com\//],
    ['notion-connector', 'Notion', 'notion.so notion.com', /^((www\.)?notion\.so\/\S*[0-9a-f]{32}|app\.notion\.com\/)/],
    ['asana-connector', 'Asana', 'asana.com', /^app\.asana\.com\//],
    ['monday', 'monday.com', 'monday.com', /^[\w-]+\.monday\.com\/(boards|workspaces|docs|dashboards)\b/],
    ['clickup', 'ClickUp', 'clickup.com', /^app\.clickup\.com\//],
    ['linear-connector', 'Linear', 'linear.app', /^linear\.app\/[\w-]+\/(issue|project|team|view|inbox|my-issues)\b/],
    ['atlassian-connector', 'Atlassian', 'atlassian.net', /^[\w-]+\.atlassian\.net\//],
    ['airtable-connector', 'Airtable', 'airtable.com', /^airtable\.com\/app[A-Za-z0-9]{10}/],
    ['shopify', 'Shopify', 'shopify.com myshopify.com', /^(admin\.shopify\.com|[\w-]+\.myshopify\.com)(\/|$)/, ['Financial Status', 'Fulfillment Status', 'Paid at']],
    ['stripe-connector', 'Stripe', 'stripe.com', /^dashboard\.stripe\.com(\/|$)/],
    ['intuit-quickbooks-labs', 'QuickBooks', 'intuit.com', /^([\w-]+\.)?qbo\.intuit\.com(\/|$)/],
    ['xero', 'Xero', 'xero.com', /^go\.xero\.com(\/|$)/],
    ['docusign', 'Docusign', 'docusign.com docusign.net', /^(apps?(-[a-z]+)?|account)\.docusign\.(com|net)(\/|$)/],
    ['klaviyo', 'Klaviyo', 'klaviyo.com', /^www\.klaviyo\.com\/(dashboard|campaigns?|flows?|lists?|metrics?|analytics|settings)\b/],
    ['intuit-mailchimp', 'Mailchimp', 'mailchimp.com', /^us\d+\.admin\.mailchimp\.com(\/|$)/, ['MEMBER_RATING', 'LEID', 'EUID']],
    ['canva-connector', 'Canva', 'canva.com', /^www\.canva\.com\/(design|folder|brand)\//],
    ['figma-connector', 'Figma', 'figma.com', /^www\.figma\.com\/(design|file|board|slides|proto|make|files)\//],
    ['wordpress-com', 'WordPress', 'wordpress.com', /^(wordpress\.com\/(home|posts?|pages?|media|settings|stats|sites|site-editor)\b|[\w-]+\.wordpress\.com\/wp-admin)/],
    ['webflow', 'Webflow', 'webflow.com', /^(webflow\.com\/(design|dashboard)\b|[\w-]+\.design\.webflow\.com)/]
  ].map(function (x) { return { slug: x[0], name: x[1], sites: x[2].split(' '), page: x[3], columns: x[4] || null }; });
  // A host's site, the part its owner registered: admin.shopify.com is shopify.com, and shop.example.co.uk is example.co.uk.
  function siteOf(host) {
    var p = String(host || '').split('.');
    return p.slice(/\.(co|com|org|net|gov|ac)\.[a-z]{2}$/.test(host) ? -3 : -2).join('.');
  }
  // A signed-in page on any other maker's site: its address starts with a word that says so, or its path does on the site itself.
  var OWN_HOST = /^(app|apps|admin|dashboard|dash|my|console|portal|workspace|account|accounts|manage|studio)\d*([.-]|$)/;
  var OWN_PATH = /^\/(app|admin|dashboard|settings|workspaces?|account|console)(\/|\?|$)/;
  function ownPage(host, path, site) {
    var sub = host === site ? '' : host.slice(0, -site.length - 1);
    return OWN_HOST.test(sub) || ((!sub || sub === 'www') && OWN_PATH.test(path));
  }
  // connectors.js as the count uses it, read once: each product with a sign of its own, and every other maker's site.
  var listHeld = null;
  function connectorList() {
    var L = root.SLConnectors;
    if (!L || !Array.isArray(L.rows)) return null;
    if (listHeld && listHeld.from === L) return listHeld;
    var at = { from: L, bySite: new Map(), exports: [], byId: new Map() };
    L.rows.forEach(function (row) {
      var f = row.split('|'), x = { name: f[0], id: f[2], page: null, columns: null }, sites = [f[1]];
      if (f[1].charAt(0) === '=') {
        var s = OWN_SIGNS.filter(function (y) { return y.slug === f[1].slice(1); })[0];
        if (!s) return;
        x.page = s.page; x.columns = s.columns; sites = s.sites;
        if (s.columns) at.exports.push(x);
      }
      at.byId.set(x.id, x);
      sites.forEach(function (d) { at.bySite.set(d, (at.bySite.get(d) || []).concat(x)); });
    });
    return (listHeld = at);
  }
  var LINK = /\bhttps?:\/\/([a-z0-9.-]+\.[a-z]{2,})(?::\d+)?(\/[^\s"'<>)\]\\]*)?/gi;
  function appsIn(sess, text) {
    var L = connectorList(), m;
    if (!L || !text) return;
    LINK.lastIndex = 0;
    while ((m = LINK.exec(text))) {
      var host = m[1].toLowerCase(), path = m[2] || '', site = siteOf(host);
      (L.bySite.get(site) || []).forEach(function (x) {
        if (x.page ? x.page.test(host + path) : ownPage(host, path, site)) sess.apps[x.id] = true;
      });
    }
    // An export pasted in: one line that holds every one of its columns.
    L.exports.forEach(function (x) {
      if (sess.apps[x.id] || text.indexOf(x.columns[0]) < 0) return;
      if (text.split('\n').some(function (l) { return x.columns.every(function (k) { return l.indexOf(k) >= 0; }); })) sess.apps[x.id] = true;
    });
  }
  // What a session could use: each connector's name, and its kind from the names of its tools. Nothing else in the record is kept.
  function haveLine(sess, r) {
    var a = r && r.attachment, texts = function (x) { return Array.isArray(x) ? x.filter(function (y) { return typeof y === 'string'; }) : []; };
    if (!a) return;
    texts(a.addedServerInstructions).concat(texts(a.addedBlocks)).forEach(function (t) {
      var m = /This connector is named "([^"]{1,60})"/.exec(t);
      if (m) sess.have.add(m[1]);
    });
    var servers = new Map();
    texts(a.addedNames).concat(texts(a.surfacedNames)).forEach(function (n) {
      var m = /^mcp__([^_]+(?:_[^_]+)*)__(.+)$/.exec(n);
      if (!m) { if (a.type === 'mcp_instructions_delta') servers.set(n, servers.get(n) || []); return; }
      if (/^plugin[_:]/.test(m[1]) || !APP_SERVER.test(m[1])) servers.set(m[1], (servers.get(m[1]) || []).concat(m[2]));
      if (!APP_SERVER.test(m[1])) CONNECTOR_KINDS.forEach(function (k) { if (k[1].test(n)) sess.haveKinds[k[0]] = true; });
    });
    // One waiting for the person to sign in is one they have.
    [a.pendingMcpServers, a.needsAuthMcpServers, a.failedMcpServers].forEach(function (l) { texts(l).forEach(function (n) { servers.set(n, servers.get(n) || []); }); });
    servers.forEach(function (tools, server) { var n = knownName(server, tools); if (n) sess.have.add(n); });
  }
  // A server's name, or nothing when the app names it by an id and its tools match no product.
  function knownName(server, tools) {
    if (/^[0-9a-f]{8}-?[0-9a-f]{4}/i.test(server) && !tools.length) return '';
    var n = connectorName(server.replace(/^claude\.ai\s+/i, '').replace(/:/g, ' '), tools);
    return /^Connector with /.test(n) ? '' : n.slice(0, 60);
  }
  // Two names for one tool: every word of one is in the other, once the words that only say it is a connector are out.
  var NAME_NOISE = words('mcp server connector plugin claude ai for the com app official beta');
  function nameWords(n) { return String(n || '').toLowerCase().split(/[^a-z0-9]+/).filter(function (w) { return w && !NAME_NOISE.has(w); }); }
  function sameTool(a, b) {
    var p = nameWords(a), q = nameWords(b);
    if (!p.length || !q.length) return false;
    var within = function (x, y) { return x.every(function (w) { return y.indexOf(w) >= 0; }); };
    return within(p, q) || within(q, p);
  }
  // A tool counts once it is in this many conversations, on this many days, with one in the last this many days.
  var CONNECT_MIN = 3, CONNECT_DAYS = 2, CONNECT_RECENT = 60;
  function connectOf(convs, sessions, numberOf, now) {
    var L = connectorList(), have = new Set(), servers = new Map(), by = new Map();
    sessions.forEach(function (s) {
      s.have.forEach(function (n) { have.add(n); });
      s.tools.forEach(function (t) {
        var m = /^mcp__([^_]+(?:_[^_]+)*)__(.+)$/.exec(t.name);
        if (!m || APP_SERVER.test(m[1])) return;
        if (!servers.has(m[1])) servers.set(m[1], new Set());
        servers.get(m[1]).add(m[2]);
      });
    });
    servers.forEach(function (tools, server) { var n = knownName(server, Array.from(tools)); if (n) have.add(n); });
    have = Array.from(have).sort();
    if (!L) return { apps: [], have: have };
    convs.forEach(function (c) {
      var at = c.prompts[c.prompts.length - 1].ts;
      Object.keys(c.apps).forEach(function (id) {
        var x = by.get(id);
        if (!x) by.set(id, x = { convs: [], days: new Set(), last: 0 });
        x.convs.push(c); x.days.add(dayKey(at)); x.last = Math.max(x.last, at);
      });
    });
    var apps = [];
    by.forEach(function (x, id) {
      var p = L.byId.get(id);
      if (!p || x.convs.length < CONNECT_MIN || x.days.size < CONNECT_DAYS || now - x.last > CONNECT_RECENT * 864e5) return;
      if (have.some(function (n) { return sameTool(n, p.name); })) return;
      apps.push({ name: p.name, id: id, conversations: x.convs.length,
        titles: x.convs.map(function (c) { return numberOf.get(c); }).filter(Boolean).sort(function (a, b) { return a - b; }).slice(0, 40) });
    });
    return { apps: apps.sort(function (a, b) { return b.conversations - a.conversations || (a.name < b.name ? -1 : 1); }).slice(0, 5), have: have };
  }

  var WEB_FILE = /\.(html?|css|scss|tsx|jsx|vue|svelte|astro)$/i;
  // Thinking level against the size of the work (Claude Code best practices and the effort setting, read 2026-12-17):
  // Max or Extra high on a quick ask spends thinking it does not need; Low on a long build gives too little.
  var OVERTHINK = ['xhigh', 'max'], UNDERTHINK = ['low'];
  function median(xs) { if (!xs.length) return 0; var a = xs.slice().sort(function (p, q) { return p - q; }); return a[Math.floor(a.length / 2)]; }
  // Commands that lose work that cannot be got back, or run code no one read, by kind; a lease-guarded force push is not one.
  // rm -rf counts only on a home, root, current or parent folder, everything in one, or a .git folder:
  // clearing a build or render folder is routine (beta feedback, 2026-12-18).
  var RISKY = [
    ['rm -rf', /\brm\s+-(?:[a-z]*r[a-z]*f|[a-z]*f[a-z]*r)[a-z]*\s+(?:--\s+)?(?:\/|~\/?|\$HOME\/?|\.\.?\/?|\*|\S*\.git\/?)(?=$|[\s;&|])/i],
    ['Force push', /\bgit\s+push\b[^\n;&|]*\s(?:--force(?![-\w])|-f\b)/],
    ['Hard reset', /\bgit\s+reset\s+--hard\b/],
    ['git clean', /\bgit\s+clean\s+-[a-z]*f/],
    ['Drop table', /\b(?:drop\s+(?:table|database|schema)|truncate\s+table)\b/i],
    ['Script piped to a shell', /\b(?:curl|wget)\b[^\n|]*\|\s*(?:sudo\s+)?(?:ba|z)?sh\b/]
  ];
  // A file that holds secrets: an environment file (not its example), a private key, or saved credentials.
  var SECRET_FILE = /(^|[\/\s'"=])(\.env(\.(?!example\b|sample\b|template\b|dist\b)[\w-]+)?|id_rsa|id_ed25519|id_ecdsa|\.netrc|\.pgpass|credentials(\.json)?|[\w.-]+\.(pem|p12|pfx))(?=$|[\s'";|)&])/;
  function gradeSignalsOf(convs, models, scheduled, skillsUsed, savedSkills, repeats, numberOf, spotted, haveKinds) {
    var num = function (c) { return numberOf.get(c); };
    var nums = function (cs) { return cs.map(num).filter(Boolean).sort(function (a, b) { return a - b; }).slice(0, 40); };
    var round = function (x) { return Math.round(x * 100) / 100; };
    var cost = costsOf(convs), seen = new Set();
    var fit = { measured: 0, tiers: {}, big: [], small: [], bigUsd: 0, cheaper: 0, bigModels: {}, each: [] };
    COMPLEXITY.forEach(function (t) { fit.tiers[t] = { right: 0, big: 0, small: 0 }; });
    var sonnet = PRICES.filter(function (p) { return p[0] === CHEAPER; })[0];
    var longRead = { convs: [], usd: 0, tokens: 0 }, longCompacted = [], allTokens = 0;
    convs.forEach(function (c) {
      if (c.listed) return;
      var top = (cost.get(c) || {}).model, fam = familyOf(top), tier = complexityOf(c.prompts.length, c.steps);
      var reread = 0, rereadTokens = 0;
      c.usage.forEach(function (u, id) {
        if (seen.has(id)) return;
        seen.add(id);
        // Every token a reply used, the cache Claude re-read included, so a share of tokens says what a share of the work was.
        allTokens += u.input + u.output + u.cacheRead + u.cacheWrite5m + u.cacheWrite1h;
        rereadTokens += u.cacheRead;
        var p = priceOf(u.model);
        if (!p) return;
        if (fam && familyOf(u.model) > FIT[tier][1]) { fit.bigUsd += dollars(u, p); fit.cheaper += dollars(u, sonnet); }
        reread += u.cacheRead * p[1] * (p[3] || 0.1) / 1e6;
      });
      if (fam) {
        fit.measured += 1;
        // Each conversation's number, model family, and size by its counts, so the grade can size it by Claude's tag instead when Claude gave one.
        if (num(c)) fit.each.push([num(c), fam, COMPLEXITY.indexOf(tier)]);
        var w = FIT[tier], x = fit.tiers[tier];
        if (fam > w[1]) { x.big += 1; fit.big.push(c); fit.bigModels[top] = (fit.bigModels[top] || 0) + 1; }
        else if (fam < w[0]) { x.small += 1; fit.small.push(c); }
        else x.right += 1;
      }
      if (tier === 'Deep' && c.usage.size) {
        if (c.compacts) longCompacted.push(c);
        else { longRead.convs.push(c); longRead.usd += reread; longRead.tokens += rereadTokens; }
      }
    });
    var bigTop = '';
    Object.keys(fit.bigModels).forEach(function (m) { if (!bigTop || fit.bigModels[m] > fit.bigModels[bigTop]) bigTop = m; });
    // The models of the last 30 days, each with its status.
    var recent = models.list.filter(function (x) { return x.last30 > 0 && priceOf(x.model); }).map(function (x) {
      var st = statusOf(x.model);
      return { model: x.model, replies: x.last30, status: st.status, to: st.to };
    });
    // The person's own words: never kept, only which conversations hold a habit.
    var habit = { checked: 0, shout: [], think: [], nudge: [], role: [] };
    var typed = convs.filter(function (c) { return !c.listed || c.counted; }), coding = [], untested = [], complex = [], short = [], multi = 0;
    var longChats = [], chats = 0, lengths = [0, 0, 0, 0];
    var think = { measured: 0, over: [], under: [] }, plan = { used: 0, big: 0, unplanned: [] }, web = { convs: 0, checked: 0, unchecked: [] };
    var perm = { sessions: [], calls: 0, by: {} }, start = { code: [], cowork: [] };
    typed.forEach(function (c) {
      var own = c.prompts.filter(function (p) { return p.text && !p.long && !p.relayed; });
      if (own.length) habit.checked += 1;
      if (own.some(function (p) { return SHOUT.test(p.text); })) habit.shout.push(c);
      if (own.some(function (p) { return THINK.test(p.text); })) habit.think.push(c);
      if (own.some(function (p) { return NUDGE.test(p.text); })) habit.nudge.push(c);
      if (own.some(function (p) { return ROLE.test(p.text); })) habit.role.push(c);
      if (c.prompts.length >= 2) multi += 1;
      if (c.listed) {
        chats += 1;
        var n = c.prompts.length;
        lengths[n <= 5 ? 0 : n <= 10 ? 1 : n <= LONG_CHAT ? 2 : 3] += 1;
        if (n > LONG_CHAT) longChats.push(c);
        return;
      }
      if (wroteOf(c).code > 0) {
        coding.push(c);
        if (!c.tools.some(function (t) { return t.command && CHECK_CMD.test(t.command); })) untested.push(c);
      }
      var tier = complexityOf(c.prompts.length, c.steps);
      if (tier === 'Complex' || tier === 'Deep') {
        complex.push(c);
        if (c.openingWords && c.openingWords < SHORT_OPENING) short.push(c);
      }
      var ef = effortOf(c);
      if (ef) {
        think.measured += 1;
        if ((tier === 'Simple' || tier === 'Medium') && OVERTHINK.indexOf(ef) >= 0) think.over.push(c);
        else if (tier === 'Deep' && UNDERTHINK.indexOf(ef) >= 0) think.under.push(c);
      }
      var planned = c.plan > 0 || c.tools.some(function (t) { return t.name === 'ExitPlanMode'; });
      if (planned) plan.used += 1;
      if ((tier === 'Complex' || tier === 'Deep') && wroteOf(c).code > 0) { plan.big += 1; if (!planned) plan.unplanned.push(c); }
      if (c.tools.some(function (t) { return t.file && WEB_FILE.test(t.file) && /^(Edit|Write|MultiEdit|NotebookEdit)$/.test(t.name); })) {
        web.convs += 1;
        if (c.tools.some(function (t) { return BROWSER.test(t.name); })) web.checked += 1; else web.unchecked.push(c);
      }
      if (c.refused) { perm.sessions.push(c); perm.calls += c.refused; Object.keys(c.refusedBy).forEach(function (k) { perm.by[k] = (perm.by[k] || 0) + c.refusedBy[k]; }); }
      if (c.usage.size) { var fu = c.usage.values().next().value; start[c.source === 'cowork' ? 'cowork' : 'code'].push(fu.input + fu.cacheRead + fu.cacheWrite5m + fu.cacheWrite1h); }
    });
    // Work the person asks for again on one weekday, three times or more and most of the times they ask: a scheduled task's work.
    var weekly = [];
    repeats.forEach(function (x) {
      var by = [0, 0, 0, 0, 0, 0, 0], days = new Set();
      x.convs.forEach(function (c) { var d = dayKey(c.prompts[0].ts); if (days.has(d) || c.prompts[0].untimed) return; days.add(d); by[parseDay(d).getDay()] += 1; });
      var top = 0;
      by.forEach(function (n, i) { if (n > by[top]) top = i; });
      if (by[top] >= 3 && by[top] * 10 >= days.size * 6) weekly.push({ shown: x.shown, weekday: DAYS[top], times: by[top], titles: nums(x.convs) });
    });
    var servers = new Set(), mail = false, kinds = {}, browser = 0, per = new Map();
    convs.forEach(function (c) {
      var usedBrowser = false, inConv = new Set();
      c.tools.forEach(function (t) {
        var m = /^mcp__([^_]+(?:_[^_]+)*)__(.+)$/.exec(t.name);
        if (m && !APP_SERVER.test(m[1])) {
          servers.add(m[1]);
          // What each connector did, by tool name only: how many conversations, and how many calls read or changed something.
          var x = per.get(m[1]);
          if (!x) per.set(m[1], x = { convs: 0, reads: 0, writes: 0, tools: new Map() });
          if (!inConv.has(m[1])) { inConv.add(m[1]); x.convs += 1; }
          if (changesSomething(m[2])) x.writes += 1; else x.reads += 1;
          x.tools.set(m[2], (x.tools.get(m[2]) || 0) + 1);
          CONNECTOR_KINDS.forEach(function (k) { if (k[1].test(t.name)) kinds[k[0]] = true; });
        }
        if (MAIL.test(t.name)) mail = true;
        if (BROWSER.test(t.name)) usedBrowser = true;
      });
      if (usedBrowser) browser += 1;
    });
    if (mail) kinds.email = true;
    // Saved skills the history never ran: the person's own, by name, as the read found them in their skills folder.
    var ran = new Set();
    skillsUsed.forEach(function (x) { ran.add(x.name); ran.add(String(x.name).replace(/^[^:]+:/, '')); });
    var own = savedSkills.filter(function (x) { return !x.plugin; }), idle = own.filter(function (x) { return !ran.has(x.name); }).map(function (x) { return x.name; });
    var app = start.code.length >= start.cowork.length ? 'code' : 'cowork', st = start[app].slice().sort(function (p, q) { return p - q; });
    // Governance: secrets and personal data the person typed, counted by kind, and the risky things Claude Code did.
    var sens = { typed: 0, secret: [], id: [], card: [], contact: [] }, risk = { code: 0, destructive: [], calls: {}, files: [] };
    convs.forEach(function (c) {
      if (c.listed) return;
      if (c.prompts.length) sens.typed += 1;
      ['secret', 'id', 'card', 'contact'].forEach(function (k) { if (c.sensitive && c.sensitive[k]) sens[k].push(c); });
      if (c.source !== 'code' || !c.usage.size) return;
      risk.code += 1;
      var hit = false, file = false;
      c.tools.forEach(function (t) {
        if (t.command) RISKY.forEach(function (r) { if (r[1].test(t.command)) { hit = true; risk.calls[r[0]] = (risk.calls[r[0]] || 0) + 1; } });
        if ((t.file && /^(Read|Edit|Write|MultiEdit)$/.test(t.name) && SECRET_FILE.test(t.file)) ||
            (t.command && /^\s*(cat|less|more|head|tail|bat|source)\s/.test(t.command) && SECRET_FILE.test(t.command.split('\n')[0]))) file = true;
      });
      if (hit) risk.destructive.push(c);
      if (file) risk.files.push(c);
    });
    return {
      model: { measured: fit.measured, tiers: fit.tiers, big: fit.big.length, small: fit.small.length, bigTitles: nums(fit.big), smallTitles: nums(fit.small),
        bigModel: bigTop, bigUsd: round(fit.bigUsd), cheaperUsd: round(fit.cheaper), each: fit.each },
      efficiency: { usd: models.usd, longUncompacted: longRead.convs.length, longCompacted: longCompacted.length, rereadUsd: round(longRead.usd), tokens: allTokens, rereadTokens: longRead.tokens,
        titles: nums(longRead.convs), chats: chats, chatLengths: lengths, longChats: longChats.length, longChatTitles: nums(longChats) },
      current: { recent: recent, checked: habit.checked, shout: habit.shout.length, think: habit.think.length, nudge: habit.nudge.length,
        shoutTitles: nums(habit.shout), thinkTitles: nums(habit.think), nudgeTitles: nums(habit.nudge), role: habit.role.length, roleTitles: nums(habit.role) },
      habits: { conversations: typed.length, multi: multi, coding: coding.length, untested: untested.length, untestedTitles: nums(untested),
        complex: complex.length, short: short.length, shortTitles: nums(short) },
      // Connectors are counted, never named, as toolsOf leaves them out: a name says which ones the person has.
      features: { skillsUsed: skillsUsed.length, savedSkills: savedSkills.filter(function (s) { return !s.plugin; }).length,
        // A bot the person set up to run on a clock is reuse as much as a scheduled task in the app.
        scheduled: scheduled.length + (spotted || 0), connectors: servers.size, mail: mail, weekly: weekly.slice(0, 3),
        kinds: CONNECTOR_KINDS.map(function (k) { return k[0]; }).filter(function (k) { return kinds[k]; }),
        // The kinds connected, called or not, so no one is told to connect what they have.
        connected: CONNECTOR_KINDS.map(function (k) { return k[0]; }).filter(function (k) { return kinds[k] || (haveKinds && haveKinds[k]); }),
        planUsed: plan.used, bigCoding: plan.big, unplanned: plan.unplanned.length, unplannedTitles: nums(plan.unplanned),
        browser: browser, webConvs: web.convs, webChecked: web.checked, uncheckedTitles: nums(web.unchecked) },
      thinking: { measured: think.measured, over: think.over.length, under: think.under.length, overTitles: nums(think.over), underTitles: nums(think.under) },
      // What a session holds before the person types: the first reply's input, the cache included, in the app the read holds most of.
      start: { app: app, sessions: st.length, median: median(st), light: st.length ? st[Math.floor(st.length / 10)] : 0 },
      permissions: { sessions: perm.sessions.length, calls: perm.calls, titles: nums(perm.sessions),
        top: Object.keys(perm.by).sort(function (p, q) { return perm.by[q] - perm.by[p]; }).slice(0, 3).map(function (k) { return { tool: k.replace(/^mcp__[^_]+(?:_[^_]+)*__/, ''), calls: perm.by[k] }; }) },
      sensitive: { typed: sens.typed, secret: sens.secret.length, id: sens.id.length, card: sens.card.length, contact: sens.contact.length,
        secretTitles: nums(sens.secret), idTitles: nums(sens.id), cardTitles: nums(sens.card),
        titles: nums(Array.from(new Set(sens.secret.concat(sens.id, sens.card)))) },
      risky: { code: risk.code, any: new Set(risk.destructive.concat(risk.files)).size, destructive: risk.destructive.length, destructiveTitles: nums(risk.destructive),
        files: risk.files.length, fileTitles: nums(risk.files),
        top: Object.keys(risk.calls).sort(function (p, q) { return risk.calls[q] - risk.calls[p]; }).map(function (k) { return { label: k, n: risk.calls[k] }; }),
        titles: nums(Array.from(new Set(risk.destructive.concat(risk.files)))) },
      // Each saved skill by name with how often it ran, the ones that never ran last; the names are the person's own, on their own page.
      savedSkills: { saved: own.length, idle: idle.length, idleNames: idle.slice(0, 5), read: savedSkills.length > 0,
        list: own.map(function (x) { var u = skillsUsed.filter(function (y) { return y.name === x.name || String(y.name).replace(/^[^:]+:/, '') === x.name; });
          return { name: x.name, runs: u.reduce(function (t, y) { return t + y.runs; }, 0) }; }).sort(function (p, q) { return q.runs - p.runs || (p.name < q.name ? -1 : 1); }).slice(0, 8) },
      governance: { connectors: (function () {
        // Two installs of one product (the app and Claude Code, say) count as one connector.
        var byName = new Map();
        per.forEach(function (x, server) {
          var tools = Array.from(x.tools.entries()).sort(function (p, q) { return q[1] - p[1]; }).map(function (t) { return t[0]; });
          var kind = CONNECTOR_KINDS.filter(function (k) { return tools.some(function (t) { return k[1].test('__' + t); }); }).map(function (k) { return k[0]; })[0] || '';
          var name = connectorName(server, tools), y = byName.get(name);
          if (!y) byName.set(name, { name: name, kind: kind, convs: x.convs, reads: x.reads, writes: x.writes });
          else { y.convs += x.convs; y.reads += x.reads; y.writes += x.writes; y.kind = y.kind || kind; }
        });
        return Array.from(byName.values()).sort(function (p, q) { return q.convs - p.convs; }).slice(0, 20);
      })() }
    };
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
    var convs = [], cands = [], days = new Set(), byDay = {}, sources = {}, prompts = 0, steps = 0, first = Infinity, runs = [], sent = [];
    var runsLeft = 0;
    store.sessions.forEach(function (s) {
      if (s.scheduled && !s.runAt) s.usage.forEach(function (u) { if (u.ts > 0 && (!s.runAt || u.ts < s.runAt)) s.runAt = u.ts; });
      if (s.scheduled && s.runAt > 0) {
        var subR = store.subagents.get(s.id);
        if (subR) subR.usage.forEach(function (u, id) { if (!s.usage.has(id)) s.usage.set(id, u); });
        runs.push(s);
        // A run stays the automation's even when the person types in it, such as "run this" or a fix to the task:
        // it showed up in Your work as dozens of the task's runs (Michael, 2026-12-21).
        // A run the person took somewhere else has a title of its own, such as a pitch deck, and that work is theirs.
        var named = s.custom || s.meta || s.ai || s.summary || s.agent, bare = function (x) { return String(x || '').toLowerCase().replace(/[^a-z0-9]/g, ''); };
        if (!s.prompts.length || !named || bare(named) === bare(s.scheduled) || bare(named) === bare(taskName(s.scheduled))) return;
      }
      // A session the person never typed in, started by another session, a workflow or a script, is no conversation of theirs,
      // but its spend is spend all the same. Once they type in it, it is theirs (Michael, 2026-12-18).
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
      cands.push(s);
    });
    // Work a program runs is set apart before anything is counted, so the person's topics, days, grade and skills are their own work,
    // and Claude never reads or tags it (beta feedback, 2026-12-18).
    var auto = automatedOf(cands), autoRuns = [];
    cands.forEach(function (s) {
      if (auto.of.has(s)) { autoRuns.push(s); return; }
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
      var k = cost.get(c) || { usd: 0, model: '', tokens: 0 };
      // A chat Claude listed by title carries no messages here: its count is 0 and it is marked listed, never shown as one message.
      return { title: titleOf(c), source: c.source, steps: c.steps, prompts: c.listed && !c.counted ? 0 : c.prompts.length, tools: toolsOf(c),
        listed: !!c.listed, counted: !!c.counted, saved: !!c.saved, wrote: wroteOf(c), ask: firstOf(c),
        first: dayKey(c.prompts[0].ts), last: dayKey(c.prompts[c.prompts.length - 1].ts), usd: k.usd, model: k.model, effort: effortOf(c), tokens: k.tokens || 0 };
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
    // Scheduled runs have no typed prompt but are spend all the same, so the total holds them.
    // So are runs of work a program started, which are no conversation of the person's.
    var models = modelsOf(convs.concat(runs.filter(function (r) { return convs.indexOf(r) < 0; }), sent, autoRuns), now);
    var skillsUsed = skillsUsedOf(convs, now, numberOf), scheduled = scheduledOf(runs, store.defs, now), savedSkills = savedSkillsOf(store.defs);
    var automated = automatedSummary(auto.groups, runs, scheduled, now, convs);
    // What is connected comes from every session, the ones a program ran included.
    var all = Array.from(store.sessions.values()), haveKinds = {};
    all.forEach(function (s) { Object.keys(s.haveKinds).forEach(function (k) { haveKinds[k] = true; }); });
    var connect = connectOf(convs, all, numberOf, now);
    var grade = gradeSignalsOf(convs, models, scheduled, skillsUsed, savedSkills, retyped.concat(tasks), numberOf, auto.groups.length, haveKinds);
    tasks.forEach(function (x) { x.titles = numbers(x.convs); delete x.convs; });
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
      skillsUsed: skillsUsed,
      shipped: Object.assign(shippedOf(convs, numberOf), { elsewhere: commitsIn(sent.concat(runs, autoRuns)) }),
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
      scheduled: scheduled,
      // Work a program runs: each automation, spotted by its pattern or marked as a scheduled task, and each of its runs,
      // kept apart from the person's own conversations, so the page can show their work, the automated work, or both.
      automated: automated,
      savedSkills: savedSkills,
      // Counts for the "Get more from Claude" tab, which SLCount.grade turns into its cards with Claude's tags.
      grade: grade,
      // The tools a connector would let Claude open itself, by name and count. What is connected already is for Claude only: the page step leaves it out.
      connect: connect
    };
  }

  // Work a program runs, not the person: the same first message, again and again, on a steady clock.
  // Claude's scheduled tasks are marked, and kept apart above. A bot that starts Claude Code some other way, from cron or another app,
  // sends its message as if the person typed it: in one beta read (2026-12-18), a large share of the conversations were checks a bot ran,
  // and they took over his topics, his days and his charts.
  // A person who types the same request often still types it at a different minute each time, so the clock tells the two apart.
  var AUTO_MIN_RUNS = 6;      // a pattern needs at least this many runs
  var AUTO_KEY_MIN = 12;      // and a first message this long, in letters, once its numbers and dates are taken out
  var AUTO_ON_CLOCK = 0.6;    // the share of runs that keep the clock
  var AUTO_SLOT = 6;          // minutes: a job set for 4:05 starts within this window of it, whatever Claude takes to start
  var AUTO_KEY_LEN = 160;
  var AUTO_TASK_RUNS = 20;    // a scheduled task's clock is read from its newest runs
  var AUTO_TASK_CLOCK = 0.4;  // and needs this share of them, since the app marked it already
  var CALENDAR_WORDS = /\b(jan(uary)?|feb(ruary)?|mar(ch)?|apr(il)?|may|june?|july?|aug(ust)?|sept?(ember)?|oct(ober)?|nov(ember)?|dec(ember)?|(mon|tues|wednes|thurs|fri|satur|sun)day|mon|tue|tues|wed|thu|thur|thurs|fri|sat|sun|today|tomorrow|yesterday|am|pm|utc|[ecmp][sd]t)\b/g;
  function templateOf(text) {
    return String(text || '').toLowerCase()
      .replace(/https?:\/\/\S+/g, ' ')
      .replace(/\b[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}\b/g, ' ')
      .replace(CALENDAR_WORDS, '#')
      .replace(/\d+/g, '#')
      .replace(/[^a-z#]+/g, ' ')
      .replace(/#( #)+/g, '#')
      .replace(/\s+/g, ' ').trim().slice(0, AUTO_KEY_LEN);
  }
  // The clock a set of runs keeps, or null: a time of day (4:05 each day, or 12:13 and 6:13), on one weekday or every day,
  // a minute of the hour (every hour at :30), or a steady gap between runs (every 5 minutes).
  // `need` is the share of runs that must keep it: AUTO_ON_CLOCK to tell a program from a person,
  // less to say when a task the app marked runs, since a Mac asleep at the hour runs it late (beta feedback, 2026-12-18).
  var RUN_DAYS = ['Sundays', 'Mondays', 'Tuesdays', 'Wednesdays', 'Thursdays', 'Fridays', 'Saturdays'];
  function clockOf(starts, need) {
    need = need || AUTO_ON_CLOCK;
    var n = starts.length, mins = starts.map(function (t) { var d = new Date(t); return d.getMinutes() + d.getSeconds() / 60; });
    var best = -1, bestN = 0;
    for (var m = 0; m < 60; m++) {
      var k = 0;
      mins.forEach(function (x) { if ((x - m + 60) % 60 < AUTO_SLOT) k += 1; });
      if (k > bestN) { bestN = k; best = m; }
    }
    if (bestN >= need * n) {
      var inSlot = [], offs = [];
      starts.forEach(function (t, i) { var o = (mins[i] - best + 60) % 60; if (o < AUTO_SLOT) { inSlot.push(t); offs.push(o); } });
      var minute = Math.floor(median(offs) + best) % 60, hours = {}, days = [0, 0, 0, 0, 0, 0, 0];
      inSlot.forEach(function (t) { var h = new Date(t).getHours(); hours[h] = (hours[h] || 0) + 1; });
      // The hours it keeps: each holds a fair share of the runs, so a run made by hand at another hour is no time of its own.
      var main = Object.keys(hours).filter(function (h) { return hours[h] >= Math.max(2, 0.2 * inSlot.length); }).map(Number).sort(function (a, b) { return a - b; });
      var kept = main.reduce(function (t, h) { return t + hours[h]; }, 0);
      // The days it runs, from every run: a run late on its day is still a run on that day
      // (a task set for two mornings a week mostly ran late on one of them).
      starts.forEach(function (t) { days[new Date(t).getDay()] += 1; });
      var runDays = [1, 2, 3, 4, 5, 6, 0].filter(function (d) { return days[d] >= Math.max(2, 0.1 * n); });
      var held = runDays.reduce(function (t, d) { return t + days[d]; }, 0), weekend = days[0] + days[6];
      var on = !weekend && runDays.length >= 4 && n >= 10 ? { weekdays: true }
        : runDays.length && runDays.length <= 3 && held >= 0.9 * n && n >= 4 ? { days: runDays } : {};
      if (main.length >= 1 && main.length <= 3 && kept >= need * n) return Object.assign({ kind: 'daily', hours: main, minute: minute }, on);
      return { kind: 'minute', minute: minute, hours: Object.keys(hours).length };
    }
    var sorted = starts.slice().sort(function (a, b) { return a - b; }), gaps = [];
    for (var i = 1; i < sorted.length; i++) gaps.push(sorted[i] - sorted[i - 1]);
    var g = median(gaps);
    // A job that runs every few hours keeps its gap to a minute or two, whatever Claude takes to start; a day's runs are the minute test's.
    if (!(g >= 60e3 && g <= 12 * 36e5)) return null;
    var slack = Math.min(Math.max(0.2 * g, 30e3), 180e3);
    var steady = gaps.filter(function (x) { return Math.abs(x - g) <= slack; }).length;
    return steady >= need * gaps.length ? { kind: 'every', minutes: Math.round(g / 60e3) } : null;
  }
  function automatedOf(convs) {
    var by = new Map(), of = new Set(), groups = [];
    convs.forEach(function (c) {
      if (c.listed || !c.prompts.length || c.prompts[0].untimed || !(c.prompts[0].ts > 0)) return;
      var key = templateOf(c.prompts[0].text);
      if (key.replace(/[^a-z]/g, '').length < AUTO_KEY_MIN) return;
      var x = by.get(key);
      if (!x) by.set(key, x = []);
      x.push(c);
    });
    by.forEach(function (cs) {
      if (cs.length < AUTO_MIN_RUNS) return;
      // Runs happen at different times: one burst of the same message is not a schedule.
      var at = new Set(cs.map(function (c) { return Math.floor(c.prompts[0].ts / 60e3); }));
      if (at.size < AUTO_MIN_RUNS) return;
      // And a program sends its message and waits for no one: a person who keeps talking in most of them is at the keyboard,
      // however punctual they are.
      if (cs.filter(function (c) { return c.prompts.length === 1; }).length < AUTO_ON_CLOCK * cs.length) return;
      var clock = clockOf(cs.map(function (c) { return c.prompts[0].ts; }));
      if (!clock) return;
      cs.sort(function (a, b) { return a.prompts[0].ts - b.prompts[0].ts; });
      cs.forEach(function (c) { of.add(c); });
      groups.push({ convs: cs, clock: clock, ask: cutChars(flat(cs[cs.length - 1].prompts[0].text), 90) });
    });
    return { of: of, groups: groups };
  }
  // What a clock says in words, for the page: "Around 4:05 pm on weekdays", "At :30 past the hour", "Every 5 minutes".
  function clockWords(k) {
    if (!k) return '';
    var mm = String(k.minute).padStart(2, '0');
    if (k.kind === 'daily') {
      var at = k.hours.map(function (h) { return (h % 12 || 12) + ':' + mm + (h < 12 ? ' am' : ' pm'); });
      return 'Around ' + listWords(at) + (k.days ? ' on ' + listWords(k.days.map(function (d) { return RUN_DAYS[d]; })) : k.weekdays ? ' on weekdays' : '');
    }
    if (k.kind === 'minute') return k.hours >= 12 ? 'Every hour at :' + mm : 'At :' + mm + ' past the hour, ' + plural(k.hours, 'time', 'times') + ' a day';
    var m = k.minutes;
    if (m >= 90) return 'Every ' + Math.round(m / 60) + ' hours';
    if (m >= 55 && m <= 65) return 'Every hour';
    return 'Every ' + m + ' minutes';
  }
  // The automated work, for the page: each automation with its runs, clock and spend, then each run as a row the charts can count.
  // A scheduled task Claude marked is one too, under its own name. Only counts, titles and the start of the message the program sends.
  function automatedSummary(groups, taskRuns, scheduled, now, own) {
    var d30 = now - 30 * 864e5, d60 = now - 60 * 864e5, byDay = {}, tokensByDay = {}, rows = [], out = [];
    var cost = costsOf(groups.reduce(function (a, g) { return a.concat(g.convs); }, []).concat(taskRuns));
    function addRun(c, at, group, title) {
      var k = cost.get(c) || { usd: 0, model: '', tokens: 0 }, d = dayKey(at);
      byDay[d] = (byDay[d] || 0) + 1;
      c.usage.forEach(function (u) { if (u.ts > 0) { var td = dayKey(u.ts); tokensByDay[td] = (tokensByDay[td] || 0) + u.input + u.output + u.cacheRead + u.cacheWrite5m + u.cacheWrite1h; } });
      rows.push({ title: title, group: group, source: c.source, first: d, last: d, steps: c.steps, prompts: c.prompts.length,
        usd: k.usd, tokens: k.tokens || 0, model: k.model });
      return k;
    }
    groups.forEach(function (g, i) {
      var x = { name: g.ask, kind: 'pattern', clock: clockWords(g.clock), runs: g.convs.length, last30: 0, prior30: 0, steps: 0, usd: 0, tokens: 0,
        days: new Set(), first: '', last: '' };
      x.cwds = {}; x.models = {}; x.recent = 0;
      g.convs.forEach(function (c) {
        var at = c.prompts[0].ts, k = addRun(c, at, i, titleOf(c));
        tally(x, c, k, at);
        if (at > d30 && at <= now) x.last30 += 1; else if (at > d60 && at <= d30) x.prior30 += 1;
        x.steps += c.steps; x.usd += k.usd; x.tokens += k.tokens || 0; x.days.add(dayKey(at));
      });
      x.first = dayKey(g.convs[0].prompts[0].ts);
      x.last = dayKey(g.convs[g.convs.length - 1].prompts[0].ts);
      out.push(x);
    });
    scheduled.filter(function (t) { return t.runs > 0; }).forEach(function (t) {
      var i = out.length, x = { name: taskName(t.name), kind: 'task', clock: '', runs: t.runs, last30: t.last30, prior30: t.prior30, steps: t.steps,
        usd: t.usd, tokens: 0, days: new Set(), first: t.first, last: t.last, cwds: {}, models: {}, recent: 0 }, ats = [];
      taskRuns.forEach(function (c) {
        if (c.scheduled.toLowerCase() !== t.name.toLowerCase()) return;
        var k = addRun(c, c.runAt, i, taskName(t.name));
        tally(x, c, k, c.runAt);
        x.tokens += k.tokens || 0;
        x.days.add(dayKey(c.runAt));
        ats.push(c.runAt);
      });
      // A task's own runs say when it runs, the same way a bot's do: its newest runs, since a schedule can change.
      // A task run fewer times than a pattern needs keeps no clock yet.
      ats.sort(function (a, b) { return a - b; });
      if (ats.length >= AUTO_MIN_RUNS) x.clock = clockWords(clockOf(ats.slice(-AUTO_TASK_RUNS), AUTO_TASK_CLOCK));
      out.push(x);
    });
    out.forEach(function (x) { x.days = x.days.size; x.usd = Math.round(x.usd * 100) / 100; });
    // What to check on each automation, from its own runs and the person's own work (beta feedback, 2026-12-18).
    // A run the person typed in counts as their own work in its folder: they are still using the automation there (2026-12-21).
    var ownLast = {};
    (own || []).concat(taskRuns.filter(function (c) { return c.prompts.length; })).forEach(function (c) {
      var at = c.prompts.length ? c.prompts[c.prompts.length - 1].ts : 0;
      if (c.cwd && at > (ownLast[c.cwd] || 0)) ownLast[c.cwd] = at;
    });
    var allUsd = out.reduce(function (t, x) { return t + x.usd; }, 0);
    out.forEach(function (x) { x.checks = checksOf(x, ownLast, allUsd, out.length, now); delete x.cwds; delete x.models; delete x.recent; });
    var order = out.map(function (x, i) { return i; }).sort(function (a, b) { return out[b].runs - out[a].runs; }), at = {};
    order.forEach(function (i, j) { at[i] = j; });
    rows.forEach(function (r) { r.group = at[r.group]; });
    rows.sort(function (a, b) { return a.first < b.first ? -1 : a.first > b.first ? 1 : 0; });
    return { conversations: rows.length, spotted: groups.length, groups: order.map(function (i) { return out[i]; }), rows: rows, byDay: byDay, tokensByDay: tokensByDay,
      usd: Math.round(out.reduce(function (t, x) { return t + x.usd; }, 0) * 100) / 100 };
  }

  // One run's folder and model, tallied for its automation; `recent` is the newest run.
  function tally(x, c, k, at) {
    if (c.cwd) x.cwds[c.cwd] = (x.cwds[c.cwd] || 0) + 1;
    if (k.model) x.models[k.model] = (x.models[k.model] || 0) + (k.usd || 0.0001);
    if (at > x.recent) x.recent = at;
  }
  var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  function modelLabel(m) {
    var x = /^claude-([a-z]+)-(\d+)(?:-(\d+))?(?:-\d{8})?$/.exec(m || '');
    return x ? x[1][0].toUpperCase() + x[1].slice(1) + ' ' + x[2] + (x[3] ? '.' + x[3] : '') : m;
  }
  function topKey(o) { var b = ''; Object.keys(o).forEach(function (k) { if (!b || o[k] > o[b]) b = k; }); return b; }
  var AUTO_QUIET_DAYS = 21;   // an automation that ran often and not in this many days has stopped
  var AUTO_LEFT_DAYS = 30;    // a folder with no work of the person's own in this many days is one they have left
  // At most two things to check on one automation, the most useful first; each states only what the read measured.
  // A count that grew is no check: a daily task in its first month always looks like it doubled.
  // Each is { kind, say }: kind names it for the page, and say is one sentence to the person.
  function checksOf(x, ownLast, allUsd, n, now) {
    var out = [], day = 864e5, dir = topKey(x.cwds), model = topKey(x.models), lastAt = x.recent;
    var since = function (t) { var d = new Date(t); return MONTHS[d.getMonth()] + ' ' + d.getDate(); };
    if (x.runs >= 3 && lastAt && now - lastAt > AUTO_QUIET_DAYS * day) {
      out.push({ kind: 'stopped', say: 'Last ran ' + since(lastAt) + '. If you are done with it, delete it, so it never starts again by surprise.' });
      return out;
    }
    if (dir && x.last30 > 0 && x.cwds[dir] >= 0.6 * x.runs) {
      var mine = ownLast[dir] || 0;
      if (!mine || now - mine > AUTO_LEFT_DAYS * day) {
        out.push({ kind: 'left', say: 'It still runs in ' + dir + ', where ' + (mine ? 'your own last work was on ' + since(mine) : 'you have done no work of your own') +
          '. If you have moved on, turn it off.' });
      }
    }
    // Spend: the automation that takes a large share of what the automations spent, with its model when it runs on Opus.
    // Every other Opus automation gets no note, so the same advice is never said five times (beta feedback, 2026-12-18).
    var share = allUsd > 0 ? x.usd / allUsd : 0, opus = familyOf(model) === 3 && x.last30 >= 4;
    if (n > 1 && share >= 0.25 && x.usd >= 5) {
      out.push({ kind: opus ? 'model' : 'costly', say: Math.round(100 * share) + '% of what your automations spent' + (opus ? ', on ' + modelLabel(model) +
        '. A routine run may do as well on Sonnet for less: try it on a few runs and compare.' : '.') });
    }
    return out.slice(0, 2);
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
  // Claude writes each conversation's tag as one short line, such as "12 M code F", since a JSON object for each of hundreds of
  // conversations made up two thirds of its answer and most of the wait (Michael, 2026-12-21). expandTags turns each line back
  // into the same {n, complexity, output, pattern} the page has always read, so the page is the same either way.
  var OUTPUT_CODES = ['answer', 'code', 'docs', 'email', 'memo', 'plan', 'analysis', 'sheet', 'deck', 'notes', 'proposal', 'copy', 'blog',
    'social', 'design', 'legal', 'other'];
  function expandTags(tags) {
    if (!Array.isArray(tags)) return tags;
    return tags.map(function (t) {
      if (typeof t !== 'string') return t;
      var w = t.trim().split(/\s+/), o = { n: Number(w[0]) };
      var c = COMPLEXITY.filter(function (x) { return x.charAt(0) === String(w[1] || '').toUpperCase(); })[0];
      if (c) o.complexity = c;
      var oi = OUTPUT_CODES.indexOf(String(w[2] || '').toLowerCase());
      if (oi >= 0) o.output = OUTPUTS[oi]; else if (w[2]) o.output = w[2];
      var pi = PATTERNS.map(function (x) { return x.charAt(0); }).indexOf(String(w[3] || '').toUpperCase());
      if (pi >= 0) o.pattern = PATTERNS[pi];
      return o;
    });
  }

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
        (r.conversations > r.titles.length ? ' The ' + (r.conversations - r.titles.length) + ' oldest are not here; they are counted on the page.' : '') +
        // Work a program ran is not here, so Claude neither tags it nor drafts a skill for work that already runs itself.
        (r.automated && r.automated.spotted ? ' ' + plural(r.automated.spotted, 'automation', 'automations') + ' the person set up, which sent the same message on a clock, ' +
          (r.automated.spotted === 1 ? 'is' : 'are') + ' left out: they are no work the person typed, and the page shows them apart.' : ''),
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
      '"tags": one short line for every conversation below, in a list of strings, each "<number> <complexity> <output> <pattern>", ' +
        'such as "12 M code F" for conversation 12, Medium, Code, Feedback loop.',
      'Complexity is the first letter of one of ' + quoted(COMPLEXITY) + '. ' +
        'Output is the word before the colon in one of ' + quoted(OUTPUT_CODES.map(function (c, i) { return c + ': ' + OUTPUTS[i]; })) + '. ' +
        'Pattern is the first letter of one of ' + quoted(PATTERNS) + '.',
      'Complexity: Simple is one quick ask; Medium is a few rounds of drafting or fixing; ' +
        'Complex is many turns with real judgment or several sources; Deep is a long working session that built or decided something.',
      'Complexity is the person\'s effort, told first from how many messages they sent: one message is Simple, or Medium at most, ' +
        'however many tool steps Claude took to answer it. ' +
        'A chat\'s line has no tool steps, because they are not counted in chat: that is not zero. ' +
        'Tell a one-message chat from its first message: a quick question is Simple, and a request for research or a full draft is Medium.',
      'Output is what the conversation produced. Where a conversation says what it wrote, go by that: code files made Code, ' +
        'documents made a document, emails made Email, whatever its title says. ' +
        'A web page may be a site\'s source, a chart, or a page of copy: judge which from what the person asked. ' +
        'A title names its subject before its output: a blog post about a sales chart is a Blog / article, and an agent that sends emails is not an Email.',
      'Code means the conversation wrote or changed software: a script, an app, a site\'s source, a query, a test. ' +
        'Formatting or editing a document, a Notion or Google page, or a spreadsheet is not Code, and neither is a plan to build something.',
      'Pattern is how the person worked with Claude, as the Anthropic Economic Index sorts it: ' +
        'Directive hands Claude a task to finish with little back and forth; Feedback loop has Claude do the task while the person passes back errors or results, such as test output; ' +
        'Task iteration refines the work together over several turns; Learning asks Claude to explain something; Validation asks Claude to check work the person did. ' +
        'Tell a one-message conversation from its first message: most are Directive or Learning.',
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
    // The tools the person brings to Claude by hand. The count finds them; Claude says whether each is theirs, and looks it up in the directory (Michael, 2026-12-22).
    var brought = r.connect && r.connect.apps || [], held = r.connect && r.connect.have || [];
    L.push('',
      '"connect": the tools the person works in themselves and brings to Claude by hand, which a connector would let Claude open itself. ' +
        (brought.length ? 'The count found ' + (brought.length === 1 ? 'this one' : 'these') + ', from links to the person\'s own signed-in pages, pages Claude opened in their browser, and exports they pasted: ' +
          brought.map(function (x) { return x.name + ', in ' + x.conversations + ' conversations' + (x.titles.length ? ' (' + x.titles.join(', ') + ' in the list below)' : ''); }).join('; ') + '. ' +
          'Give each an entry, and add' : 'Give') +
        ' up to two ' + (brought.length ? 'more ' : '') + 'that the conversations show the person working in, in at least three of them: they link to their own page in it, paste an export or a record from it, ' +
        'or ask for something to put into it. A tool they only mention, write about, sell to, or build an integration for is not one. ' +
        (held.length ? 'These are connected already, so leave them out: ' + held.join(', ') + '. ' : '') +
        'Leave out any tool you have a connector for yourself. Each has:',
      '- "tool": its name, as listed here where it is listed.',
      '- "theirs": true if the person works in it themselves, or false if it is a customer\'s or someone else\'s, or something they are building or testing.',
      '- "conversations": the numbers of the conversations that show it.',
      '- "job": what Claude could then do in it for them, from these conversations, in 4 to 12 plain words that finish "Claude can", such as "read your orders and products from Shopify". ' +
        'Name no person, company, or figure.',
      '- "listed", "connected", and "id": if you have a tool that searches Claude\'s directory of connectors, such as `search_mcp_registry`, look the tool up by its name alone, with nothing from the conversations. ' +
        'Then "listed" is whether the directory has the maker\'s own connector, "connected" is whether the result says it is connected, and "id" is its directoryUuid. ' +
        'If you have no such tool, leave these three out, and add no tool the count did not find.',
      'If there is none, give an empty list.');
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
      '"session": what you, the Claude answering this, can use right now, as counts and yes or no, never names: ' +
        '{"model": your model\'s name, such as "Claude Opus 5.5", "memory": true if you have a memory tool or memories about the person, ' +
        '"web_search": true if you can search the web, "connectors": how many connected services you have tools from, such as email or a calendar, ' +
        '"skills": how many skills you can use}.',
      '',
      'Leave runs and tests of this read itself out of the wins, moments, skills, and agents.',
      '',
      'Write plainly, to the person. No praise, no grade, no score, and no em dashes.',
      'Answer with the JSON object alone, in this shape:',
      '{"summary":"","topics":[{"label":"","sentence":"","subtopics":[{"label":"","titles":[1]}]}],' +
        '"tags":[{"n":1,"complexity":"Medium","output":"Code","pattern":"Task iteration"}],"wins":[{"head":"","sentence":""}],' +
        '"skills":[{"retyped":1,"task":0,"conversations":[1],"name":"","say":"","description":"","instructions":""}],' +
        (used.length && retyped.length ? '"covered":[{"retyped":1,"skill":""}],' : '') +
        (r.sources.code ? '"agents":[{"conversations":[1],"name":"","say":"","description":"","problem":"","steps":[""],' +
          '"tools":["Read"],"risks":"","success":[""],"instructions":""}],' : '') +
        '"connect":[{"tool":"","theirs":true,"conversations":[1],"job":"","listed":true,"connected":false,"id":""}],' +
        '"moments":[{"kicker":"","hero":"","big":"","line":"","say":""}],"questions":["",""],' +
        '"session":{"model":"","memory":false,"web_search":false,"connectors":0,"skills":0}}',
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
  // A card's text, for a post or a channel, is what a person passes on in words.
  // Each is built here from counts and from words the page shows before it copies them.
  var SITE = 'sightlift.ai/free';
  // Every share ends with the way in, worded as what the reader gets, then what it asks of them and where their history goes.
  var ASK = 'Paste one sentence into Claude. Your data never leaves Claude.';
  // The way in is worded as what the reader gets: the same words on a card and in its text.
  function wayIn(r, card) {
    if (card && card.kind === 'moment') return card.m.from === 'typed' ? 'Find what you retype' : 'Get yours';
    if (card && card.kind === 'phrase') return card.typed ? 'Find what you retype' : 'Find what you say most';
    if (card && card.kind === 'badge') return 'Get yours';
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
  // Claude's own words never label the person: a moment that does is left out.
  // The person's badge is no such label: it is counted from How you stack up (badgeOf), never written by Claude.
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
    // The scheduled tasks, and the work a program of the person's runs on a clock: work that started without the person starting it.
    var sch = r.automated ? r.automated.groups.filter(function (x) { return x.runs > 0; })
      : (r.scheduled || []).filter(function (x) { return x.runs > 0; }).map(function (x) { return { name: taskName(x.name), kind: 'task', runs: x.runs }; });
    var runs = sch.reduce(function (n, x) { return n + x.runs; }, 0);
    if (runs >= 5) {
      var topTask = sch[0].kind === 'task' ? sch[0].name : '“' + clip(sch[0].name, 48) + '”';
      out.push({ id: 'scheduled', from: 'counts', kicker: 'On a schedule', hero: count(runs), big: 'runs of work you automated',
        line: plural(sch.length, 'automation', 'automations') + ' on a clock, and ' + topTask + ' ran most. That’s a lot of work you didn’t have to start.',
        say: 'While I was busy with other things, Claude ran my ' + plural(sch.length, 'automation', 'automations') + ' ' + plural(runs, 'time', 'times') + '.' });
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
    // A badge posts as its name, its line, and why it is the person's, from their own counts.
    else if (kind === 'badge') L.push('My badge with Claude: ' + card.badge.name + '. ' + card.badge.line + ' ' + card.badge.say);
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
  // The person's messages lead: one ask that Claude answered in 30 tool steps was still one ask (beta feedback, 2026-12-16).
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
  // ---- The grade: the "Get more from Claude" tab ----
  // Each part gets a score from 0 to 100 from the checks that ran on this read, and the scores only order the cards:
  // the page never shows a score, and the story's text, which a person may post, never holds a change.
  // A part with no check that ran gets no score and comes after the others.
  // Each card links one page, opened only by a click: a card that gives an order links the place to do it, or the page that says how,
  // and any other card links the published page it is judged by (Michael, 2026-12-22: a card on connectors linked an old announcement).
  // The research a benchmark comes from is named beside the benchmark (whyFrom). No link here is a launch announcement.
  // The pages inside Claude are the ones its help center names (read 2026-12-22).
  var GRADE_SOURCES = {
    model: ['Anthropic: choosing a model', 'https://platform.claude.com/docs/en/about-claude/models/choosing-a-model'],
    costs: ['Claude Code: managing costs', 'https://code.claude.com/docs/en/costs'],
    limits: ['Claude: usage limit tips', 'https://support.claude.com/en/articles/9797557-usage-limit-best-practices'],
    deprecations: ['Anthropic: model deprecations', 'https://platform.claude.com/docs/en/about-claude/model-deprecations'],
    practices: ['Claude Code: best practices', 'https://code.claude.com/docs/en/best-practices'],
    index: ['Anthropic Economic Index', 'https://www.anthropic.com/research/anthropic-economic-index-january-2026-report'],
    indexMar: ['Anthropic Economic Index, March 2026', 'https://www.anthropic.com/research/economic-index-march-2026-report'],
    gallupTrend: ['Gallup: rising AI adoption', 'https://www.gallup.com/workplace/704225/rising-ai-adoption-spurs-workforce-changes.aspx'],
    harmonic: ['Harmonic Security: GenAI data exposure', 'https://www.harmonic.security/resources/genai-data-exposure-report-fa6wt'],
    scheduled: ['Schedule a task in Claude', 'https://claude.ai/scheduled-task'],
    addConnector: ['Add a connector in Claude', 'https://claude.ai/customize/connectors'],
    connectors: ['Open your connectors in Claude', 'https://claude.ai/customize/connectors/yours'],
    turnOnMemory: ['Turn on memory in Claude', 'https://claude.ai/settings/personalization'],
    memory: ['Claude: chat search and memory', 'https://support.claude.com/en/articles/11817273-use-claude-s-chat-search-and-memory-to-build-on-previous-context'],
    skills: ['Claude: using skills', 'https://support.claude.com/en/articles/12512180-use-skills-in-claude'],
    codeSkills: ['Claude Code: writing skills', 'https://code.claude.com/docs/en/skills'],
    switchModel: ['How to switch models', 'https://code.claude.com/docs/en/model-config#setting-your-model'],
    effort: ['How to set thinking', 'https://code.claude.com/docs/en/model-config#adjust-effort-level'],
    planMode: ['How to use plan mode', 'https://code.claude.com/docs/en/permission-modes#analyze-before-you-edit-with-plan-mode'],
    gallup: ['Gallup: AI use at work', 'https://www.gallup.com/699797/indicator-artificial-intelligence.aspx'],
    approvals: ['Anthropic: auto mode in Claude Code', 'https://claude.com/resources/articles/auto-mode-default-in-claude-code'],
    security: ['Claude Code: security', 'https://code.claude.com/docs/en/security'],
    denyRead: ['How to block a file from Claude', 'https://code.claude.com/docs/en/permissions#read-and-edit'],
    permissions: ['How to set permissions', 'https://code.claude.com/docs/en/permissions#manage-permissions'],
    keys: ['Anthropic: keeping API keys safe', 'https://support.claude.com/en/articles/9767949-api-key-best-practices-keep-your-keys-safe-and-secure']
  };
  // The five dimensions of SightLift's AI-Use Score, each card under one, so Free and the team score speak the same words (Michael, 2026-12-18).
  var DIMENSIONS = ['Efficiency', 'Sophistication', 'Reuse', 'Adoption', 'Governance'];
  var DIM_OF = { model: 'Efficiency', efficiency: 'Efficiency', current: 'Efficiency',
    habits: 'Sophistication', setup: 'Sophistication', prompting: 'Sophistication', tests: 'Sophistication', opening: 'Sophistication', features: 'Reuse', connect: 'Reuse', savedskills: 'Reuse', adoption: 'Adoption', trend: 'Adoption', range: 'Adoption', retyped: 'Reuse',
    governance: 'Governance', sensitive: 'Governance', risky: 'Governance' };
  // What each check counts, in plain words a person new to Claude can follow, shown before its chart (Michael, 2026-12-18).
  var WHAT = {
    'Model and thinking fit': 'Bigger models cost more and only help on big jobs.',
    'Quick chats': 'Quick questions rarely need the biggest model.',
    'Re-reading long sessions': 'Claude re-reads the whole session with every message.',
    'Long chats': 'Long chats use up your plan faster.',
    'Models you use': 'A retired model stops answering.',
    'Old prompting habits': 'CAPITALS and “think hard” make current models overdo it.',
    'Tests in coding sessions': 'Claude ran your tests before it finished.',
    'How big tasks start': 'An opening under ' + SHORT_OPENING + ' words leaves Claude guessing.',
    'Plan mode and browser checks': 'Plan before coding, then check the page.',
    'Repeat work Claude does for you': 'Scheduled tasks, skills and connectors do it for you.',
    'Saved skills in use': 'A skill that never runs is described wrong.',
    'Tools to connect': 'A connector lets Claude open the tool itself.',
    'Claude features turned on': 'Memory and connectors carry your work further.',
    'Requests you retype': 'A skill would do each from a short phrase.',
    'Work Claude does in your tools': 'Claude can draft, book and update, as well as look things up.',
    'Secrets and IDs in your messages': 'Only counts are kept, never the text.',
    'Risky actions in Claude Code': 'Key files opened, or commands that can lose work.'
  };


  // The one thing to do, as a short order, for the summary above a dimension's checks (Michael, 2026-12-18: clear directive language).
  var ACT = {
    'Re-reading long sessions': 'Type /clear when you switch to unrelated work.',
    'Long chats': 'Start a new chat for each new topic.',
    'Tests in coding sessions': 'Have Claude run your tests before it finishes.',
    'How big tasks start': 'Open big tasks with the goal and how to check it.',
    'One-shot orders': 'Ask Claude for a plan before big tasks.',
    'Requests you retype': 'Save your retyped requests as skills.',
    'Saved skills in use': 'Rewrite the descriptions of skills that never run.',
    'Workdays with Claude': 'Start one daily task in Claude every morning.',
    'Your use over time': 'Bring back one task you used to give Claude.',
    'Kinds of work you bring to Claude': 'Try Claude on one new kind of work this week.'
  };
  // What each dimension asks, in a line under its name.
  var DIM_LINES = { Efficiency: 'Right model, less re-reading', Sophistication: 'How you work with Claude',
    Reuse: 'Repeat work, done once', Adoption: 'Claude in your workday', Governance: 'What Claude can reach' };
  // What good looks like in each dimension, in a sentence at the top of its open band, true of a read from chat too (Michael, 2026-12-22).
  var DIM_GOALS = { Efficiency: 'Quick asks run on a small model, and each new topic starts fresh.',
    Sophistication: 'Big tasks open with the goal and how to check it, and Claude tests its work before it finishes.',
    Reuse: 'Work you repeat runs on a schedule or from a skill, so you stop typing it again.',
    Adoption: 'Claude is part of most workdays, on more than one kind of work.',
    Governance: 'Keys and ID numbers stay out of your messages, and Claude finishes work in the tools you connect.' };
  // The five badges, one for each dimension, each with a name and one line (Michael, 2026-12-21: five types, drawn from the grade).
  // They are badges, not characters, and none is a level above another: each names a strength, so every person has one to be glad of.
  // A person wears the badge of the dimension where their history has the most checks on track (badgeOf).
  var BADGES = {
    Efficiency: ['The Optimizer', 'Gets the most out of every token.'],
    Sophistication: ['The Strategist', 'Sets Claude up well, then checks the work.'],
    Reuse: ['The Automator', 'Does a job once, then lets Claude repeat it.'],
    Adoption: ['The Daily Driver', 'Makes Claude part of the working day.'],
    Governance: ['The Guardian', 'Keeps secrets out and Claude in its lane.']
  };
  // Two dimensions that stand level go in this order, so the same read gets the same badge every run.
  // First come the dimensions a person has to set something up for; it is a rule of the count, not a rank of the badges.
  var BADGE_TIE = ['Reuse', 'Sophistication', 'Governance', 'Efficiency', 'Adoption'];
  // Why a badge is the person's, in one line from their own checks: "your" on their page, "my" where they post it.
  function badgeWhy(dim, on, of, me) {
    var my = me ? 'my' : 'your';
    if (of === 1) return (me ? 'My ' : 'Your ') + dim + ' check is on track.';
    if (on === of) return (of === 2 ? 'Both of ' : 'All ' + of + ' of ') + my + ' ' + dim + ' checks are on track.';
    return on + ' of ' + my + ' ' + of + ' ' + dim + ' checks ' + (on === 1 ? 'is' : 'are') + ' on track.';
  }
  // Reuse stands on something at work for the person: a skill, a scheduled task or a connector in use (the Repeat work check's `used`).
  // Its other checks can be on track because nothing was found to repeat, which is no reuse, so its status, its badge and the story all ask this.
  function inUse(checks) { return checks.some(function (c) { return c.id === 'features' && c.used > 0; }); }
  // The person's badge, counted from the dimensions' checks, or null when no dimension has a check on track:
  // a badge always states something the counts show.
  // A dimension stands by its checks on track less its checks to fix, then by its checks on track, then by BADGE_TIE.
  // The scores stay out of it: they only order the checks.
  function badgeOf(dims) {
    var best = null;
    (dims || []).forEach(function (d) {
      var judged = d.checks.filter(function (c) { return !c.noBadge && (c.kind === 'strength' || c.kind === 'change'); });
      var on = judged.filter(function (c) { return c.kind === 'strength'; });
      if (!on.length || !BADGES[d.name]) return;
      if (d.name === 'Reuse' && !inUse(d.checks)) return;
      var s = { dim: d.name, on: on.length, of: judged.length, net: 2 * on.length - judged.length, at: BADGE_TIE.indexOf(d.name),
        proof: on.map(function (c) { return { title: c.title, value: c.hero.value, label: c.hero.label }; }) };
      if (!best || s.net > best.net || (s.net === best.net && (s.on > best.on || (s.on === best.on && s.at < best.at)))) best = s;
    });
    if (!best) return null;
    return { dim: best.dim, name: BADGES[best.dim][0], line: BADGES[best.dim][1], on: best.on, of: best.of, proof: best.proof,
      why: badgeWhy(best.dim, best.on, best.of, false), say: badgeWhy(best.dim, best.on, best.of, true),
      // All five, in the dimensions' order, with the person's own marked: the page shows them side by side.
      all: DIMENSIONS.map(function (d) { return { dim: d, name: BADGES[d][0], line: BADGES[d][1], mine: d === best.dim }; }) };
  }
  // How a person works with Claude, by the Anthropic Economic Index's five patterns.
  // "Directive" hands Claude a task to finish with little back and forth: 32% of Claude.ai conversations in November 2025 (January 2026 report),
  // and 43.8% of Claude Code conversations in April 2025 (Anthropic, Claude Code and software development, April 2025).
  var PATTERNS = ['Directive', 'Feedback loop', 'Task iteration', 'Learning', 'Validation'];
  var DIRECTIVE_SHARE = 0.32, DIRECTIVE_CODE = 0.44;
  var COMPLEXITY_WORDS = { Simple: 'Simple', Medium: 'Medium', Complex: 'Complex', Deep: 'Deep' };
  function modelWords(model) {
    var m = /^claude-([a-z]+)-(\d+)(?:-(\d+))?(-\d{8})?$/.exec(model || '');
    if (!m) return String(model || '').replace(/^claude-/, '');
    return m[1].charAt(0).toUpperCase() + m[1].slice(1) + ' ' + m[2] + (m[3] && m[3].length < 3 ? '.' + m[3] : '');
  }
  function clamp(x) { return Math.max(0, Math.min(100, Math.round(x))); }
  function pct(n, d) { return d ? Math.round(100 * n / d) : 0; }

  // A conversation's size is Claude's tag where Claude gave one, as the rest of the report shows it, and its counts where not.
  function refit(model, tags) {
    if (!model.each || !model.each.length || !tags.length) return model;
    var size = {};
    tags.forEach(function (t) { if (t && COMPLEXITY.indexOf(t.complexity) >= 0) size[t.n] = t.complexity; });
    var m = { measured: 0, tiers: {}, big: 0, small: 0, bigTitles: [], smallTitles: [], bigModel: model.bigModel };
    COMPLEXITY.forEach(function (t) { m.tiers[t] = { right: 0, big: 0, small: 0 }; });
    model.each.forEach(function (x) {
      var tier = size[x[0]] || COMPLEXITY[x[2]], w = FIT[tier], y = m.tiers[tier];
      m.measured += 1;
      if (x[1] > w[1]) { y.big += 1; m.big += 1; m.bigTitles.push(x[0]); }
      else if (x[1] < w[0]) { y.small += 1; m.small += 1; m.smallTitles.push(x[0]); }
      else y.right += 1;
    });
    m.bigTitles = m.bigTitles.slice(0, 40); m.smallTitles = m.smallTitles.slice(0, 40);
    return m;
  }
  // The tools to suggest a connector for: the ones the count found, less any Claude says is not the person's, is connected, or has left the directory,
  // and the ones Claude found and looked up itself. The count's own evidence stands when Claude says nothing.
  var DIRECTORY = 'https://claude.ai/directory/', DIRECTORY_ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
  function toConnect(result, answer) {
    var found = result.connect && Array.isArray(result.connect.apps) ? result.connect.apps : [];
    var have = result.connect && Array.isArray(result.connect.have) ? result.connect.have : [];
    var said = (answer && Array.isArray(answer.connect) ? answer.connect : []).filter(function (x) { return x && typeof x === 'object' && typeof x.tool === 'string'; });
    var used = [], out = [];
    found.forEach(function (a) {
      var s = said.filter(function (x) { return sameTool(x.tool, a.name); })[0];
      if (s) used.push(s);
      if (s && (s.theirs === false || s.connected === true || s.listed === false)) return;
      out.push({ name: a.name, id: a.id, conversations: a.conversations, titles: a.titles || [], job: jobOf(s && s.job) });
    });
    said.forEach(function (s) {
      var name = nameHere(s.tool), n = (Array.isArray(s.conversations) ? s.conversations : []).map(Number).filter(function (k, i, a) { return k > 0 && k === Math.round(k) && a.indexOf(k) === i; });
      if (used.indexOf(s) >= 0 || !name || s.theirs !== true || s.listed !== true || s.connected !== false || !DIRECTORY_ID.test(String(s.id)) || n.length < CONNECT_MIN) return;
      if (have.concat(out.map(function (x) { return x.name; })).some(function (h) { return sameTool(h, name); })) return;
      out.push({ name: name, id: s.id, conversations: n.length, titles: n.sort(function (a, b) { return a - b; }), job: jobOf(s.job) });
    });
    return out.sort(function (a, b) { return b.conversations - a.conversations; });
  }
  function nameHere(x) { var t = String(x || '').replace(/\s+/g, ' ').trim(); return t.length <= 40 && !/[<>\u2014]|:\/\//.test(t) ? t : ''; }
  // What Claude could do in the tool, as the end of a sentence that starts "Claude can". A line that does not fit one is dropped.
  function jobOf(x) {
    var t = String(x || '').replace(/\s+/g, ' ').trim().replace(/^(claude can|it can|can|to)\s+/i, '').replace(/[.\s]+$/, '');
    return t.length >= 8 && t.length <= 100 && /^[a-z]/.test(t) && !/[<>\u2014]|:\/\/|\.\s/.test(t) ? t : '';
  }
  // The retyped requests a skill the person already runs does, by their number: Claude's "covered", where it drafted no skill for the request.
  function coveredOf(result, answer) {
    var R = (result && result.retyped) || [], a = answer || {}, by = {}, arr = function (v) { return Array.isArray(v) ? v : []; };
    arr(a.covered).forEach(function (x) {
      var k = Number(x && x.retyped), skill = x && typeof x.skill === 'string' ? x.skill.trim().slice(0, 80) : '';
      if (k >= 1 && k <= R.length && skill) by[k] = skill;
    });
    arr(a.skills).forEach(function (x) { if (x && typeof x.instructions === 'string' && x.instructions.trim()) delete by[Number(x.retyped)]; });
    return by;
  }
  function grade(result, answer) {
    var g = result && result.grade;
    if (!g) return { cards: [], dims: [], todos: [], top: null, habit: null, best: null, badge: null };
    answer = answer || {};
    var tags = Array.isArray(answer.tags) ? answer.tags : [], session = answer.session && typeof answer.session === 'object' ? answer.session : null;
    var tokens = g.efficiency.usd > 0 && g.model.measured >= 10;
    var src = function (k) { return { label: GRADE_SOURCES[k][0], url: GRADE_SOURCES[k][1] }; };
    var cards = [];
    // One card: its big number and what it counts, one simple chart, and in plain words what to change.
    // The story's screen takes the same number, in fewer words where `big` gives them, and the step as the report words it; a strength gives its own line.
    function card(id, name, title, o) {
      var c = { id: id, dim: DIM_OF[id], name: name, title: title, score: o.score === undefined ? null : o.score, coverage: o.coverage, kind: o.kind,
        hero: { value: o.hero, label: o.label }, finding: o.hero + ' ' + o.label + '.', chart: o.chart, source: o.source, titles: o.titles || [] };
      // The number as a phrase that reads on its own, for a closed row: "6 of 8 coding sessions ran a test" (Michael, 2026-12-22).
      // A hero that is a word, such as On or Off, already has its whole sentence in the label.
      c.say = o.say || (/^\d/.test(o.hero) ? o.hero + ' ' + o.label : o.label);
      // What the check counts, in plain words, and a published figure to set the person's number against, written as a research note
      // that names its source and date. A check with no published figure has no benchmark at all, not advice in its place (Michael, 2026-12-21).
      if (o.what || WHAT[title]) c.what = o.what || WHAT[title];
      if (o.why) c.why = o.why;
      if (o.why && o.whyFrom) c.whyFrom = o.whyFrom;
      if (o.kind === 'strength' && o.line) c.good = o.line;
      // How many ways Claude repeats work for the person, for the badge: on track is not the same as in use.
      if (o.used !== undefined) c.used = o.used;
      // A check that earns no badge: work done in the person's tools is good, and it is not what The Guardian is for.
      if (o.noBadge) c.noBadge = true;
      // Where a finding is: the conversations by what was found in them, named on the person's own page and nowhere else.
      if (o.found) c.found = o.found.filter(function (f) { return f.titles && f.titles.length; });
      if (o.kind === 'change' || o.kind === 'look') {
        // `go` names the tab where the step is done, which the page links to.
        c.next = { text: o.todo, cmd: o.cmd || '', go: o.go || '' };
        c.act = o.act || ACT[title] || String(o.todo || '').split(/(?<=\.) /)[0];
      }
      if (o.kind !== 'none' && o.kind !== 'look' && !o.noStory) c.story = { hero: o.hero, big: (o.big || o.label) + '.', line: o.kind === 'change' ? c.act : o.line || '', art: o.art || storyArt(o.chart) };
      cards.push(c);
      return c;
    }
    // The story draws a share as one long bar, and a weekday strip as its squares.
    function storyArt(ch) {
      if (!ch) return null;
      if (ch.type === 'meter') return { type: 'meter', share: ch.of ? ch.n / ch.of : 0, label: ch.label };
      if (ch.type === 'meters') return { type: 'meter', share: ch.rows[0].of ? ch.rows[0].n / ch.rows[0].of : 0, label: ch.rows[0].label };
      if (ch.strip) return { type: 'strip', filled: ch.strip.filled, label: ch.strip.label };
      if (ch.type === 'bars' && ch.rows.length <= 4) return { type: 'bars', rows: ch.rows.map(function (r) { return { label: r.label, n: r.n, shown: r.shown || num(r.n) + (r.unit || ''), hi: r.role !== 'base' }; }), max: ch.max };
      return null;
    }
    function num(n) { return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ','); }
    function meter(n, of, role, label) { return { type: 'meter', n: n, of: of, role: role, label: label }; }

    // Model choice: each conversation's model against the size of its work, and the thinking level against it too.
    if (tokens) {
      var m = refit(g.model, tags), right = m.measured - m.big - m.small, mSrc = src('model');
      var th = g.thinking || { measured: 0, over: 0, under: 0, overTitles: [], underTitles: [] };
      var thinkOff = th.measured >= 10 ? th.over + th.under : 0, thinkBad = thinkOff >= 3 && thinkOff * 20 >= th.measured;
      var mScore = clamp(100 * right / m.measured - (th.measured ? 40 * thinkOff / th.measured : 0));
      var mm = [{ label: 'Bigger model than needed', n: m.big, of: m.measured, role: m.big ? 'cost' : 'benefit' }];
      if (m.small) mm.push({ label: 'Smaller model than suggested', n: m.small, of: m.measured, role: 'look' });
      if (th.measured >= 10) {
        mm.push({ label: 'Max thinking on a quick ask', n: th.over, of: th.measured, role: th.over ? 'cost' : 'benefit' });
        if (th.under) mm.push({ label: 'Low thinking on a long build', n: th.under, of: th.measured, role: 'look' });
      }
      var mChart = { type: 'meters', rows: mm };
      var mWhy = 'Opus, the largest model, carries 51% of paid Claude.ai usage (February 2026).', mFrom = src('indexMar');
      var thinkTodo = th.over >= th.under ? 'For quick asks, also turn thinking down: type /effort and pick Medium.' : 'For long builds, also turn thinking up: type /effort and pick High.';
      if (m.big >= 3 && m.big >= m.small && m.big * 20 >= m.measured) {
        card('model', 'Model choice', 'Model and thinking fit', { score: mScore, coverage: 'measured', kind: 'change', titles: m.bigTitles, source: src('switchModel'),
          hero: num(m.big), label: 'conversations on a bigger model than needed', chart: mChart, why: mWhy, whyFrom: mFrom,
          todo: 'Use Sonnet for quick questions and small edits, and save ' + modelWords(m.bigModel).replace(/ [\d.]+$/, '') + ' for big jobs. Type /model sonnet before a quick one.' + (thinkBad ? ' ' + thinkTodo : ''),
          cmd: '/model sonnet', act: 'Switch to Sonnet for quick asks.', art: { type: 'meter', share: m.big / m.measured, label: num(m.big) + ' of ' + num(m.measured) + ' conversations' } });
      } else if (m.small >= 3) {
        card('model', 'Model choice', 'Model and thinking fit', { score: mScore, coverage: 'measured', kind: 'change', titles: m.smallTitles, source: src('switchModel'),
          hero: num(m.small), label: 'long builds on a smaller model than suggested', chart: mChart, why: mWhy, whyFrom: mFrom,
          todo: 'Use Opus for long builds with many steps. Type /model opus before you start one.' + (thinkBad ? ' ' + thinkTodo : ''), cmd: '/model opus', act: 'Switch to Opus for long builds.',
          art: { type: 'meter', share: m.small / m.measured, label: num(m.small) + ' of ' + num(m.measured) + ' conversations' } });
      } else if (thinkBad) {
        var over = th.over >= th.under;
        card('model', 'Model choice', 'Model and thinking fit', { score: mScore, coverage: 'measured', kind: 'change', titles: over ? th.overTitles : th.underTitles, source: src('effort'),
          hero: num(over ? th.over : th.under), label: over ? 'quick asks ran at Max or Extra high thinking' : 'long builds ran at Low thinking', chart: mChart,
          todo: over ? 'Turn thinking down for quick asks: type /effort and pick Medium. Save Max for hard problems.' : 'Turn thinking up for long builds: type /effort and pick High before you start.',
          cmd: '/effort', act: over ? 'Turn thinking down for quick asks.' : 'Turn thinking up for long builds.', art: { type: 'meter', share: (over ? th.over : th.under) / th.measured, label: 'Of ' + num(th.measured) + ' conversations' } });
      } else {
        card('model', 'Model choice', 'Model and thinking fit', { score: mScore, coverage: 'measured', kind: 'strength', source: mSrc,
          hero: pct(right, m.measured) + '%', label: 'on the right size of model', chart: mChart,
          line: 'Right model, every time.', why: mWhy, whyFrom: mFrom, art: { type: 'meter', share: right / m.measured, label: num(right) + ' of ' + num(m.measured) + ' conversations' } });
      }
    } else {
      // A chat's history has no model: Claude's own tags say how much of the work was quick.
      var tagged = 0, quick = 0;
      tags.forEach(function (t) { if (t && COMPLEXITY.indexOf(t.complexity) >= 0) { tagged += 1; if (t.complexity === 'Simple' || t.complexity === 'Medium') quick += 1; } });
      if (tagged >= 10) {
        var fam = session ? familyOf('claude-' + String(session.model || '').toLowerCase().replace(/^claude\s+/, '').replace(/\s+/g, '-').replace(/\./g, '-')) : 0;
        var share = pct(quick, tagged);
        card('model', 'Model choice', 'Quick chats', { coverage: 'judged', kind: fam >= 3 && share >= 60 ? 'change' : 'none', source: src('model'),
          hero: share + '%', label: 'of your chats were quick questions', chart: meter(quick, tagged, 'people', num(quick) + ' of ' + num(tagged) + ' chats'),
          todo: 'Pick Sonnet in the model menu for quick questions, and save Opus for long, hard work.' });
      }
    }

    // Token burn: what Claude re-read in long sessions never compacted, or how long chats run.
    var e = g.efficiency;
    if (tokens && e.tokens > 0) {
      var tshare = e.rereadTokens / e.tokens, tp = Math.round(100 * tshare), eSrc = src('costs'), longAll = e.longUncompacted + e.longCompacted;
      var eWhy = '';
      if (tshare >= 0.15 && e.longUncompacted >= 1) {
        card('efficiency', 'Token burn', 'Re-reading long sessions', { score: clamp(100 * (1 - 1.25 * tshare)), coverage: 'measured', kind: 'change', titles: e.titles, source: eSrc,
          // Said as the person's own conversation read again: "re-reading" alone left them asking what was re-read (Michael, 2026-12-21).
          hero: tp + '%', label: 'of what Claude read was your own conversation, read again',
          chart: meter(tp, 100, 'cost', 'In ' + plural(e.longUncompacted, 'long session', 'long sessions') + ' never compacted'),
          why: eWhy, todo: 'Type /clear for unrelated work, /compact to keep going.', cmd: '/clear' });
      } else {
        card('efficiency', 'Token burn', 'Re-reading long sessions', { score: clamp(100 * (1 - 1.25 * tshare)), coverage: 'measured', kind: 'strength', source: eSrc,
          hero: tp + '%', label: 'of what Claude read was your own conversation, read again', chart: meter(tp, 100, 'benefit', 'The rest went to new work'),
          line: 'Your long sessions stay lean.', why: eWhy });
      }
    } else if (e.chats >= 10) {
      var lshare = e.longChats / e.chats;
      card('efficiency', 'Token burn', 'Long chats', { score: clamp(100 * (1 - 3 * lshare)), coverage: 'measured', source: src('limits'),
        kind: e.longChats >= 3 && lshare >= 0.05 ? 'change' : 'strength', titles: e.longChatTitles,
        hero: num(e.longChats), label: 'chats ran past 20 of your messages', chart: meter(e.longChats, e.chats, e.longChats >= 3 && lshare >= 0.05 ? 'cost' : 'benefit', 'Of ' + num(e.chats) + ' chats'),
        todo: 'Start a new chat when you change topics. A long chat uses up your limit faster, because Claude re-reads all of it each time.',
        line: 'Short, sharp chats. Your plan goes further.' });
    }

    // Keeping current: models of the last 30 days by status, and habits Claude no longer needs.
    var cur = g.current, habitN = cur.shout + cur.think + cur.nudge;
    var habitWord = cur.shout >= cur.think && cur.shout >= cur.nudge ? 'shout' : cur.think >= cur.nudge ? 'think' : 'nudge';
    var habitTodo = { shout: ['Write rules in plain sentences, not CAPITALS. Claude follows them just as well.', ''],
      think: ['Stop typing “think hard.” Type /effort to set how hard Claude thinks.', '/effort'],
      nudge: ['Stop telling Claude to keep going. Tell it how to check the work instead, such as “run the tests until they pass.”', ''] }[habitWord];
    var HABIT_WHY = '';
    var habitTiles = [{ value: String(cur.shout), label: 'CAPITALS', state: cur.shout ? 'gap' : 'on' }, { value: String(cur.think), label: '“think hard”', state: cur.think ? 'gap' : 'on' },
      { value: String(cur.nudge), label: '“keep going”', state: cur.nudge ? 'gap' : 'on' }];
    // Models you use (Efficiency): the last 30 days' replies by model status.
    if (cur.recent.length) {
      var total = 0, old = cur.recent.filter(function (x) { total += x.replies; return x.status !== 'current'; });
      var oldReplies = old.reduce(function (t, x) { return t + x.replies; }, 0), cScore = clamp(100 - 60 * oldReplies / total);
      if (old.length) {
        var o = old.sort(function (a, b) { return b.replies - a.replies; })[0];
        card('current', 'Keeping current', 'Models you use', { score: cScore, coverage: 'measured', kind: 'change', source: src('deprecations'),
          hero: num(o.replies), label: 'replies this month came from ' + modelWords(o.model) + ', now ' + o.status,
          chart: meter(oldReplies, total, 'cost', num(oldReplies) + ' of ' + num(total) + ' replies this month'),
          todo: o.to ? 'Switch to ' + modelWords(o.to) + '. Type /model ' + o.to.replace(/^claude-/, '') + '.' : 'Switch to a current model in the model menu.',
          cmd: o.to ? '/model ' + o.to.replace(/^claude-/, '') : '' });
      } else {
        card('current', 'Keeping current', 'Models you use', { score: cScore, coverage: 'measured', kind: 'strength', source: src('deprecations'),
          hero: '100%', label: 'of replies from current models', chart: meter(total, total, 'benefit', num(total) + ' replies this month'),
          line: 'All current models. Nice.', why: '' });
      }
    } else {
      card('current', 'Keeping current', 'Models you use', { coverage: 'none', kind: 'none', source: src('deprecations'),
        hero: '?', label: "Chat history doesn't say which model replied", chart: null });
    }
    // Old prompting habits (Sophistication): how a person writes to Claude, its own check (Michael, 2026-12-18).
    var habitChats = !cur.recent.length, habitOn = habitN >= 3;
    if (cur.checked >= 10 || habitOn) {
      card('prompting', 'Prompting', 'Old prompting habits', { score: clamp(100 - 5 * habitN), coverage: 'measured', kind: habitOn ? 'change' : 'strength', titles: habitOn ? cur[habitWord + 'Titles'] : [], source: src('practices'),
        hero: num(habitN), label: (habitChats ? 'chats' : 'conversations') + ' use prompting habits Claude no longer needs', chart: { type: 'tiles', tiles: habitTiles },
        todo: habitTodo[0], cmd: habitTodo[1], line: 'You write to Claude like a pro.',
        why: HABIT_WHY });
    }

    // Sophistication: one-shot orders, tests in coding sessions, and how big tasks start, each its own check (Michael, 2026-12-18).
    var h = g.habits, pat = {}, patN = 0;
    tags.forEach(function (t) { if (t && PATTERNS.indexOf(t.pattern) >= 0) { pat[t.pattern] = (pat[t.pattern] || 0) + 1; patN += 1; } });
    var dShare = patN >= 10 ? (pat.Directive || 0) / patN : null, dp = dShare === null ? 0 : Math.round(100 * dShare);
    // A person who works mostly in Claude Code is judged against Claude Code's share, everyone else against Claude.ai's.
    var inCode = !!(result.sources && result.sources.code) && !(g.start && g.start.app === 'cowork'), dBase = inCode ? DIRECTIVE_CODE : DIRECTIVE_SHARE;
    var dWhere = inCode ? Math.round(100 * DIRECTIVE_CODE) + '% on Claude Code' : Math.round(100 * DIRECTIVE_SHARE) + '% on Claude.ai';
    var tWhy = '';
    var bWhy = '';
    var dWhy = '32% of Claude.ai conversations are one-shot orders, and 43.8% on Claude Code (2025).';
    if (dShare !== null) {
      // More than ten points over the typical share is a change.
      var dBad = dShare > dBase + 0.1;
      var versus = { type: 'scale', you: dp, role: dBad ? 'cost' : 'benefit', unit: 'Share of conversations that are one-shot orders',
        marks: [{ label: 'Claude.ai', n: Math.round(100 * DIRECTIVE_SHARE) }, { label: 'Claude Code', n: Math.round(100 * DIRECTIVE_CODE) }] };
      var versusArt = { type: 'bars', max: 100, rows: [{ label: 'You', n: dp, shown: dp + '%', hi: true }, { label: inCode ? 'Claude Code' : 'Claude.ai', n: Math.round(100 * dBase), shown: Math.round(100 * dBase) + '%', hi: false }] };
      card('habits', 'Working habits', 'One-shot orders', { score: clamp(100 - Math.max(0, Math.round(100 * (dShare - dBase)))), coverage: 'judged', kind: dBad ? 'change' : 'strength', source: src('index'),
        hero: dp + '%', label: 'one-shot orders, against ' + dWhere, chart: versus, art: versusArt, why: dWhy, whyFrom: src('index'),
        todo: 'On big tasks, ask Claude for a plan first.',
        line: dShare <= dBase ? 'You work with Claude like a seasoned user.' : 'Right in line with most people.' });
    }
    if (h.coding >= 3) {
      var ran = h.coding - h.untested, tBad = h.untested * 10 >= h.coding * 3;
      card('tests', 'Tests', 'Tests in coding sessions', { score: clamp(100 - Math.round(100 * h.untested / h.coding)), coverage: 'measured', kind: tBad ? 'change' : 'strength', titles: tBad ? h.untestedTitles : [], source: src('practices'),
        hero: tBad ? h.untested + ' of ' + h.coding : ran + ' of ' + h.coding, label: tBad ? 'coding sessions never ran a test' : 'coding sessions ran a test',
        chart: tBad ? meter(h.untested, h.coding, 'cost', 'Coding sessions with no test run') : meter(ran, h.coding, 'benefit', 'Coding sessions with a test run'), why: tWhy,
        todo: 'Ask Claude to run your tests before it calls the work done.',
        line: 'Claude tests its work. Great habit.' });
    }
    if (h.complex >= 5) {
      var bBad = h.short * 8 >= h.complex * 3;
      card('opening', 'Clear asks', 'How big tasks start', { score: clamp(100 - Math.round(100 * h.short / h.complex)), coverage: 'measured', kind: bBad ? 'change' : 'strength', titles: bBad ? h.shortTitles : [], source: src('practices'),
        hero: bBad ? num(h.short) : num(h.complex - h.short) + ' of ' + num(h.complex), label: bBad ? 'big tasks started with under ' + SHORT_OPENING + ' words' : 'big tasks started with a clear ask',
        chart: bBad ? meter(h.short, h.complex, 'cost', 'Of ' + num(h.complex) + ' big tasks') : meter(h.complex - h.short, h.complex, 'benefit', 'Big tasks with a clear first message'), why: bWhy,
        todo: 'Open with the goal, the files, and how to check the result.',
        line: 'Your big asks start clear.' });
    }

    // Tools to connect (Reuse): the tool the person brings to Claude by hand most, and the others in its chart (Michael, 2026-12-22).
    // It names a tool the person uses, so it is never the story's one thing to change, which Share could show to someone else.
    var add = toConnect(result, answer), one = add[0];
    if (one) {
      card('connect', 'Connect', 'Tools to connect', { score: clamp(100 - 4 * Math.min(12, one.conversations)), coverage: 'measured', kind: 'change', noStory: true, titles: one.titles,
        source: { label: 'Add ' + one.name + ' in Claude', url: DIRECTORY + one.id },
        hero: num(one.conversations), label: 'conversations where you brought ' + one.name + ' to Claude by hand',
        chart: { type: 'bars', unit: 'Conversations you brought each one to', rows: add.slice(0, 4).map(function (x) { return { label: x.name, n: x.conversations, role: 'cost' }; }) },
        act: 'Connect ' + one.name + ' to Claude.', say: 'You brought ' + one.name + ' to Claude by hand in ' + num(one.conversations) + ' conversations.',
        todo: 'Claude can ' + (one.job || 'open ' + one.name + ' itself once it is connected') + '. Add it from Claude\'s plugins menu.' });
    }
    // Features in reach: what the person uses, and the feature that would take over work they do by hand.
    var f = g.features, emails = tags.filter(function (t) { return t && t.output === 'Email'; }).length;
    var history = result.sources && (result.sources.code || result.sources.cowork);
    if (history) {
      // Reuse: skills, scheduled tasks and connectors, and the one that would take over work done by hand.
      var gaps = [], wk = f.weekly[0], notes = tags.filter(function (t) { return t && t.output === 'Meeting notes'; }).length, kinds = f.kinds || [];
      var code = !!result.sources.code;
      var tiles = [{ value: String(f.skillsUsed), label: 'Skills', state: f.skillsUsed ? 'on' : 'off', k: 'skills' },
        { value: String(f.scheduled), label: 'Scheduled tasks', state: f.scheduled ? 'on' : 'off', k: 'scheduled' },
        { value: String(f.connectors), label: 'Connectors', state: f.connectors ? 'on' : 'off', k: 'connectors' }];
      var gap = function (k) { gaps.push(k); tiles.forEach(function (t) { if (t.k === ({ email: 'connectors', meetings: 'connectors' }[k] || k)) t.state = 'gap'; }); };
      if (wk) gap('scheduled');
      // A kind that is connected and never called is no gap, and one the check above already names is not named twice.
      var held = f.connected || kinds, names = function (re) { return add.some(function (x) { return re.test(x.name); }); };
      if (emails >= 3 && held.indexOf('email') < 0 && !names(/^(Gmail|Microsoft 365)$/)) gap('email');
      if (notes >= 3 && held.indexOf('meetings') < 0 && !names(/^(Granola|Fireflies|Gong|Zoom)$/)) gap('meetings');
      if (!f.skillsUsed && answer.skills && answer.skills.length) gap('skills');
      var fScore = clamp(100 - 25 * gaps.length), chart = { type: 'tiles', tiles: tiles, unit: kinds.length ? 'Connected: ' + kinds.join(', ') : '' };
      var F = function (o) { o.score = o.kind === 'none' ? null : fScore; o.coverage = 'measured'; o.used = (f.skillsUsed ? 1 : 0) + (f.scheduled ? 1 : 0) + (f.connectors ? 1 : 0);
        card('features', 'Repeat work', 'Repeat work Claude does for you', o); };
      if (gaps[0] === 'scheduled') {
        F({ kind: 'change', titles: wk.titles, source: src('scheduled'), hero: num(wk.times), label: wk.weekday + 's you asked for “' + wk.shown + '” by hand',
          todo: 'Ask Claude in Cowork to do it every ' + wk.weekday + '.', act: 'Schedule “' + wk.shown + '” to run every ' + wk.weekday + '.',
          art: { type: 'strip', filled: Math.min(12, wk.times), label: wk.weekday + 's you typed it' } });
      } else if (gaps[0] === 'email') {
        F({ kind: 'change', source: src('addConnector'), hero: num(emails), label: 'emails written with no email connector',
          todo: 'Connect your email from Claude\'s plugins menu.' });
      } else if (gaps[0] === 'meetings') {
        F({ kind: 'change', source: src('addConnector'), hero: num(notes), label: 'sets of meeting notes written with no meeting-notes connector',
          todo: 'Connect your meeting notes app from Claude\'s plugins menu.' });
      } else if (gaps[0] === 'skills') {
        F({ kind: 'change', source: src('skills'), hero: '0', label: 'skills in use', todo: 'Save a draft from Skills to make.', go: 'skills' });
      } else if (!tiles.some(function (t) { return t.state === 'on'; })) {
        // Nothing in use, and nothing found that one of them would take over: no strength, and no fault either.
        F({ kind: 'none', source: src('skills'), hero: '0', label: 'skills, scheduled tasks or connectors found in this read' });
      } else {
        F({ kind: 'strength', source: src('skills'), hero: tiles.filter(function (t) { return t.state === 'on'; }).length + ' of ' + tiles.length, label: 'ways in use', line: 'Claude handles your repeat work.',
          why: '' });
      }
      // Sophistication: in Claude Code, big coding tasks planned first and web changes checked in a browser.
      var planOn = f.bigCoding >= 5, webOn = f.webConvs >= 5;
      if (code && (planOn || webOn)) {
        var planGap = planOn && f.unplanned * 10 >= f.bigCoding * 8, webGap = webOn && f.webChecked * 2 < f.webConvs;
        var sRows = [];
        if (planOn) sRows.push({ label: 'Big coding tasks planned first', n: f.bigCoding - f.unplanned, of: f.bigCoding, role: planGap ? 'cost' : 'benefit' });
        if (webOn) sRows.push({ label: 'Web changes checked in a browser', n: f.webChecked, of: f.webConvs, role: webGap ? 'cost' : 'benefit' });
        var sWhy = '';
        var S = function (o) { o.why = sWhy; o.score = clamp(100 - 35 * ((planGap ? 1 : 0) + (webGap ? 1 : 0))); o.coverage = 'measured'; o.source = o.source || src('practices'); o.chart = { type: 'meters', rows: sRows };
          card('setup', 'Setup for big work', 'Plan mode and browser checks', o); };
        if (planGap) {
          S({ kind: 'change', source: src('planMode'), titles: f.unplannedTitles, hero: f.unplanned + ' of ' + f.bigCoding, label: 'big coding tasks started without plan mode',
            todo: 'Press Shift+Tab twice before a big coding task.', act: 'Press Shift+Tab twice to plan big coding tasks.',
            art: { type: 'meter', share: f.unplanned / f.bigCoding, label: 'Big coding tasks with no plan first' } });
        } else if (webGap) {
          S({ kind: 'change', titles: f.uncheckedTitles, hero: (f.webConvs - f.webChecked) + ' of ' + f.webConvs, label: 'web page changes Claude never checked in a browser',
            todo: 'Ask Claude to open the page it changed and check it.', act: 'Have Claude check web changes in a browser.',
            art: { type: 'meter', share: (f.webConvs - f.webChecked) / f.webConvs, label: 'Web page changes left unchecked' } });
        } else {
          var r0 = sRows[0];
          S({ kind: 'strength', hero: pct(r0.n, r0.of) + '%', label: planOn ? 'of big coding tasks started with a plan' : 'of web changes checked in a browser',
            line: 'Claude plans, then checks. Textbook.' });
        }
      }
    } else if (session) {
      var conn = Math.max(0, Math.round(Number(session.connectors) || 0)), sk = Math.max(0, Math.round(Number(session.skills) || 0));
      var sChart = { type: 'tiles', tiles: [
        { value: session.memory ? 'On' : 'Off', label: 'Memory', state: session.memory ? 'on' : 'gap' },
        { value: session.web_search ? 'On' : 'Off', label: 'Web search', state: session.web_search ? 'on' : 'off' },
        { value: String(conn), label: 'Connectors', state: conn ? 'on' : (emails >= 3 ? 'gap' : 'off') },
        { value: String(sk), label: 'Skills', state: sk ? 'on' : 'off' }] };
      var sScore = clamp(100 - 30 * ((session.memory ? 0 : 1) + (!conn && emails >= 3 ? 1 : 0)));
      // These are what the Claude answering could use, its built-in skills among them, and chat history shows none of them at work: `used` is 0.
      if (!session.memory) {
        card('features', 'Features in reach', 'Claude features turned on', { score: sScore, coverage: 'session', used: 0, kind: 'change', source: src('turnOnMemory'),
          hero: 'Off', label: 'Memory is off, so every chat starts from zero', chart: sChart,
          todo: 'Turn on memory under Settings. Claude then remembers your work between chats.' });
      } else if (!conn && emails >= 3) {
        card('features', 'Features in reach', 'Claude features turned on', { score: sScore, coverage: 'session', used: 0, kind: 'change', source: src('addConnector'),
          hero: num(emails), label: 'emails written with no mail connector', chart: sChart,
          todo: 'Connect your email from Claude\'s plugins menu.' });
      } else {
        card('features', 'Features in reach', 'Claude features turned on', { score: sScore, coverage: 'session', used: 0, kind: 'strength', source: src('memory'),
          hero: 'On', label: 'Memory is on, so Claude remembers your work', chart: sChart, line: 'Claude remembers your work.' });
      }
    }

    // Session start is not a check: Anthropic publishes no typical figure for it, and the first reply's input mixes in the first message (Michael, 2026-12-18).
    // Tool calls turned down are no longer a check (Michael, 2026-12-18); `grade`'s `permissions` is still counted.
    // Saved skills that never ran: only when the read holds the person's skills folder.
    var sv = g.savedSkills;
    if (sv && sv.read && sv.saved >= 1) {
      var sBad = sv.idle >= 1 && (sv.idle >= 2 || sv.idle * 4 >= sv.saved);
      card('savedskills', 'Saved skills', 'Saved skills in use', { score: clamp(100 - 60 * sv.idle / sv.saved), coverage: 'measured', kind: sBad ? 'change' : 'strength', source: src('codeSkills'),
        hero: sBad ? sv.idle + ' of ' + sv.saved : (sv.saved - sv.idle) + ' of ' + sv.saved, label: sBad ? 'saved skills never ran' : 'saved skills ran',
        chart: sv.list && sv.list.length ? { type: 'bars', unit: 'Times each saved skill ran', rows: sv.list.map(function (x) {
            return { label: x.name, n: x.runs, role: x.runs ? 'benefit' : 'cost', shown: x.runs ? plural(x.runs, 'time', 'times') : 'Never' }; }) }
          : { type: 'tiles', tiles: sv.idleNames.map(function (n) { return { value: '0', label: n, state: 'gap' }; }).concat(sv.saved - sv.idle ? [{ value: String(sv.saved - sv.idle), label: 'Ran', state: 'on' }] : []) },
        todo: 'Open each one and rewrite its description to say when to use it, so Claude picks it up. Delete the ones you no longer need.',
        line: 'Your skills earn their keep.', why: '' });
    }

    // Requests retyped (Reuse): the same request typed from scratch in several conversations, each one a skill to make (Michael, 2026-12-18).
    // One the person already has a skill for is no skill to make, so it is left out here as it is on Skills to make (Michael, 2026-12-22).
    var rtAll = result.retyped, rtHave = coveredOf(result, answer), rt = Array.isArray(rtAll) ? rtAll.filter(function (x, i) { return !rtHave[i + 1]; }) : rtAll;
    if (Array.isArray(rt) && result.sources && (result.sources.code || result.sources.cowork) && g.habits.conversations >= 10) {
      var rtN = rt.reduce(function (t, x) { return t + x.conversations; }, 0), rtBad = rt.length >= 1;
      card('retyped', 'Retyped', 'Requests you retype', { score: clamp(100 - 15 * rt.length), coverage: 'measured', kind: rtBad ? 'change' : 'strength', source: src('skills'),
        titles: rtBad ? Array.from(new Set([].concat.apply([], rt.map(function (x) { return x.titles || []; })))).sort(function (p, q) { return p - q; }) : [],
        act: rt.length === 1 ? 'Save the request you retype as a skill.' : '',
        hero: String(rt.length || rtAll.length), label: !rt.length && rtAll.length ? (rtAll.length === 1 ? 'request you retype, with a skill for it already' : 'requests you retype, each with a skill already')
          : rt.length === 1 ? 'request you typed from scratch in ' + rtN + ' conversations' : 'requests you typed from scratch, in ' + rtN + ' conversations',
        chart: rtBad ? { type: 'bars', unit: 'Conversations you typed each one in', rows: rt.slice(0, 4).map(function (x) {
          var t = String(x.shown || ''); return { label: t.length > 38 ? t.slice(0, 37) + '…' : t, n: x.conversations, role: 'cost' }; }) } : null,
        todo: rt.length === 1 ? 'Save it from Skills to make.' : 'Save the first one from Skills to make.', go: 'skills',
        line: f.skillsUsed ? 'You save what you repeat.' : 'You rarely retype a request.' });
    }
    // Adoption: the workdays of the last 30 days the person worked with Claude, from the days the read holds.
    var bd = result.byDay || {}, sp = result.span;
    if (sp && sp.to) {
      var end = parseDay(sp.to), from = sp.from ? parseDay(sp.from) : end, wd = 0, on = 0;
      for (var dd = plusDays(end, -29); dd <= end; dd = plusDays(dd, 1)) {
        if (dd < from || dd.getDay() === 0 || dd.getDay() === 6) continue;
        wd += 1;
        if (bd[keyDay(dd)] > 0) on += 1;
      }
      if (wd >= 10) {
        var aBad = on * 2 < wd, aShare = on / wd;
        // Gallup, August 2026: 16% of US employees use AI daily in their role, 32% a few times a week or more.
        var aWhy = '16% of US employees use AI daily. 32% use it a few times a week or more (August 2026).';
        card('adoption', 'Adoption', 'Workdays with Claude', { score: clamp(100 * on / (0.8 * wd)), coverage: 'measured', kind: aBad ? 'change' : 'strength', source: src('gallup'),
          hero: on + ' of ' + wd, label: 'workdays with Claude, last 30 days',
          // Gallup's spread of US workers by how often they use AI at work, with the person in their band.
          chart: { type: 'bands', unit: 'How often US workers use AI at work (Gallup, August 2026)', role: aBad ? 'cost' : 'benefit',
            bands: [{ label: 'Every day', n: 16 }, { label: 'A few times a week', n: 16 }, { label: 'Less often, or never', n: 68 }],
            you: aShare >= 0.8 ? 0 : aShare >= 0.4 ? 1 : 2, youLabel: 'You: Claude on ' + on + ' of ' + wd + ' workdays' },
          art: { type: 'meter', share: on / wd, label: 'Workdays with Claude, last 30 days' },
          todo: 'Pick one task you do every day, such as your inbox or your notes, and start it in Claude each morning.',
          line: 'Claude is in ' + (on * 2 > wd ? 'most' : 'half') + ' of your workdays.', why: aWhy, whyFrom: src('gallup') });
      }
      // Trend: conversations in the last 30 days against the 30 before, when the read holds both (Michael, 2026-12-18).
      if (from <= plusDays(end, -59)) {
        var last = 0, prior = 0;
        for (var td = plusDays(end, -59); td <= end; td = plusDays(td, 1)) { var nd = bd[keyDay(td)] || 0; if (td > plusDays(end, -30)) last += nd; else prior += nd; }
        if (last + prior >= 20 && prior > 0) {
          var chg = Math.round(100 * (last - prior) / prior), tBad2 = chg <= -25;
          card('trend', 'Trend', 'Your use over time', { score: clamp(100 + chg), coverage: 'measured', kind: tBad2 ? 'change' : 'strength', source: null,
            hero: Math.abs(chg) < 10 ? 'Steady' : (chg > 0 ? 'Up ' : 'Down ') + Math.abs(chg) + '%', label: 'conversations, against the 30 days before',
        say: Math.abs(chg) < 10 ? 'About as many conversations as the 30 days before' : 'Conversations ' + (chg > 0 ? 'up ' : 'down ') + Math.abs(chg) + '% on the 30 days before',
            chart: { type: 'bars', unit: 'Conversations with Claude', rows: [{ label: 'Last 30 days', n: last, role: tBad2 ? 'cost' : 'benefit' }, { label: '30 days before', n: prior, role: 'base' }] },
            why: 'US employees using AI a few times a week or more rose from 28% to 32% in 2026.', whyFrom: src('gallupTrend'),
            todo: 'Look in What you work on for work you used to bring to Claude, and pick one piece back up this week.',
            line: chg >= 10 ? 'More Claude than last month. Keep it up.' : 'Steady use, month after month.' });
        }
      }
    }
    // Range of work: how many kinds of work Claude made for the person, from its own tags (Michael, 2026-12-18).
    var made = {}, madeN = 0;
    tags.forEach(function (t) { if (t && OUTPUTS.indexOf(t.output) >= 0 && t.output !== 'Other') { made[t.output] = (made[t.output] || 0) + 1; madeN += 1; } });
    if (madeN >= 10) {
      var kindsMade = Object.keys(made).filter(function (k) { return made[k] >= 2; }).sort(function (p, q) { return made[q] - made[p]; }), rBad = kindsMade.length <= 2;
      card('range', 'Range', 'Kinds of work you bring to Claude', { score: clamp(25 * kindsMade.length), coverage: 'judged', kind: rBad ? 'change' : 'strength', source: src('index'),
        hero: String(kindsMade.length), label: (kindsMade.length === 1 ? 'kind' : 'kinds') + ' of work, twice or more',
        chart: { type: 'bars', unit: 'Conversations, by what Claude made', rows: kindsMade.slice(0, 6).map(function (k) { return { label: k, n: made[k], role: 'people' }; }) },
        why: 'Claude use is broadening: the top 10 tasks fell from 24% to 19% of Claude.ai traffic.', whyFrom: src('indexMar'),
        todo: 'Try Claude on one more kind of work you do each week, such as an email, meeting notes or a plan.',
        line: 'You bring Claude all sorts of work.' });
    }
    // Governance: the work Claude does in the person's own tools, counted from its calls, like every other check.
    // Claude finishing work there is the good outcome, never something to slow down: the card once said to make it ask first
    // (Michael, 2026-12-22: encourage people to go faster). So the step is the tool Claude opens and only looks things up in.
    var gv = g.governance && g.governance.connectors || [];
    if (gv.length) {
      // What Claude can finish in each kind of tool: the order, then the same thing asked for in a message. Meeting notes are only read.
      var FINISH = { email: ['draft your replies', 'draft the reply'], calendar: ['book your meetings', 'book the meeting'], chat: ['post your updates', 'post the update'],
        CRM: ['update your records', 'update the record'], store: ['make your changes', 'make the change'], docs: ['save your finished docs', 'save the finished doc'] };
      var gRows = gv.slice().sort(function (p, q) { return q.writes - p.writes || q.convs - p.convs; });
      var active = gRows.filter(function (x) { return x.writes; }), didN = active.reduce(function (t, x) { return t + x.writes; }, 0);
      // One look is not a habit, so a tool counts as only read from three conversations on.
      var onlyRead = gRows.filter(function (x) { return !x.writes && FINISH[x.kind] && x.convs >= 3; }), nextTool = onlyRead[0];
      var inTools = active.length > 3 ? num(active.length) + ' of your tools' : listWords(active.map(function (x) { return x.name; }));
      var did = { hero: num(didN), label: (didN === 1 ? 'thing' : 'things') + ' Claude did for you in ' + inTools };
      var G = function (o) { o.coverage = 'measured'; o.noBadge = true; o.source = src('connectors');
        o.chart = { type: 'connectors', rows: gRows.map(function (x) { return { name: x.name, kind: x.kind, convs: x.convs, reads: x.reads, writes: x.writes }; }) };
        card('governance', 'Your tools', 'Work Claude does in your tools', o); };
      if (nextTool) {
        G({ kind: 'look', score: clamp(100 * active.length / (active.length + onlyRead.length)),
          hero: didN ? did.hero : num(nextTool.convs), label: didN ? did.label : 'conversations where Claude only looked things up in ' + nextTool.name,
          act: 'Have Claude ' + FINISH[nextTool.kind][0] + ' in ' + nextTool.name + '.',
          todo: 'When Claude checks ' + nextTool.name + ', ask it to ' + FINISH[nextTool.kind][1] + ' too.' });
      } else if (didN) {
        G({ kind: 'strength', score: 100, hero: did.hero, label: did.label, line: 'Claude finishes work in your tools, so you don’t copy it over.' });
      } else {
        var looks = gv.reduce(function (t, x) { return t + x.reads; }, 0);
        G({ kind: 'strength', score: 100, hero: num(looks), label: (looks === 1 ? 'time' : 'times') + ' Claude looked something up in your tools for you',
          line: 'Claude opens your tools itself, so you don’t paste from them.' });
      }
    }

    // Secrets and personal data in the person's own messages: counted on their computer, by kind, and never kept.
    var se = g.sensitive;
    if (se && se.typed >= 10) {
      var seN = se.secret + se.id + se.card, seBad = seN > 0;
      var seDo = [];
      if (se.secret) seDo.push('Rotate any key or password you pasted.');
      if (se.id || se.card) seDo.push('Give only the last four digits of IDs and cards.');
      card('sensitive', 'Sensitive data', 'Secrets and IDs in your messages', { score: clamp(100 - 100 * 10 * seN / se.typed), coverage: 'measured', kind: seBad ? 'change' : 'strength',
        titles: se.titles, source: src(se.secret ? 'keys' : 'harmonic'), hero: num(seN), label: seBad ? (seN === 1 ? 'conversation' : 'conversations') + ' where you sent a key, a password or an ID number' : 'keys, passwords or ID numbers in your messages',
        big: (seN === 1 ? 'conversation' : 'conversations') + ' with a key, password or ID in it',
        art: seBad ? { type: 'dots', lit: seN, of: se.typed, label: 'Out of ' + plural(se.typed, 'conversation', 'conversations') + ' checked' } : null,
        todo: seDo.join(' '),
        act: se.secret ? 'Change the keys and passwords you pasted.' : 'Leave ID and card numbers out of your messages.',
        found: [{ label: 'Keys and passwords', titles: se.secretTitles || [] }, { label: 'ID numbers', titles: se.idTitles || [] }, { label: 'Card numbers', titles: se.cardTitles || [] }],
        line: 'No secrets in your messages. Well done.',
        why: '4.37% of 1 million employee prompts to AI tools held sensitive data (2025).', whyFrom: src('harmonic') });
    }
    // Risky actions in Claude Code: commands that can lose work, and secret files Claude opened.
    var rk = g.risky;
    if (rk && result.sources.code && rk.code >= 10) {
      var rkN = rk.any || rk.titles.length, rkBad = rk.files >= 1 || rk.destructive >= 2;
      var rkDo = [];
      if (rk.files) rkDo.push('Deny Read(./.env) in .claude/settings.json.');
      if (rk.destructive >= 2) rkDo.push('Keep the prompt on for git push, reset and rm.');
      card('risky', 'Risky actions', 'Risky actions in Claude Code', { score: clamp(100 - 100 * 4 * rkN / rk.code), coverage: 'measured', kind: rkBad ? 'change' : 'strength', titles: rk.titles,
        source: src(rk.files ? 'denyRead' : rkBad ? 'permissions' : 'security'), hero: rkBad ? num(rkN) : num(rkN) + ' of ' + num(rk.code),
        label: rkBad ? 'Claude Code ' + (rkN === 1 ? 'session' : 'sessions') + ' with a risky action' : 'Claude Code sessions had a risky action',
        chart: { type: 'meters', rows: [{ label: 'Secret files Claude opened', n: rk.files, of: rk.code, role: rk.files ? 'cost' : 'benefit' },
          { label: 'Commands that can lose work', n: rk.destructive, of: rk.code, role: rk.destructive >= 2 ? 'cost' : 'benefit' }] },
        todo: rkDo.slice(0, 2).join(' '), cmd: rk.files ? '' : '/permissions', line: 'Claude Code stays in its lane.',
        act: rk.files ? 'Block Claude from reading .env and key files.' : 'Keep the prompt on for git push, reset and rm.',
        found: [{ label: 'Secret files Claude opened', titles: rk.fileTitles || [] }, { label: 'Commands that can lose work', titles: rk.destructiveTitles || [] }],
        why: '6.3% of hand-approved Claude Code sessions held an unrequested harmful action (2026).', whyFrom: src('approvals') });
    }
    // Sensitive work is not a check: some people's jobs are sensitive, and that is fine (Michael, 2026-12-18).

    // The order: the lowest score first, then cards with no score that suggest a change, then things to try, then the rest.
    var rank = function (c) { return c.score === null ? (c.kind === 'change' ? 1000 : c.kind === 'look' ? 1500 : c.kind === 'none' ? 3000 : 2000) : c.score; };
    cards.sort(function (a, b) { return rank(a) - rank(b); });
    // The five dimensions, each holding three checks, biggest change first (Michael, 2026-12-18: one card a dimension, three checks each).
    // The three are the first that ran in this order, so a read without Claude Code still gets three where it can.
    var PICK = { Efficiency: ['model', 'efficiency', 'current'], Sophistication: ['habits', 'tests', 'setup', 'opening', 'prompting'],
      Reuse: ['features', 'connect', 'retyped', 'savedskills'], Adoption: ['adoption', 'trend', 'range'], Governance: ['sensitive', 'risky', 'governance'] };
    var kept = [];
    DIMENSIONS.forEach(function (d) {
      (PICK[d] || []).map(function (id) { return cards.filter(function (c) { return c.id === id; })[0]; }).filter(Boolean).slice(0, 3).forEach(function (c) { kept.push(c); });
    });
    cards = cards.filter(function (c) { return kept.indexOf(c) >= 0; });
    // The role tip sits on the check about how asks start, or on the prompting check, whichever shows.
    if (cur.role >= 2) {
      var tipOn = cards.filter(function (c) { return c.id === 'opening'; })[0] || cards.filter(function (c) { return c.id === 'prompting'; })[0];
      if (tipOn) tipOn.tip = { n: cur.role, titles: cur.roleTitles || [],
        text: 'You opened ' + plural(cur.role, 'conversation', 'conversations') + ' with “Act as…” or “You are…”. A role still works. Claude does more with who the work is for and what good looks like.',
        short: 'Tip: tell Claude who the work is for and what good looks like, not only who to be.' };
    }
    var dims = DIMENSIONS.map(function (d) {
      var order = { change: 0, look: 1, strength: 2, none: 3 };
      var checks = cards.filter(function (c) { return c.dim === d; }).sort(function (a, b) { return order[a.kind] - order[b.kind] || rank(a) - rank(b); });
      if (!checks.length) return null;
      var fix = checks.filter(function (c) { return c.kind === 'change'; }), lk = checks.filter(function (c) { return c.kind === 'look'; });
      var ok = checks.filter(function (c) { return c.kind === 'strength'; }), judged = fix.length + lk.length + ok.length;
      var tipped = checks.filter(function (c) { return c.tip; })[0];
      // An area is working well when a check in it is, and Reuse only with something in use. One with nothing to fix and nothing working well is quiet:
      // `mark` says how it stands in place of "On track", `found` says what the read saw, and `seen` is false where the read could not see it at all.
      var well = lk.length + ok.length > 0 && (d !== 'Reuse' || inUse(checks)), quiet = fix.length || well ? null : quietOf(d);
      return { name: d, line: DIM_LINES[d], goal: DIM_GOALS[d], checks: checks, fix: fix.length, look: lk.length, summary: summaryOf(fix, lk, ok, judged, quiet), tip: tipped ? tipped.tip : null,
        mark: quiet ? quiet.mark : '', found: quiet ? quiet.found : '', seen: !quiet || quiet.seen };
    }).filter(Boolean);
    // Not being able to see a thing is not the same as the person not using it, so the two never share their words.
    function quietOf(d) {
      if (d !== 'Reuse') return { mark: 'Not in this read', found: '', seen: false };
      if (!history) return { mark: 'Not in this read', found: 'Chat history does not show whether you use skills, scheduled tasks or connectors.', seen: false };
      // With under 10 conversations no request is counted as retyped, and a task asked for again in other words is one the read did find.
      var n = g.habits.conversations;
      return { mark: 'None found yet', seen: true, found: 'No skills, scheduled tasks or connectors in use' +
        (n < 10 ? '. With only ' + plural(n, 'conversation', 'conversations') + ', it is too early to say what you repeat.'
          : (result.tasks || []).length ? '.' : ', and no request you type over and over.') };
    }
    // A dimension in a few words, from its own checks: how it stands, what goes well, and the one thing to do first (Michael, 2026-12-18).
    function summaryOf(fix, lk, ok, judged, quiet) {
      var first = function (t) { return String(t || '').split(/(?<=\.) /)[0]; };
      var verdict = quiet ? quiet.found || quiet.mark + '.' : !fix.length ? (lk.length ? 'All good, with ' + plural(lk.length, 'thing', 'things') + ' to try.' : 'All good.')
        : fix.length === 1 ? 'Good, with one next step.' : fix.length >= ok.length ? 'Room to improve.' : 'Mostly good, with ' + fix.length + ' next steps.';
      var out = { verdict: verdict, good: ok.map(function (c) { return c.good; }).filter(Boolean).slice(0, 2) };
      // The thing to do first says what it found, then the step, so it reads on its own.
      if (fix.length) out.better = { label: fix.length > 1 ? 'Start with' : 'Do better', found: fix[0].finding, text: fix[0].act, id: fix[0].id, title: fix[0].title };
      else if (lk.length) out.better = { label: 'Try', found: lk[0].finding, text: lk[0].act, id: lk[0].id, title: lk[0].title };
      return out;
    }
    // A Reuse check on track with nothing in use is not where the person is ahead.
    var best = cards.filter(function (c) { return c.kind === 'strength' && c.story && (c.dim !== 'Reuse' || inUse(cards)); }).sort(function (a, b) { return (b.score || 0) - (a.score || 0); })[0] || null;
    // What to do next, three at most: a change in Governance first, since a pasted key or lost work can't wait, then the other changes,
    // then the things to try, each group in the order above (Michael, 2026-12-22).
    var turn = function (c) { return c.kind === 'look' ? 2 : c.dim === 'Governance' ? 0 : 1; };
    var ordered = cards.filter(function (c) { return c.kind === 'change' || c.kind === 'look'; })
      .sort(function (a, b) { return turn(a) - turn(b) || rank(a) - rank(b); }), todos = ordered.slice(0, 3);
    // The story's one thing to change is the first thing to do, so the story and the report never name two. A first step the story may not show, such as a tool to connect, leaves it with none.
    var top = todos[0] && todos[0].kind === 'change' && todos[0].story ? todos[0] : null;
    // The story that ends on the person's skills is about working better, so a pasted password would not fit in it and stays the report's first thing to do (Michael, 2026-12-24).
    // Its change is the first outside Governance, and not the request typed again and again, which its next screen shows.
    var habit = ordered.filter(function (c) { return c.kind === 'change' && c.story && c.dim !== 'Governance' && c.id !== 'retyped'; })[0] || null;
    return { cards: cards, dims: dims, todos: todos, top: top, habit: habit, best: best, badge: badgeOf(dims) };
  }

  // A task or skill's folder name as words: weekly-digest reads "Weekly digest".
  // A saved name as words: "exec-ai-update" reads "Exec AI update."
  var ACRONYMS = /^(ai|crm|pr|prs|api|qa|ui|ux|ci|sql|kpi|okr|qbr|seo|gtm|csm|sdr|mcp)$/i;
  function taskName(name) {
    var t = String(name || '').replace(/^[a-z0-9-]+:/i, '').replace(/[-_]+/g, ' ').trim()
      .split(' ').map(function (w) { return ACRONYMS.test(w) ? w.toUpperCase() : w; }).join(' ');
    return t.charAt(0).toUpperCase() + t.slice(1);
  }
  function quoted(list) { return list.map(function (x) { return '"' + x + '"'; }).join(', '); }

  root.SLCount = {
    NAMES: NAMES, COMPLEXITY: COMPLEXITY, OUTPUTS: OUTPUTS, expandTags: expandTags, promptFor: promptFor, listWords: listWords, transcriptOf: transcriptOf,
    dayKey: dayKey, isTranscript: isTranscript, SKIP_DIRS: SKIP_DIRS, sortLocally: sortLocally, BROAD: BROAD, complexityOf: complexityOf, wanted: wanted, pickFiles: pickFiles,
    newStore: newStore, addListed: addListed, savedChats: savedChats, newSession: newSession, scanFile: scanFile,
    readJob: readJob, scanUsage: scanUsage, finish: finish, phrasesOf: phrasesOf, templateOf: templateOf, clockOf: clockOf, clockWords: clockWords,
    SITE: SITE, dayLevels: dayLevels, squares: squares, figures: figures, moments: moments, wayIn: wayIn, shareText: shareText, taskName: taskName, grade: grade, OWN_SIGNS: OWN_SIGNS, siteOf: siteOf, changesSomething: changesSomething, sameTool: sameTool, GRADE_SOURCES: GRADE_SOURCES, PATTERNS: PATTERNS, DIMENSIONS: DIMENSIONS, coveredOf: coveredOf, BADGES: BADGES, badgeOf: badgeOf
  };
})(typeof self !== 'undefined' ? self : globalThis);
