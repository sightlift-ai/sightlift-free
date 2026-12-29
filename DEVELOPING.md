# Developing SightLift Free

This is for working on the code.
What the tool does, and what it reads, is in `README.md`.

## Build and test

It needs Node 18 or later and no packages.

| File | What it is |
|---|---|
| `count.js` | The reading and counting, run by the command line under Node and by the page in a Web Worker |
| `connectors.js` | The connectors a read can suggest, one row each, built from Claude's directory. Never edited by hand |
| `connectors.mjs` | Builds `connectors.js` again. Every npm release runs it (see "The connector list") |
| `cli.mjs` | The command line |
| `page.html` | The page, with `@COUNT@`, `@JAKARTA@`, `@SAMPLE@`, and `@READ@` where the build and the command line fill it in |
| `sample.json` | A read of a made-up history, which the page with no read in it shows as an example |
| `build.mjs` | Writes `dist/page.html` for the command line's `page` step, `dist/index.html`, the same page with no read, for its `start` step, and `dist/web.html`, that page with the start film, which sightlift.ai serves by path, which sightlift.ai/free/start serves; it refuses a page that names another host or calls anything that writes or runs a program, and ships the page without its comments and indentation, and fails if a comment survives in any of the three |
| `strip_comments.mjs` | Takes the HTML, CSS and JS comments out of the built page, and finds any left. sightlift-ai/sightlift-site holds the same file as `tools/strip_comments.mjs`, which strips sightlift.ai on every deploy, so a fix to one belongs in the other |
| `INSTRUCTIONS.md` | What Claude follows, with `@VERSION@` where the command line fills in the version it runs |
| `skills/work-with-ai/SKILL.md` | The skill Claude offers to save, which runs the read again on request, and the file an install from GitHub copies (see "The skill on GitHub") |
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

## The connector list

Every npm release builds `connectors.js` again from Claude's own directory, before the package is built (Michael, 2026-12-22).
`publish.yml` runs `node connectors.mjs` and then `node build.mjs`, and a test checks that order, so no release ships an old list.
The script makes one request, to `claude.com/marketplace/plugins`, whose page holds every entry as data.
It stops the release, and writes nothing, when the page cannot be read or changes shape, when under 400 connectors come back or under 80% of the last list, or when more than 3 of the products in `OWN_SIGNS` are gone.
`npm run connectors` does the same by hand. A local build and the pull request tests use the committed list and stay offline.
The published list is newer than the tagged commit's, so commit a fresh one now and then, or the 80% check compares against an old count.

Each row is a connector's name, its maker's website, and its id in the directory.
The 33 products people use most have a sign of their own in `OWN_SIGNS` (`count.js`): the address of a signed-in page, and for Shopify and Mailchimp the columns of an export.
Every other connector goes by its maker's website and one general rule (`ownPage`).
A retired connector, one whose maker's website many makers share, and a maker with several and none named for the site are left out.

## The skill on GitHub

`npx skills add sightlift-ai/sightlift-free`, and any list of skills that links this repository, copies the skill from GitHub as it is, with no command to fill anything in.
So `skills/work-with-ai/SKILL.md` is committed with the version in it, and `work-with-ai skill` prints the file as it is: a skill installed from GitHub is the one Claude offers to save.
A release changes the version there, as it does in `package.json`, `package-lock.json` and `README.md`.
A test fails while the skill names any version but `package.json`'s, on every pull request and again in `publish.yml` before it stages, so no pull request merges, and no version ships, with a skill that names another.
From a version's merge until it is approved on npm, minutes so far, the skill on GitHub names a version npm does not have yet, as the README's command does, and a read started from either fails until then.
The skill is alone in a folder with its name, because an install copies the whole folder a `SKILL.md` is in, and takes the repository's root for that folder when one is there.
With the file at the root, an install put every file here, 8.8 MB with the tests and the film, into the person's skills folder (a test install, 2026-12-28).
The command's own output folder is ignored at the root only (`/work-with-ai/` in `.gitignore`), so the rule leaves the skill's folder alone.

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
  Its days come from every run, late or not (beta feedback, 2026-12-18).
  Each automation carries up to two `checks`, each a `kind` and one sentence (`checksOf` in `count.js`):
  - `stopped`: it ran 3 or more times and not in 21 days, so delete it if it is done.
  - `left`: most of its runs are in a folder where the person did none of their own work in 30 days, so turn it off if they have moved on.
  - `model` or `costly`: it took 25% or more of what the automations spent (and at least $5), with its model when it runs on Opus.
  A count that grew is no check, since a daily task in its first month always looks like it doubled, and only the costly ones name their model, so the same advice is never said five times (beta feedback, 2026-12-18).
  Each session keeps the last name of the folder it ran in (`cwd`), for `left`; the page shows the checks under the automation's name, and Claude never sees them.
  A person who types the same request often starts it at a different minute each time, or keeps talking in it, so it stays theirs.
  A bot in one beta read (2026-12-18) started Claude Code from outside the app, so nothing marked its runs, and they were a large share of that person's conversations.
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
  They are taken one round at a time, so each gets its newest read whole before any gets a second (beta feedback, 2026-12-17).
  Reading the newest whole as well made a chat read slow and drafted no skill.
  One conversation takes at most 12,000 characters, its first turns and its last, and Claude's reply in each turn keeps its last 1,500.
