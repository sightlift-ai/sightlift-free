# Developing SightLift Free

This is for working on the code.
What the tool does, and what it reads, is in `README.md`.

## Build and test

It needs Node 18 or later and no packages.

| File | What it is |
|---|---|
| `count.js` | The reading and counting, run by the command line under Node and by the page in a Web Worker |
| `cli.mjs` | The command line |
| `page.html` | The page, with `@COUNT@`, `@JAKARTA@`, `@SAMPLE@`, and `@READ@` where the build and the command line fill it in |
| `sample.json` | A read of a made-up history, which the page with no read in it shows as an example |
| `build.mjs` | Writes `dist/page.html` for the command line's `page` step, `dist/index.html`, the same page with no read and with the start film, for its `start` step, and `dist/web.html`, the same page with the film sightlift.ai already serves, which sightlift.ai/free/start serves; it refuses a page that names another host or calls anything that writes or runs a program, and ships the page without its comments and indentation, and fails if a comment survives in any of the three |
| `strip_comments.mjs` | Takes the HTML, CSS and JS comments out of the built page, and finds any left. sightlift-ai/sightlift-site holds the same file as `tools/strip_comments.mjs`, which strips sightlift.ai on every deploy, so a fix to one belongs in the other |
| `INSTRUCTIONS.md` | What Claude follows |
| `SKILL.md` | The skill Claude offers to save, which runs the read again on request |
| `*.test.mjs` | Tests on made-up histories |
| `e2e/page.e2e.mjs` | Browser tests: the built page in Chromium, on sightlift.ai under the site's policy and framed as in Claude, through the Select window, a folder upload, a drop, the example, the story, every tab, the card buttons, and a phone screen. Each fails on an error in the page or a request it makes |
| `.github/workflows/` | `test.yml` builds and tests every pull request, and runs the browser tests; `publish.yml` stages a version on npm with provenance when its `v` tag is pushed, and a maintainer approves it on npm with two-factor sign-in |

```
node build.mjs
node --test
```

The browser tests need Playwright and its Chromium, a development dependency only, never in the package:

```
npm ci
npx playwright install chromium
npm run e2e
```

A change to the page's flows gets a browser test that drives the flow the way a person does.
The site's `/free/start` policy is copied into `e2e/page.e2e.mjs`, so a change to it in sightlift-ai/sightlift-site changes it there too.

## What it counts

- A conversation is a main session file with at least one prompt the person typed, or a chat Claude listed from the person's account.
- The read runs from the day of the person's first prompt to today.
- A prompt keeps the person's own words: the blocks the app wraps around them (a reminder, the artifact in view, a paste) are taken out.
- A message the person did not type is not a prompt: the brief another session started a session with, a message between sessions, or one a script sent through the Agent SDK.
  A session with no prompt of the person's is no conversation, but its tokens count toward spend.
