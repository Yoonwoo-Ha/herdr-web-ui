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

The agent gives you an address and a code: open the address on any device, check the code and sign in
with GitHub or Google, then press **Add** for the PC in Ovis on a phone or computer signed in to that
account. The agent never takes a PC out of an account without asking you, never answers a question that is
yours (an **Add**, a code, a number), and never uses `sudo`.

## Keeping the skill at hand

The workspace skill points to offline guides for the SDK, agents, machines, orchestration,
browser control and recovery. Run `ovis sdk guide` to see the topics. The installed CLI
provides the guide text without adding files to your skills directory.

On a PC that runs Ovis, Ovis keeps this skill and the [ovis-workspace skill](../skills/ovis-workspace/SKILL.md) in
`~/.agents/skills` (Codex, OpenCode, pi, Gemini CLI and other agents read it) and, where Claude Code's folder exists,
in its skills folder (`CLAUDE_CONFIG_DIR`, else `~/.claude/skills`). With an existing Antigravity config it also installs them in `~/.gemini/config/skills`. It installs them on every start and after every
update, so each copy matches the running `ovis`, with that version in its frontmatter (`metadata.version`) and a
`.ovis-skill.json` record beside it. Only a copy with that record is Ovis's: one you edited, linked or put there
yourself (with the curl below, too) stays as it is, as does a skills folder linked out of your home, and Settings →
Agents says it is customized. When two Ovis of different versions run on one PC (the desktop app and the herdr
plugin), the later one's copy stays. Settings → Agents shows each skill's version beside the app's, with Install or
Update and Remove; in a terminal:

```bash
ovis skill status   # each copy, its version, and this Ovis's
ovis skill install  # install or update them now (and undo a remove)
ovis skill remove   # remove Ovis's copies; every Ovis of this PC keeps them removed until you install them again
```

On a PC without Ovis yet, put the skill there yourself. An agent that reads skills from a folder finds it there by
itself, so "set up Ovis on this PC" is enough:

```bash
# Claude Code
mkdir -p ~/.claude/skills/ovis-setup && curl -fsSL https://raw.githubusercontent.com/ovis-sh/ovis/main/skills/ovis-setup/SKILL.md -o ~/.claude/skills/ovis-setup/SKILL.md
# Codex, OpenCode and other agents that read ~/.agents/skills
mkdir -p ~/.agents/skills/ovis-setup && curl -fsSL https://raw.githubusercontent.com/ovis-sh/ovis/main/skills/ovis-setup/SKILL.md -o ~/.agents/skills/ovis-setup/SKILL.md
```

[INSTALL.md](../INSTALL.md) covers the same install step by step, with its options.