- Every other conversation gets one line, up to 100,000 characters: its title, the person's messages, Claude's tool steps and what it wrote, and the first 120 characters of its first message.
  So Claude sorts and tags all of a history of 400 or so, not the newest 330 by title (beta feedback, 2026-12-17).
- A task asked for again is a request of six words or more, typed anywhere in at least three conversations of the whole history, that does not open by approving, such as "yes" or "ok".
  Claude gets up to three examples of each of the six most asked for, up to 30,000 characters in all, so it drafts skills from how the work went rather than from titles.
  An example is the request, the end of Claude's reply, and what the person typed next.
  The page gets only the counts: how many conversations, and which of the listed ones.

## What you work on

The tab opens on the topics, then the phrases, then the chart over time and the days (Michael, 2026-12-22: the topics came on the second screen).
One line says how much of the work is on the biggest topic, with its name in its band's colour ("21% of your work in Claude is on company docs"), beside the four figures and a ring of every topic's share.
Then comes one closed band for each topic, most work first, by conversations or tokens as the switch says.
A band wears its topic's colour from the charts, a sticker for the output it makes most (`OUT_ICON` in page.html), and its own weeks as squares, on one scale for every band.
A square is one conversation until a week holds more than five, and then the columns only compare, so the line under the bands says which.
A narrow window leaves the squares out, and the chart over time still has the weeks.
The headline over that chart stays within two lines on a phone, so it leaves out a topic name that would not fit, and the panel's tip says what the change compares.
"Partial" stands above the plot, because inside it the areas covered the word, and on a phone the edge cut it off.
With nothing sorted into topics yet, the chart has no headline, because it cannot see the conversations it leaves out.
A closed band says its subtopics; Claude's sentence stands in only when it has none, since a topic the page split keeps the sentence of the whole.
It opens to its subtopics, how deep its conversations went and what they made, and each opens the conversations behind it.
Automations alone draw no band, since their own list above has a row for each.
Phrases you repeat links to Skills to make when there is a skill to make (Michael, 2026-12-22).
The link calls no phrase a skill, and the story's phrases slide still has no link, since a phrase is a habit of speech (Michael, 2026-12-21).
Each number has one home on the tab (Michael, 2026-12-22: what you made was in four places with counts that disagreed, and the busiest weekday in two).
What you made is in the blue band at the end, by what Claude tagged each conversation as making, so its counts match the topics and the figure at the top.
A document, deck, spreadsheet or email Claude wrote adds a count of its own only when no conversation is tagged with that kind.
The band also says the pull requests, test runs and files changed, once, in one line.
The week's shape is beside the calendar, which names every day in a tie of up to three and none in a longer one.
Where the conversations came from is under "In this read".
The charts these replaced are gone: Output types, Conversations by weekday, Where you worked, and the row of code counts.

## The story

The read opens on a short story, one point a screen (`storySlides` in page.html).
sightlift.ai/free promises "Learn how you really use Claude and get skills to use it better", so when Claude drafted a skill the story keeps that order (Michael, 2026-12-24):

1. **The opening**, **the badge** and **one thing to change**, each as below: how the person works. With neither a badge nor a change, the thank-yous stand in.
   The change here is `grade`'s `habit`, the first one outside Governance: a pasted password does not fit a story about working better, so it stays the first thing to do in the report.
   It is never the retyped request either, which is the next screen.
