# Set up a PC with a coding agent

A coding agent on a new PC (Claude Code, Codex, any agent with a shell) can install Ovis there, leave it
running and add the PC to your Ovis account, with nothing for you to type on that PC. It follows the
[ovis-setup skill](../skills/ovis-setup/SKILL.md), which it reads from this repository.

## What to give it

Your account's id: **Settings → PCs & devices → Manage account → Account ID** in the Ovis app, or `ovis status` on a PC
already in your account. Paste this to the agent on the new PC, with your id in place of the brackets:

> Set up Ovis on this PC and add it to my Ovis account, following
> https://github.com/ovis-sh/ovis/blob/main/skills/ovis-setup/SKILL.md. My account id is `<id>`.

## What happens

The agent runs the one-line installer in the background with your id (on Linux and macOS `install.sh
--add --account <id>`, on Windows `install.ps1 -Add -Account <id>`). The installer leaves Ovis running and
adds the PC with a sign-in: the agent gives you an address and a code, you open the address on any device,
check the code and sign in with GitHub or Google, then press **Add** for the PC in Ovis on a phone or
computer signed in to that account. Then the agent checks the PC with `ovis status --json` (the account it
is in, and its relay online) and tells you what runs.

When something goes wrong, it says what in one line and does what the skill says for it: a sign-in or
**Add** that did not come within 10 minutes gets a new code, and a PC already in another account waits for
your word.

The agent never takes a PC out of an account without asking you, never answers a question that is yours
(an **Add**, a code, a number), and never uses `sudo`.

## If you already have an invite line

The Ovis apps no longer make invites. If you already have an invite line (one line that starts with
`ovis-join:1:`, which works once, for 15 minutes), add `The invite is <the line>.` to the message above: the
PC then joins with no sign-in. The agent puts the line in a file only your user can read, runs the installer
with it (`install.sh --join-file <file> --account <id>`, on Windows `install.ps1 -JoinFile <file> -Account
<id>`), never shows the line again, and deletes the file when it is done. An invite that asks for **Add**
shows a card on your devices: the agent tells you to press it. An invite that no longer works is not asked
for again: the agent adds the PC with a sign-in as above.

## Keeping the skill at hand

An agent that reads skills from a folder finds it there by itself, so "set up Ovis on this PC" is enough:

```bash
# Claude Code
mkdir -p ~/.claude/skills/ovis-setup && curl -fsSL https://raw.githubusercontent.com/ovis-sh/ovis/main/skills/ovis-setup/SKILL.md -o ~/.claude/skills/ovis-setup/SKILL.md
# Codex, OpenCode and other agents that read ~/.agents/skills
mkdir -p ~/.agents/skills/ovis-setup && curl -fsSL https://raw.githubusercontent.com/ovis-sh/ovis/main/skills/ovis-setup/SKILL.md -o ~/.agents/skills/ovis-setup/SKILL.md
```

[INSTALL.md](../INSTALL.md) covers every other way to install, step by step.
