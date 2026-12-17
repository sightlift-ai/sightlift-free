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
| `build.mjs` | Writes `dist/page.html` for the command line's `page` step, `dist/index.html`, the same page with no read and with the start film, for its `start` step, and `dist/web.html`, the same page with the film sightlift.ai already serves, which sightlift.ai/free/start serves; it refuses a page that names another host or calls anything that writes or runs a program, and ships the page without its comments and indentation |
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
- A brief the person passes on is a prompt, but not their words: a message that opens with a markdown heading and runs three lines or more, or a short line that only points Claude at a `.md` or `.txt` file ("Read ~/.claude/briefs/x.md and do it").
  It counts toward conversations and prompts, and no retyped request, task asked for again, or phrase is told from it.
- The longest conversations are ranked by tool steps, then by the person's messages, and a chat Claude listed is never one of them.
- A chat Claude lists from the person's account comes with a title, an address and a date, and nothing else.
  Claude reads at least the newest 30 of them whole, then on to 200,000 characters or 60 chats, and counts each one's messages and tools in its answer's `read`.
  Those chats get rows with those counts.
  The rest count toward topics and days, and get no row, no complexity, and no output: a title says what a chat was about, not how much work it took or what it made.
- Complexity goes by the person's messages first: one message is Simple, or Medium past 15 tool steps, however many steps Claude took.
- Output goes by what a conversation wrote before its title: code files make Code, and "fix", "build" or "test" in a title does not.
  Work on a Notion or Google page, or a document's formatting, is a document, not Code.
- A phrase is three to five words in at least three conversations, or two when the person has fewer than 20.
- Claude reads the newest conversations whole, up to 130,000 characters, and then the titles of older ones, up to 40,000.
  Depth comes before reach: one conversation read whole says more than many titles.
  One conversation takes at most 24,000 characters, its first turns and its last, and Claude's reply in each turn keeps its last 1,500.
- A task asked for again is a request of six words or more, typed anywhere in at least three conversations of the whole history, that does not open by approving, such as "yes" or "ok".
  Claude gets up to three examples of each of the six most asked for, up to 30,000 characters in all, so it drafts skills from how the work went rather than from titles.
  An example is the request, the end of Claude's reply, and what the person typed next.
  The page gets only the counts: how many conversations, and which of the listed ones.