2. **You keep asking for this**: the request the first draft takes over, as one message with its repeats stacked behind it (`againSlide`).
3. **SightLift drafted a skill for it**: the short phrase to say instead, and the first five steps the skill follows (`skillSlide`).
4. **Your skill library**: every skill and agent Claude drafted, and one way on, into Skills to make (`librarySlide`).

The report then opens on Skills to make (`firstTab`).
Only what Claude drafted counts (`draftedPlan`): a skill the page wrote itself, or work it found by topic, is in the report and never in the story.
Skills stay out of what people share: Show your team and the PDF draw the story below, whoever has a draft (`storySlides(true)`).

With no skill drafted, and in everything shared, the story is six screens in this order (Michael, 2026-12-22: seven screens became six):

1. **The opening**: how many conversations since when, with the topics as circles, each as big as its share (`topicMap`). It took the place of two screens that both gave the topics' shares. The circles are placed and sized as shares of the map, and their words from its width, so a phone, a laptop and the PDF get one picture.
2. **Phrases you keep typing**, drawn as messages, when at least two phrases were typed in three conversations each.
3. **One moment**: the thank-yous.
4. **The badge**, with up to three things the person already does well: the first sentence of each of its checks on track. A read with no badge skips it.
5. **One thing to change**, the first of `grade`'s `todos`, in the words the report uses for it (`top`).
6. **How you stack up**, where the tile of that same area says "Start here". No line under it repeats the step.

This story names no skill to make: its screen only said to keep going, and it went into what people share. Skills to make leads with it.
Where the first thing to do is one the story may not show, such as a tool to connect, the story has no change at all, so it never names a different first step from the report.

## How you stack up

How you stack up (the code calls it the grade) reads down the page (Michael, 2026-12-22: a card for each dimension, under an overview of the same five, was too busy).
First one line on how many of the five areas are working well, then up to three things to do, then one closed band for each dimension of SightLift's AI-Use Score (`DIMENSIONS`, `grade`'s `dims`): Efficiency, Sophistication, Reuse, Adoption, Governance (Michael, 2026-12-18).
Each band wears its area's colour from the story, its sticker (`DIM_LOOK` in page.html) and a pattern drawn from what it means: dashes, linked sparkles, loops, calendar squares, shields (Michael, 2026-12-22: the first version of the bands was too plain).
So colour says which area it is, and a dark pill or a green check says how it stands.
The person's badge stands beside the things to do and opens Show your team (Michael, 2026-12-22: it took the place of a ring of the five areas, which said what the bands say).
The things to do are `grade`'s `todos`: the changes, then the things to try, each a short order (`act`) with the count behind it.
A change in Governance comes first, since a pasted key or lost work can't wait, then the rest in the order below.
The story's one thing to change and its last screen point to the same first thing.
A step done on another tab links there: `next.go` names the tab, and saving a skill opens Skills to make (Michael, 2026-12-22).
A band names its dimension, says in a line what it asks, and says how many next steps or things to try it has, or "On track".
An area is on track, and counted as working well, only when one of its checks is.
Reuse also needs a skill, a scheduled task or a connector in use (`inUse`): with nothing in use its checks can be clear because nothing was found to repeat, and the page once called that working well (Michael, 2026-12-22).
`grade` decides it once, and the bands, the counting line, the badge, the story, the shared slides and the PDF all read it from there.
An area with nothing to fix that is not on track says so in words of its own (`mark`, and `found` in its open band), with no step made up for it:
- "None found yet" is Reuse where the read looked and nothing was in use. It counts among the areas, and is not one that works well.
- "Not in this read" is an area the read could not see, such as Reuse in chat history. It is left out of the count and has no tile in the story (`seen` is false).

