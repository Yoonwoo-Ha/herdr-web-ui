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

Ovis installs [ovis-workspace](../skills/ovis-workspace/SKILL.md) and [ovis-setup](../skills/ovis-setup/SKILL.md).
Use **Settings → Agents** or `ovis skill status` to see their locations and versions.
`ovis skill remove` stops automatic installation. `ovis skill install` restores it.
[Customized copies](../apps/host/services/agent-skills.test.ts) remain yours to update.
Run `ovis sdk guide` for offline help.

On a PC without Ovis yet, put the skill there yourself. An agent that reads skills from a folder finds it there by
itself, so "set up Ovis on this PC" is enough:

```bash
# Claude Code
mkdir -p ~/.claude/skills/ovis-setup && curl -fsSL https://raw.githubusercontent.com/ovis-sh/ovis/main/skills/ovis-setup/SKILL.md -o ~/.claude/skills/ovis-setup/SKILL.md
# Codex, OpenCode and other agents that read ~/.agents/skills
mkdir -p ~/.agents/skills/ovis-setup && curl -fsSL https://raw.githubusercontent.com/ovis-sh/ovis/main/skills/ovis-setup/SKILL.md -o ~/.agents/skills/ovis-setup/SKILL.md
```

[INSTALL.md](../INSTALL.md) covers the same install step by step, with its options.
