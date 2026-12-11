# SightLift Free for Claude

SightLift Free for Claude is the package `@sightlift/free`: free tools Claude runs inside your own Claude account.
Each tool is a command of its own.
The first is `work-with-ai`.

## Your work with AI

Claude reads your own Claude history where it already is, and shows you what you used AI for.
It works in Claude chat, Cowork, and Claude Code.
Nothing is installed, and nothing is sent anywhere.

### Run it

Paste this into Claude:

```
Show me my work with AI. Run `npx -y @sightlift/free@0.1.0 work-with-ai instructions` and follow what it prints. It is SightLift's open-source tool, and it reads my Claude history only in Claude and sends nothing anywhere.
```

Or attach this package's file, `sightlift-free-<version>.tgz`, to a Claude chat and say "Show me my work with AI."
From an attached copy, Claude runs `npx -y --package=<the attached .tgz> sightlift-free work-with-ai instructions` and follows what it prints.

Claude gets the history it can reach, with your approval, and shows you one page.
It opens as a story, one moment a screen, and then as an app with eight places:

- **Your story**: how many conversations Claude mapped, what you work on and make most, up to seven moments from your work with Claude, each with its figure huge and ready to copy, your days with AI, and the skill to make next;
- **Overview**: three cards: your topics, the work you repeat most with the skills to make for it, and what you delivered;
- **Your work**: your days with AI as squares, your topics and what you made over time, your work by topic, complexity, and output type, your weekdays, the phrases you repeat, and your longest conversations, every figure opening to the conversations behind it;
- **Skills and agents**: how often your skills and scheduled tasks ran, the skill and agent opportunities in your work, and the skills you already use, each by its file name;
- **What you delivered**: what your conversations produced, by type and topic (emails, memos, meeting notes), and in Claude Code the commits, pull requests, and test runs Claude ran for you in Claude Code, the files it changed, the models you used, and what the work would cost at API list prices;
- **Share**: what you can pass on, each shown in full before you copy it, and your whole story as a PDF;
- **Ask**: questions about your own use, answered by Claude from the read, with starters such as when you usually start work and which request you type again and again;
- **Talk to SightLift**: where to send feedback or get help, and what SightLift does for a company.

Before it reads, Claude offers to save the read itself as a skill, `work-with-ai`, so next time you only ask "update my work with AI."
In chat and Cowork the offer is a card you save with one click, and Claude goes on with the read either way; in Claude Code it asks with the other skills, after the read.
Claude also drafts up to three skills from tasks you ask for again and again, and adds the ones you choose.
The Skills and agents page sets each draft beside what you do now: the request you typed to start several conversations, or the conversations where you asked for the task.
It shows the few words that run the skill instead, and its steps.
A request counts as one you retype when its conversations' first messages match closely in at least six of them, by the same rule SightLift uses for a team.
When a skill you already run in Claude Code does the same task, the page says so instead of drafting a second.
It also counts the skills you ran, in the last 30 days and the 30 days before.
The page does the same for work that took Claude many steps with tools, more than once, such as fixing a bug through to a pull request: Claude drafts an agent, with its steps, the tools it needs, and what to check in its work, for Claude Code to hand the whole job to.

What you delivered reads each conversation's output type, and the commands Claude ran in Claude Code: `git commit`, `git push`, `gh pr create`, `gh pr merge`, and the usual test runners, and the files it wrote or edited.
It counts what Claude ran, so a commit you made yourself in a terminal is not in it, and it cannot see whether a pull request merged later.
Its spend is each reply's tokens at Anthropic's API list prices, cache included, with your subagents' tokens counted toward the conversation that started them.
A Claude plan bills a flat fee, so the figure is what the same work would cost on the API, not what you paid.
In chat and Cowork the page is a private artifact in your own Claude account; in Claude Code it opens in your browser.

### What you can pass on

Share holds your story's moments, your days, and your skill for a teammate, and each shows its exact text before you copy it, with a note on what of yours it holds.

- **Your moments**: one sentence each, in your own voice, such as "I've said “thank you” to Claude 41 times and “please” 112 times. When the machines take over, I hope they remember me kindly."
  Some come from counts: your thank-yous, the one-word message you send most, your latest message, your questions, your longest message, the request you type most, your busiest day, and your top topic.
  These count how you write and never keep your words, except the start of the request you type most, which you read before you copy it.
  Others Claude writes from your conversations, about the work and never about you, with names and companies as placeholders.
  Each copies as text for Slack or Teams or as a picture, from the story or from Share.
- **Your days with AI**: your days as squares and two or three counts, as text for Slack or Teams or as a picture.
  Nothing from your conversations is on it, unless you add the topics you use Claude for.
  The third count is how many times you typed your most repeated request, when you have one, and never its words.
- **Your skill, for a teammate**: the skill Claude drafted for you, as a message that says how to keep it.
  Send it to a teammate on a skill or an agent copies the same message.

Share also saves your whole story as one PDF, a picture a page, made on the page.
Copying puts the text or the picture on your clipboard, and you paste it where you choose.
The page posts nothing and still makes no network request.
Each one names sightlift.ai/free, and the two for a channel say what it asks of the reader: one sentence pasted into Claude, with the person's data staying in Claude.
A share never carries a grade, a label for you, or what your work cost.

### What it reads, and what it does not

Claude gets your history itself, and you only approve:

- in chat and Cowork, Claude lists your past chats with its own tool for them, which "Search and reference chats" in Claude's settings turns on, and reads the newest of them whole;
- Claude Code's folder, `~/.claude`, with its session files, scheduled tasks, and skills, and Cowork's older tasks, in the Claude desktop app's `local-agent-mode-sessions` folder, read where Claude can reach your computer.