- Work a program runs is set apart from the person's own: a run of a scheduled task the app marks, and a message a program sends as if the person typed it.
  The second is spotted by its pattern: at least 6 sessions open with the same message, once numbers, dates and links are taken out, at 6 or more different times, most with no second message, and 60% of them on a clock.
  A clock is a minute of the hour, within 6 minutes (4:05 each day, or every hour at :30), or a steady gap between runs of up to 12 hours (every 5 minutes).
  A scheduled task says when it runs from its newest 20 runs, of which 40% must keep the clock: the app adds a fixed jitter, a Mac asleep at the hour runs it late, and a schedule can change.
  Its days come from every run, late or not (Michael's tasks, 2026-12-18: "Around 12:13 pm and 6:13 pm on weekdays" for a task set for 12 and 6, and "on Mondays and Thursdays" for one whose Thursday runs were mostly late).
  Each automation carries up to two `checks`, each a `kind` and one sentence (`checksOf` in `count.js`):
  - `stopped`: it ran 3 or more times and not in 21 days, so delete it if it is done.
  - `left`: most of its runs are in a folder where the person did none of their own work in 30 days, so turn it off if they have moved on.
  - `model` or `costly`: it took 25% or more of what the automations spent (and at least $5), with its model when it runs on Opus.
  A count that grew is no check, since a daily task in its first month always looks like it doubled, and only the costly ones name their model, so the same advice is never said five times (Michael's read, 2026-12-18).
  Each session keeps the last name of the folder it ran in (`cwd`), for `left`; the page shows the checks under the automation's name, and Claude never sees them.
  A person who types the same request often starts it at a different minute each time, or keeps talking in it, so it stays theirs.
  The bot Tim built (2026-12-18) started Claude Code from outside the app, so nothing marked its runs, and they were 22% of his conversations.
  Runs of work a program started are no conversation: they leave the topics, days, grade, skills and phrases, and Claude never reads or tags them.
  Their spend counts toward spend, and an automation counts toward Reuse in the grade.
  The page's Your work tab shows the person's own work, the automated work, or both, and lists each automation with when it runs, its runs and its spend.
- A brief the person passes on is a prompt, but not their words: a message that opens with a markdown heading and runs three lines or more, or a short line that only points Claude at a `.md` or `.txt` file ("Read ~/.claude/briefs/x.md and do it").
  It counts toward conversations and prompts, and no retyped request, task asked for again, or phrase is told from it.
- The longest conversations are ranked by tool steps, then by the person's messages, and a chat Claude listed is never one of them.
- A chat Claude lists from the person's account comes with a title, an address and a date, and nothing else.
  Claude's quick pass counts the newest 150: their first turn and their count of turns, which alternate between the person and Claude, at about a second a chat (a test in Claude chat, 2026-12-17).
  A counted chat has the person's messages as half its turns, rounded up, and its first message in their words, so the requests they retype are found across chats too.
  None of its messages has an hour of its own, so none counts toward the hours a person works.
  Claude marks a chat that ran this read with `run`, however it was worded, and the count leaves it out: a test's own runs were the only request it found retyped, since a note of an attached file came before the request and older runs were worded otherwise (a timing test, 2026-12-17).
  Claude then reads whole only the chats behind the work the person repeats, and counts each one's messages and tool steps in its answer's `read`.
  Every other chat has no tool steps: reading Claude's replies to count them would add 200,000 characters or more to a read of 150 chats, and half the replies need a second call (a test in Claude chat, 2026-12-17).
  Claude tags a one-message chat Simple or Medium from its first message.
  A chat read in Claude chat took under 5 minutes on 44 chats, 2 of them reading 22 chats whole (a timing test, 2026-12-17).
- Chats are read only in Claude chat and Cowork, and Claude Code's history only in Claude Code: Cowork refuses `~/.claude` and the Claude app's folder inside Library as protected locations, without asking the person (a test in Cowork, 2026-12-18).
  So one page holds both through `saved-read.json`, which each read publishes beside the page: each chat's title, day, and count of turns under a key made from its address, and how many Claude Code conversations the page holds.
  It has no message text and no chat address, so it shows nothing the page does not, wherever the page is shared.
  A read in Claude Code takes it back with `--saved` and counts the saved chats with its own history; `read_file` with `paths` saves it as a file, so Claude copies none of it by hand.
  A read in chat cannot read Claude Code, so on a page that holds Claude Code it publishes only `saved-read.json`, and Claude Code's next read adds the newer chats.
  Counted chats and the chats Claude read get rows with those counts.
  The rest count toward topics and days, and get no row, no complexity, and no output: a title says what a chat was about, not how much work it took or what it made.
- Complexity goes by the person's messages first: one message is Simple, or Medium past 15 tool steps, however many steps Claude took.
- Output goes by what a conversation wrote before its title: code files make Code, and "fix", "build" or "test" in a title does not.
  Work on a Notion or Google page, or a document's formatting, is a document, not Code.
- A phrase is three to five words in at least three conversations, or two when the person has fewer than 20.
- What you work on counts by conversations or by tokens, with one switch for every chart on the tab (Michael, 2026-12-17).
  A conversation's tokens are every reply's input, output, cache reads and cache writes, counted once per reply, and a phrase's are those of the conversations it is in.
  A chat has no tokens, so a chat read gets no switch, and a read with both says tokens cover Claude Code and Cowork only.
- The count finds the work the person repeats across the whole history first: the requests that open several conversations and the tasks asked for in several.
- Claude reads whole the three newest conversations behind each of them, and no other, up to 100,000 characters.
  They are taken one round at a time, so each gets its newest read whole before any gets a second (Michael's history, 2026-12-17: 9 read whole, at least one for each of 6 tasks).
  Reading the newest whole as well made a chat read slow and drafted no skill.
  One conversation takes at most 12,000 characters, its first turns and its last, and Claude's reply in each turn keeps its last 1,500.
- Every other conversation gets one line, up to 100,000 characters: its title, the person's messages, Claude's tool steps and what it wrote, and the first 120 characters of its first message.
  So Claude sorts and tags all of a history of 400 or so, not the newest 330 by title (Michael's history, 2026-12-17: 371 conversations, every one with a line).
- A task asked for again is a request of six words or more, typed anywhere in at least three conversations of the whole history, that does not open by approving, such as "yes" or "ok".
  Claude gets up to three examples of each of the six most asked for, up to 30,000 characters in all, so it drafts skills from how the work went rather than from titles.
  An example is the request, the end of Claude's reply, and what the person typed next.
  The page gets only the counts: how many conversations, and which of the listed ones.

## How you stack up

How you stack up (the code calls it the grade) shows one card for each of the five dimensions of SightLift's AI-Use Score (`DIMENSIONS`, `grade`'s `dims`): Efficiency, Sophistication, Reuse, Adoption, Governance (Michael, 2026-12-18).
A card names its dimension, says in a line what it asks, and says how many of its checks are a change, or "On track".
It lists up to fourteen checks between them, each a row with its title and number, and one opens at a time: the biggest change at first, then whichever the person clicks.
An open check has one big number and what it counts, a plain-English line on what the check counts and why it matters (`WHAT`), one simple chart, a line on how the number compares (`why`), a plain "Do this" step when something should change, and the page it is judged by, which opens in a new tab (count.js, `grade` and `GRADE_SOURCES`).
The comparison line is headed "Why this is on track" on a strength and "How this compares" on a change (Michael, 2026-12-18).
It cites a published figure where one exists, and says so where none does, then gives the person's own counts:
- one-shot orders: 32% of Claude.ai conversations (Anthropic Economic Index, January 2026) and 44% of Claude Code ones (Anthropic, April 2025), and long-tenure users delegate less and succeed slightly more (March 2026 report);
- workdays: Gallup, August 2026, 16% of US employees use AI daily and 32% a few times a week or more;
- tool calls turned down: people approve 97% of Claude Code's permission prompts (Anthropic, August 2026);
- the rest cite what Claude Code's cost, best-practices and security guides or Anthropic's model guide say, with no typical share.
Gallup is the one source that is not an Anthropic page, and `build.mjs` allows it by name.
Each dimension card wears one of the story's five tints and a sticker drawn like the story's (`DIM_LOOK` in page.html).
Behind it is a grade the page never shows: each check gets a score from 0 to 100, and the scores only order the checks, the biggest change first.
A check with no score comes after the others.
Inside a card the changes come first, then the checks to look at, then the strengths, each group in score order.
A dimension with no check that ran on the read has no card.
A change goes on the story's "One thing to change" screen, the first change in that order, with its number drawn as a chart and the first sentence of what to do, and stays out of Share and the story's text: it is the person's to act on, not to post.
With no change, the story shows the strongest strength, "Where you are ahead", and Share offers it.

- **Model choice** sizes each conversation by Claude's complexity tag, or by its counts where Claude gave none, against its model: Simple fits Haiku or Sonnet, Medium Haiku to Opus, Complex Sonnet to Fable, Deep Opus or Fable (Anthropic, choosing a model, read 2026-12-17).
  Beside it, the thinking level each conversation ran at: Max or Extra high on a Simple or Medium conversation is more than it needs, Low on a Deep one too little.
  Thinking alone makes it a change when at least 3 conversations, and 1 in 20 of those with a level, are off.
  A chat read has no model, so it shows the chats by size, and a change only when the Claude answering runs on Opus or bigger and most chats were quick.
- **Token burn** is the share of all tokens Claude re-read from the cache in Deep sessions never compacted, from Claude Code's `compact_boundary` marks (Michael's history, 2026-12-17: 40% of tokens, 25% of what they would cost).
  A chat read counts the chats that ran past 20 of the person's messages.
- **Keeping current** shows the last 30 days' replies by model, against Anthropic's deprecations page (read 2026-12-17), and counts the conversations with prompting habits Claude Code's best practices say are no longer needed: rules in capitals, "think hard", and "keep going until done".
  Only which conversations hold a habit is kept, never the words.
- **Working habits** compares the person's share of one-shot orders, Claude's "Directive" pattern tag, with the 32% across Claude.ai (Anthropic Economic Index, January 2026 report, November 2025 data), or with the 44% on Claude Code (Anthropic, April 2025) when the read is mostly Claude Code, counts coding sessions that never ran a test, and long sessions that opened with under 8 words.
- **Repeat work** (Reuse) shows the skills, scheduled tasks and connectors the history used, and the kinds of connector (email, calendar, meetings, chat, CRM, docs, from the tool names).
  It names the one that would take over work done by hand, in this order: a request typed on the same weekday 3 times or more, emails written with no email connector, meeting notes with no meeting-notes connector, or no skills in use.
- **Setup for big work** (Sophistication), in Claude Code with 5 big coding tasks or 5 web changes, counts big coding tasks started in plan mode and web page changes Claude opened in a browser.
  It is a change when 4 in 5 big coding tasks had no plan, or most web changes went unchecked.
  Plan mode is Claude's plan-mode exit tool, or `"permissionMode":"plan"` when it is in a line's first 1,024 bytes, which it is in about two lines of three.
  A chat read takes what the Claude answering can use, from its answer's `session`: counts and yes or no, never names.
- **Session start** is no longer a check (Michael, 2026-12-18): Anthropic publishes no typical figure for what a session holds before the first message, its context-window page's example is illustrative and leaves out the built-in tools, and the first reply's input mixes in the first message.
  `grade`'s `start` is still counted.
- **Permissions** (Governance) counts the conversations with a tool call the person turned down at its permission prompt, Claude Code's "doesn't want to proceed" result, and which tools, never what the call would have done.
  It needs Claude Code history and is a change at 5 conversations and 1 in 10.
- **Saved skills** shows the person's own saved skills the history never ran, by name, only when the read holds their skills folder: a Claude Code run or a whole-folder drop, never Cowork.
- **Adoption** counts the workdays of the last 30 days, inside the read, with a conversation, once there are 10 such workdays, and is a change under half (Anthropic, how AI is transforming work at Anthropic, December 2025: staff use Claude in 59% of their work, self-reported).
- **Secrets and IDs** (Governance) counts the conversations where the person sent an API key or token (Anthropic, OpenAI, AWS, GitHub, Slack, Google, Stripe), a private key, a password with a digit in it, or a login inside a URL; a Social Security number; or a card number that passes its check digit.
  It reads what the person typed and pasted, never the app's own blocks, which hold their email address, and keeps only the counts.
  A placeholder key with no digit or a long run of one character, and a test card with fewer than four different digits, do not count.
  Emails and phone numbers are counted beside them, never as a change, since sales and support people send them all day.
  It needs 10 typed conversations, and one counts as a change.
- **Risky actions** (Governance), in Claude Code with 10 sessions, counts the sessions that opened a secret file (an environment file, not its example, a private key or saved credentials) or ran a command that can lose work (`rm -rf` on a home, root, current or parent folder, everything in one, or a `.git` folder, a force push but not `--force-with-lease`, a hard reset, `git clean -f`, a dropped table, or a script piped to a shell).
  Sessions run with permissions bypassed are not counted.
  It is a change at one secret file, or two sessions with a command that can lose work; the step for a secret file is a `Read(./.env)` deny rule (Claude Code, settings).
- **Sensitive work** (Governance) counts the conversations Claude tagged Legal, HR, Finance, Health or Customer data, the high-risk areas of Anthropic's Usage Policy, once 10 carry the tag.
  It is something to check, never a change or the story's: the step is to check the company's AI policy covers the work, and that a qualified person reviews advice before it reaches anyone, as the Usage Policy asks.
- **Governance** lists the connectors Claude used, up to 20, each with its conversations and how many calls changed something (a tool whose name starts with send, create, update, delete and the like), and asks the person to mark each safe or unsafe.
  A connector is named by its own name, or by the product its tools match when the app names it by an id; two installs of one product are one connector, and the app's own servers (the browser, the workspace, dispatch and the like) are none.
  Until every connector has a mark the card has no score and is never the story's change; then it says how many conversations used the ones marked unsafe and to turn them off.
  The marks stay on the open page and are never saved or sent.
Hooks are not counted: the hook records in a history are mostly the desktop app's own, not ones the person set up.

The build lets the page link those Anthropic pages, and only those, each opened by a click and carrying nothing from the read.

### The badge

The tab opens on the person's badge, one of five, one for each dimension (`BADGES` in count.js; Michael, 2026-12-21: five types, drawn from the grade):

| Dimension | Badge | Its line |
|---|---|---|
| Efficiency | The Optimizer | Gets the most out of every token. |
| Sophistication | The Strategist | Sets Claude up well, then checks the work. |
| Reuse | The Automator | Does a job once, then lets Claude repeat it. |
| Adoption | The Daily Driver | Makes Claude part of the working day. |
| Governance | The Guardian | Keeps secrets out and Claude in its lane. |

They are badges, not characters, and none is a level above another.
Every badge is the same sticker at the same size (`badgeArt` in page.html): the start film's starburst, the one that says "Yes, really!", cut out with a white rim (`BURST`), and on it the SightLift mark on a paper disc.
The burst's rays run from the deep of the badge's tint, through the tint, to the film's sun yellow, and each badge wears one of the story's five tints, its dimension's own (`DIM_LOOK`, `BADGE_TONE`): orange, periwinkle, teal, green and coral.
The mark keeps its ring, with part of it in the badge's tint, and has a heart of the badge's own (`HEART`): a bolt, a compass star, a loop, a sun, a shield.
Each burst sits at its own small tilt (`BADGE_TILT`) and the mark stays upright; the one in front sways a little, and says its name on a speech bubble under it, as the film's burst does.
The bubble's name is drawn from an attribute, so a story screen's own words still start with its heading.
The dimension cards below keep their one periwinkle, so green, orange and red there still only mean how a check stands.
On the tab the person's badge stands in front with the other four tucked behind it (`badgeFan`), not in a row of five cards like the dimensions.
An arrow, a click on a badge, an arrow key or a swipe brings any one to the front, at the same size, with its own name and line and the dimension it goes with; nothing turns by itself, and a button goes back to the person's own, which wears a "Yours" tag at its shoulder.
Only the person's own badge says why and offers to share, and the card keeps its height as the fan turns.
Confetti in the five tints sits round the fan at fixed places (`CONFETTI`), and flies out when the person's own badge comes to the front; with reduced motion nothing moves.
The badge is counted, the same way every run (`badgeOf`, on `grade`'s `dims`, returned as `grade`'s `badge`):
- a dimension stands by its checks on track less its checks to fix, then by its checks on track;
- dimensions still level go in one fixed order, Reuse, Sophistication, Governance, Efficiency, Adoption (`BADGE_TIE`), the ones a person has to set something up for first; the order is a rule of the count, not measured on real histories;
- a check to look at, or one with nothing to judge, counts for neither side, and the scores stay out of it;
- the person's own marks on connectors are not counted, since they stay on the open page and are gone on the next run;
- Reuse counts only when a skill, a scheduled task or a connector is in use (the Repeat work check's `used`), since Reuse can be on track with nothing found to repeat;
- a read with no check on track in any dimension has no badge, and the page shows none.

The line that says why is that count in words, "All 3 of your Sophistication checks are on track.", and the card lists those checks with their own counts.
The badge has a screen in the story, after How you stack up, in the badge's own tint: the same fan, standing still, then its name, its line and why.
That screen is its picture in Show your team; a browser that cannot draw the story's screens gets the badge drawn as its own card (`drawBadgeCard`), from the same burst and the same hearts (`drawBadgeArt`).
It posts as its name, its line and the count, in the person's voice (`shareText`, kind `badge`).
Nothing Claude writes names a badge: `LABEL` still leaves out any moment of Claude's that hands the person a type, a title, a badge or a rank.