What the Claude answering a chat read could use, its built-in skills among them, is never taken for what the person used.
The page says "2 next steps", never "2 to fix" (Michael, 2026-12-22): it reads as help, and it still fits a serious one, such as a pasted key.
On the story's last screen and in the picture people share, a next step is a soft orange with an arrow.
Red with a "!" is kept for the two that can't wait: a secret or an ID sent to Claude, and a risky action in Claude Code (`dimKind` in `page.html`).
It opens to what good looks like in that area (`DIM_GOALS`) beside what the person does well already, then its checks, three at most, each a title and its number as a phrase (`say`): "6 of 8 coding sessions ran a test".
One check in an area opens at a time, and everything starts closed.
An open check has one big number and what it counts, a plain-English line on what the check counts and why it matters (`WHAT`), one simple chart, how the number compares (`why`, headed "Benchmark"), a plain "Do this" step when something should change, and one link, which opens in a new tab (count.js, `grade` and `GRADE_SOURCES`).
A check that asks for something links the place to do it, such as Claude's connectors page, or the help page that says how; any other check links the page it is judged by.
Never link a launch announcement: it goes out of date and does not help anyone do the step (Michael, 2026-12-22).
The addresses inside Claude are the ones its help center names, so check them against it when Claude's menus change.
It cites a published figure where one exists, and says so where none does, then gives the person's own counts:
- one-shot orders: 32% of Claude.ai conversations (Anthropic Economic Index, January 2026) and 44% of Claude Code ones (Anthropic, April 2025), and long-tenure users delegate less and succeed slightly more (March 2026 report);
- workdays: Gallup, August 2026, 16% of US employees use AI daily and 32% a few times a week or more;
- tool calls turned down: people approve 97% of Claude Code's permission prompts (Anthropic, August 2026);
- the rest cite what Claude Code's cost, best-practices and security guides or Anthropic's model guide say, with no typical share.
Gallup and Harmonic Security are the two sources that are not Anthropic pages, and `build.mjs` allows them by name.
The five dimensions are also tiles, on the story's last screen, where the tile's colour says how the area stands and every sticker is one periwinkle.
Behind it is a grade the page never shows: each check gets a score from 0 to 100, and the scores only order the checks, the biggest change first.
A check with no score comes after the others.
Inside an area the changes come first, then the checks to look at, then the strengths, each group in score order.
A dimension with no check that ran on the read has no band.
A change goes on the story's "One thing to change" screen, the first of `todos`, with its number drawn as a chart and its step as the report words it, and stays out of Share, the story's PDF and the story's text: it is the person's to act on, not to post.
The last slide and the PDF's last page show every area the headline counts: the ones working well with their checks, and the rest plain, by name, with nothing on them to fix (`sharedDims`; Michael, 2026-12-22).
With no area working well there is no such page.
With no change and no badge, the story shows the strongest strength, "Where you are ahead", and Share offers it. A Reuse check is never that strength with nothing in use.

### The badge

The badge is one of five, one for each dimension (`BADGES` in count.js; Michael, 2026-12-21: five types, drawn from the grade, badges and not characters, and none a level above another):

| Dimension | Badge | Its line |
|---|---|---|
| Efficiency | The Optimizer | Gets the most out of every token. |
| Sophistication | The Strategist | Sets Claude up well, then checks the work. |
| Reuse | The Automator | Does a job once, then lets Claude repeat it. |
| Adoption | The Daily Driver | Makes Claude part of the working day. |
| Governance | The Guardian | Keeps secrets out and Claude in its lane. |

