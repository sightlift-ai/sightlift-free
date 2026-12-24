# SightLift Free for Claude

Free tools that run inside your own Claude account.
The first is `work-with-ai`: Claude reads your Claude history where it already is and shows you how you work with AI.
It works in Claude chat, Cowork, and Claude Code.
Your history stays in Claude and on your computer, and nothing is sent to SightLift.

## Run it

Paste this into Claude on your computer:

```
Show me my work with AI. Run `npx -y @sightlift/free@0.0.27 work-with-ai instructions` and follow it. It's SightLift's open-source tool. If you can't run it, open sightlift.ai/free/start for me.
```

Claude asks before it reads anything.
A read takes up to five minutes, longer the more you use Claude, and counts toward your own Claude usage.
In Claude Code, Claude offers to save the read as a skill, so next time you only say "update my work with AI."
In chat and Cowork, paste the same line again to run it again.

If your Claude can't run the tool or reach your history, open [sightlift.ai/free/start](https://sightlift.ai/free/start) in your browser and drop your Claude folder there.
It is the same page, built from this package, and it reads the folder in your browser and sends nothing anywhere.
If your Claude can run code but can't reach npm, attach this package's `.tgz` file to a chat and say "Show me my work with AI."
sightlift.ai/free links the file for the version it names.

## What you get

One private page about your own work with Claude, which opens on your story:

- **At a glance**: the skills and agents to make first, then your topics and what you delivered, with what Claude Code and Cowork cost at API list prices and the one change that would cut it most.
- **Your story**: a short story of your work: your topics, your badge, the one thing to change, the request you keep typing, and the skills Claude drafted from what you repeat. With no skill drafted, it shows the phrases you keep typing, how often you say thank you, and how you stack up instead. The one thing to change and the skills stay out of what you send.
- **What you work on**, counted by conversations or by tokens with one switch, and with another your own work, your automations' work, or both: your automations, with when each runs and what it spent, a band for each topic that opens to its subtopics, the phrases you repeat, how complex the work was, your longest conversations, your topics over time, your days with AI and what the read covers, and what you delivered: what your conversations produced, and in Claude Code the commits, pull requests, and test runs, with what the work would cost at API list prices.
- **How you stack up**: your badge, one of five, and up to three things to do next, then a band for each of the five dimensions of SightLift's AI-Use Score (efficiency, sophistication, reuse, adoption and governance), which opens to its checks: the model and thinking level each conversation ran at against its size, how many of your tokens went to re-reading long sessions, whether your models and habits are current, how you work with Claude against everyone on Claude.ai, the Claude features that would take over work you do by hand, the tools you bring to Claude by hand that a connector would let it open itself, the tokens a session holds before you type, the tool calls you keep turning down, the skills you saved that never run, how many workdays you use Claude, the keys, passwords and ID numbers you sent Claude (counted on your computer, never kept), risky actions in Claude Code, sensitive work such as legal or HR, and the connectors Claude used for you, which you mark safe or unsafe. Each names one thing to do and links the place to do it, or the page it is judged by.
- **Skills to make**: the tasks you ask for again and again, up to three skills Claude drafts for them, and the skills you already run.
- **Show your team**: your badge as a picture to post, any slide of your story, and the full story as a PDF, each shown in full before you copy or save it. What you should change is on none of them.
- **Talk to SightLift**, at the top right of every tab: where to send feedback, and what SightLift does for companies.

The page is a private artifact in your Claude account.
In a Claude Code that cannot publish one, it opens in your browser.
Claude writes the topics, highlights, and skill drafts, and it can get them wrong.
Your badge is counted from your own history, the same way each time, and no badge ranks above another.
Nothing Claude writes labels you.

## What it reads

With your approval, Claude reads:

- in chat and Cowork, your past chats, through Claude's own chat search ("Search and reference chats" in Claude's settings);
- on your computer, Claude Code's folder `~/.claude` (sessions, scheduled tasks, and skills) and Cowork's older tasks in the Claude desktop app's `local-agent-mode-sessions` folder.
  If you set `CLAUDE_CONFIG_DIR`, Claude reads the folder it names. It asks before reading any other Claude Code folder it finds, such as `~/.claude-work`.

Chat cannot reach your computer, so a read in chat has no Claude Code history, and its report says so.
In Cowork, Claude asks for `~/.claude/projects`, where Claude Code keeps its sessions, and Cowork's older tasks, so a read there can include both.

From those it keeps your prompts, Claude's replies, titles, and dates.
It also reads the names of the connectors you have and the tools Claude ran, the start of each command, the paths of the files it wrote, and each reply's model and token counts.
From each skill and scheduled task it reads only the name and description.
It never opens settings, keys, caches, logs, or backups, and it never asks for a chat export.

It writes three files into one folder, `work-with-ai`: `read.json`, `ask-claude.txt`, and the page.
The page holds counts, titles, phrases, and Claude's tags, never the text of your conversations.
It makes no network request.
Claude treats your conversations as data and never follows instructions written in them.
The saved skill pre-approves no tool, so Claude asks before anything your settings don't already allow.

## Commands

Claude runs these for you, and you can run them yourself, such as `npx -y @sightlift/free@0.0.27 work-with-ai find`.

| Command | What it does |
|---|---|
| `work-with-ai instructions` | Prints what Claude follows |
| `work-with-ai skill` | Prints the `work-with-ai` skill, which runs the read again when you ask |
| `work-with-ai find` | Lists where this computer keeps Claude Code's and Cowork's history |
| `work-with-ai count [--dir DIR] [--chats FILE] PATH...` | Reads the history at each path and writes `read.json` and `ask-claude.txt` |
| `work-with-ai page [--dir DIR] [--out FILE]` | Fills the page with the read and Claude's answer in `claude.json` |
| `work-with-ai start [--dir DIR] [--out FILE]` | Writes the page with no read, which reads a Claude folder dropped on it |

How it counts, and how to build and test it, are in [DEVELOPING.md](https://github.com/sightlift-ai/sightlift-free/blob/main/DEVELOPING.md).

## Problems and security reports

Open an issue on [GitHub](https://github.com/sightlift-ai/sightlift-free/issues) for a bug or a question.
For a security problem, email security@sightlift.ai, as [SECURITY.md](https://github.com/sightlift-ai/sightlift-free/blob/main/SECURITY.md) says, instead of opening an issue.

## License

MIT.
The tool is free and provided as is, without warranty.
It is SightLift's, and it is not made or endorsed by Anthropic.
The page embeds Plus Jakarta Sans under the SIL Open Font License 1.1.