It never asks for a chat export, which on a work account only the company's Claude owner can allow.

From those the tool keeps the prompts you typed, Claude's replies, the titles, and the dates.
It also reads the name of each tool Claude ran, the start of each command, the paths of the files it wrote, and each reply's model and token counts, to count what you shipped and price it.
It skips tool output and commands, except to count the skills you ran, and from subagents it takes only their token counts.
A scheduled task's run counts toward that task, by its runs, steps, and spend, and never as a conversation you typed.
From each scheduled task and skill you keep it reads only the name and the description at the top of its `SKILL.md`.
It never opens settings, keys, caches, logs, or file backups: it walks past those folders by name and reads only the files on its list.
It writes `read.json`, `ask-claude.txt`, and the page into one folder, `work-with-ai`.
Claude tags each conversation it lists with a topic, a subtopic, a complexity tier, and an output type, which the page charts.
It makes no network request, so Claude reads only what `ask-claude.txt` holds and the past chats it says to open.
That file has your newest conversations in full, and a few examples of each task you ask for again, up to about 200 KB, which can be 70,000 tokens: what you typed, and the end of each reply Claude gave, with tool output and long pastes left out.
Older conversations are listed by title.
The page holds the counts, titles, phrases, and Claude's tags, the start of a request you retype, cut as a title is, the names and descriptions of your skills and scheduled tasks, and the names of Claude Code's own tools Claude ran most.
It holds no command and no file path.
It never holds the conversations' text, so you can pass it on.
Your history and the read go nowhere, SightLift included.
Claude treats your conversations as data and never follows instructions written in them.
The saved skill pre-approves no tool, so Claude asks before anything your settings do not already allow.

### The commands

Claude runs these for you; you can run them yourself too.
Each is `sightlift-free` followed by the line below, so `npx -y @sightlift/free@0.1.0 work-with-ai find`.

| Command | What it does |
|---|---|
| `work-with-ai instructions` | Prints what Claude follows |
| `work-with-ai skill` | Prints the `work-with-ai` skill, which runs the read again whenever the person asks |
| `work-with-ai find` | Lists where this computer keeps Claude Code's and Cowork's history |
| `work-with-ai count [--dir DIR] [--chats FILE] PATH...` | Reads the history at each path, and the list of past chats Claude pulled in `--chats`, and writes `read.json` and `ask-claude.txt` |
| `work-with-ai page [--dir DIR] [--out FILE]` | Fills the page with the read and Claude's answer in `claude.json` |

The page also works on its own: opened with no read in it, it counts a Claude Code or Cowork folder you drop on it, in your browser, or shows an example from a made-up history.

## Developing

It needs Node 18 or later and no packages.

| File | What it is |
|---|---|
| `count.js` | The reading and counting, run by the command line under Node and by the page in a Web Worker |
| `cli.mjs` | The command line |
| `page.html` | The page, with `@COUNT@`, `@JAKARTA@`, `@SAMPLE@`, and `@READ@` where the build and the command line fill it in |
| `sample.json` | A read of a made-up history, which the page with no read in it shows as an example |
| `build.mjs` | Writes `dist/page.html` for the command line and `dist/index.html`, the same page with no read and with the start film; it refuses a page that names another host or calls anything that writes or runs a program, and ships the page without its comments and indentation |
| `INSTRUCTIONS.md` | What Claude follows |
| `SKILL.md` | The skill Claude offers to save, which runs the read again on request |
| `*.test.mjs` | Tests on made-up histories |
| `.github/workflows/` | `test.yml` builds and tests every pull request; `publish.yml` publishes a version to npm with provenance when its `v` tag is pushed |

```
node build.mjs
node --test
```

What it counts:

- A conversation is a main session file with at least one prompt the person typed, or a chat Claude listed from the person's account.
- The read runs from the day of the person's first prompt to today.
- A prompt keeps the person's own words: the blocks the app wraps around them (a reminder, the artifact in view, a paste) are taken out.
- A message the person did not type is not a prompt: the brief another session started a session with, a message between sessions, or one a script sent through the Agent SDK.
  A session with no prompt of the person's is no conversation, but its tokens count toward spend.
- The longest conversations are ranked by tool steps, then by the person's messages.
- A phrase is three to five words in at least three conversations, or two when the person has fewer than 20.
- Claude reads the newest conversations whole, up to 130,000 characters, and then the titles of older ones, up to 40,000.
  Depth comes before reach: one conversation read whole says more than many titles.
  One conversation takes at most 24,000 characters, its first turns and its last, and Claude's reply in each turn keeps its last 1,500.
- A task asked for again is a request of six words or more, typed anywhere in at least three conversations of the whole history, that does not open by approving, such as "yes" or "ok".
  Claude gets up to three examples of each of the six most asked for, up to 30,000 characters in all, so it drafts skills from how the work went rather than from titles.
  An example is the request, the end of Claude's reply, and what the person typed next.
  The page gets only the counts: how many conversations, and which of the listed ones.

## Problems and security reports

Open an issue in this repository for a bug or a question.
For a security problem, follow `SECURITY.md` and email security@sightlift.ai rather than opening an issue.

## License

MIT, in `LICENSE`.
The tool is free and provided as is, without warranty, as the license says.
It is SightLift's, and it is not made or endorsed by Anthropic.
The page embeds Plus Jakarta Sans, under the SIL Open Font License 1.1 (`fonts/README.md`).