It is counted, the same way every run (`badgeOf`, on `grade`'s `dims`, returned as `grade`'s `badge`):
- a dimension stands by its checks on track less its checks to fix, then by its checks on track;
- dimensions still level go in one fixed order, Reuse, Sophistication, Governance, Efficiency, Adoption (`BADGE_TIE`), the ones a person has to set something up for first; the order is a rule of the count, not measured on real histories;
- a check to try, or one with nothing to judge, counts for neither side, and the scores stay out of it;
- Work Claude does in your tools counts for neither side too (`noBadge`), so a person who lets Claude act in many tools is not made The Guardian for it;
- Reuse counts only when a skill, a scheduled task or a connector is in use (the Repeat work check's `used`), as it does for "On track";
- a read with no check on track in any dimension has no badge, and the page leaves no empty place for one.

The line that says why is that count in words: "All 3 of your Sophistication checks are on track."
Every badge is the same sticker at the same size (`badgeArt` in page.html): the start film's starburst cut out with a white rim (`BURST`), rays from the deep of its dimension's tint to the film's sun yellow (`BADGE_TONE`), and the SightLift mark with a heart of the badge's own (`HEART`): a bolt, a compass star, a loop, a sun, a shield.
Nothing Claude writes names a badge: `LABEL` still leaves out any moment of Claude's that hands the person a type, a title, a badge or a rank.

## Show your team

Three bands, one for each thing to share (Michael, 2026-12-22: the badge, the story's slides and the full story, and no skill for a teammate):
- **The badge** is a square picture to post (`drawBadgePost`), with words to paste beside it (`shareText`, kind `badge`). The other four stand behind it, and an arrow, a click, an arrow key or a swipe brings any one to the front with who it goes to. Only the person's own can be copied or saved, since only that one is counted from their checks.
- **A slide** is any screen of the story as a picture, opening on the thank-you one, with a line on what of the person's is on it (`slideNote`).
- **The full story** is those same slides as one PDF, a page each and no other page.

The slides are `sharedStory`: the story without the screens marked `private`, and with nothing left to do on How you stack up.
Each is drawn once from the page's own styles, through an SVG image (`slidePictures`, `snapDraw`), and kept until the read changes.
The badge and the slides are always drawn light, so they look the same whoever opens them.
Where a browser will not draw a screen (`snapBroken`), picture cards drawn on a canvas stand in, and the PDF holds those.

- **Model choice** sizes each conversation by Claude's complexity tag, or by its counts where Claude gave none, against its model: Simple fits Haiku or Sonnet, Medium Haiku to Opus, Complex Sonnet to Fable, Deep Opus or Fable (Anthropic, choosing a model, read 2026-12-17).
  Beside it, the thinking level each conversation ran at: Max or Extra high on a Simple or Medium conversation is more than it needs, Low on a Deep one too little.
  Thinking alone makes it a change when at least 3 conversations, and 1 in 20 of those with a level, are off.
  A chat read has no model, so it shows the chats by size, and a change only when the Claude answering runs on Opus or bigger and most chats were quick.
- **Token burn** is the share of all tokens Claude re-read from the cache in Deep sessions never compacted, from Claude Code's `compact_boundary` marks (beta feedback, 2026-12-17).
  A chat read counts the chats that ran past 20 of the person's messages.
- **Keeping current** shows the last 30 days' replies by model, against Anthropic's deprecations page (read 2026-12-17), and counts the conversations with prompting habits Claude Code's best practices say are no longer needed: rules in capitals, "think hard", and "keep going until done".
  Only which conversations hold a habit is kept, never the words.
- **Working habits** compares the person's share of one-shot orders, Claude's "Directive" pattern tag, with the 32% across Claude.ai (Anthropic Economic Index, January 2026 report, November 2025 data), or with the 44% on Claude Code (Anthropic, April 2025) when the read is mostly Claude Code, counts coding sessions that never ran a test, and long sessions that opened with under 8 words.
- **Repeat work** (Reuse) shows the skills, scheduled tasks and connectors the history used, and the kinds of connector (email, calendar, meetings, chat, CRM, store, docs, from the tool names).
  It names the one that would take over work done by hand, in this order: a request typed on the same weekday 3 times or more, emails written with no email connector, meeting notes with no meeting-notes connector, or no skills in use.
  A connector that is connected and never called is no gap.
  With none of the three in use and nothing to take over, it has nothing to judge (`none`): 0 found, no score and no step.
- **Tools to connect** (Reuse) names the tool the person brings to Claude by hand most, with up to three more in its chart, and links its page in Claude, where they add it themselves (Michael, 2026-12-22).
  A tool counts from the person's own account: a link to a signed-in page of it, typed, pasted or opened by Claude in a browser, or an export of its records pasted in.
  A mention never counts, nor a link anyone can be sent, such as a Zoom link to join: people often mention a tool they do not use, or open a link someone else sent.
  It needs 3 conversations on 2 days, one of them in the last 60, and only the tool's name and which conversations are kept, never the link or the export.
  A tool that is connected, waiting for a sign-in, or already called is never suggested: the app records each session's connectors (`mcp_instructions_delta` and `deferred_tools_delta`).
  Those names go to Claude in `ask-claude.txt`, and the `page` step takes them out of the page.
  Claude then says whether each tool is the person's (`connect` in its answer), what it could do in it, and whether the directory still lists it, and may add up to two it finds there itself.
  With no answer from Claude, as on a page that reads a dropped folder, the count stands.
  It is never the story's change and Share never names it, and it says nothing about what a connector can change, since the person decides that in Claude.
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
- **Work Claude does in your tools** (Governance) lists the connectors Claude used, up to 20, each with its conversations and a bar of its look-ups and the calls that changed something (the first word in a tool's name that says so, whether it is written create-product, notion-create-pages or createJiraIssue).
  The page encourages people to go faster (Michael, 2026-12-22: the step used to be to make email, chat and the CRM ask before Claude sends or changes anything).
  So Claude finishing work in a tool goes well, and the card counts what it did there.
  The step, when there is one, names the tool Claude opened in the most conversations, three or more, and only looked things up in, and asks for the next piece of work: book the meeting, draft the reply, update the record.
  It is something to try, never a change or the story's, and the person marks nothing (Michael, 2026-12-21).
  Meeting notes and a connector of a kind the page does not know are never named in a step, since the page cannot say what Claude could finish there.
  A connector is named by its own name, or by the product its tools match when the app names it by an id; two installs of one product are one connector, and the app's own servers (the browser, the workspace, dispatch and the like) are none.
Hooks are not counted: the hook records in a history are mostly the desktop app's own, not ones the person set up.

The build lets the page link those pages (`GRADE_SOURCES`) and a connector's page in Claude, and only those, each opened by a click and carrying nothing from the read.

## Skills to make

The tab leads with one skill, the one to make first, and keeps the rest in rows that open (Michael, 2026-12-22: seven cards of the same size did not say where to start).
`skillPlan` in page.html puts them in order: requests the person retypes, then Claude's drafts, then agents, then work the page finds by topic, the most frequent first in each.
No work shows twice.
A retyped request that a skill already does (`coveredOf` in count.js) leaves the list, and work found by topic is left out when half of its conversations are behind something above it.
How you stack up reads `coveredOf` too, so its order to save retyped requests counts only the ones this tab offers.
Orange is what the person does now, and green is what the skill does for them; each kind of row has its sticker and pattern.
A phrase or a quoted request never stops on a small word (`phraseOf`, `quoteOf`).
Where Claude drafted no skill for a request, the row has no phrase to say and no steps: its text has Claude read the conversations and write the skill.
"Copy for Claude" is the one button on a skill, named for what it does.
The four steps are icons (Michael, 2026-12-18), and a copy marks the first one done and the next one current.
Where the browser blocks the copy, the text opens and is selected.
Every row to make is tagged Skill or Agent, and a count is said in words, "You typed this 7 times" (Michael, 2026-12-22: "7×" was unclear).
"Skills you already have" says how many skills the person uses regularly: each ran in the last 30 days and in the 30 days before.
It is one closed row with the skills that ran, the scheduled tasks, the saved skills with no runs, and the requests the person still types though a skill does them.
It opens by itself when there is no skill to make, under a line that says what makes one appear.
The tab has no sales pitch among the skills (Michael, 2026-12-18) and no link for a teammate (Michael, 2026-12-17).
The strip for SightLift comes after the last of them (Michael, 2026-12-22).

## The strips for SightLift

Each of the four tabs has one strip that says what SightLift does with that tab's idea for a whole team (Michael, 2026-12-22).
This takes the place of the rule of 2026-12-18, which kept the pitch to four places in the report.
The story and the start have no strip, and asking for a call stays with Talk to SightLift.

| Tab | The strip comes after | What it builds on |
|---|---|---|
| How you stack up | the Reuse band, or the last band when there is no Reuse band | work the person repeats |
| What you work on | the topics | the person's biggest topic |
| Skills to make | the skills to make, or the skills they have when there is none to make | skills that run in one person's Claude |
| Show your team | the full story | the person's badge |

- The first sentence is the person's own, from their read (`teamCta` in page.html). It says less when the read holds less, and it never says something is wrong that the read does not show.
- The second says what SightLift does for a team. The site's product pages must already say it, so a change to those pages is a reason to read these again. No numbers and no customers.
- Each links to sightlift.ai/for-companies with `src=work-with-ai` and nothing else. The link never carries a topic, a count or a badge.
- A strip sits outside every panel, share band and slide, so nothing a person copies or saves from Show your team has it.
- Its picture is an `img` in the page, never a background in the styles: each slide is drawn with a copy of the styles, so a background would go into every one.
- The headline is two lines at most, down to a 360px phone.
