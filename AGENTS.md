# Ovis

Browser UI for the herdr terminal multiplexer: a React 19 + libghostty client (`src/`), a Bun
backend (`server/`) that bridges herdr's unix-socket API, and the wire contract both import
(`shared/`). herdr owns every pty, scrollback and agent state; this app is only a bridge.

These files hold only the traps the code and tests do not show. Setup and the checks are in
[CONTRIBUTING.md](CONTRIBUTING.md); the release steps and the settings made once outside the
repository are in [docs/development.md](docs/development.md). Code conventions (imports, CSS tokens, i18n entries, fixed
sleeps, wording, icons) are enforced by the `conventions.test.ts` files, whose failures say what
to change. Also read [server/AGENTS.md](server/AGENTS.md) and [src/AGENTS.md](src/AGENTS.md).

## Bridge traps
- herdr closes its socket after each answer; only `events.subscribe` stays open, and a second
  subscribe on it is ignored, so reopen with the full set.
- Never rebuild an attached terminal from `pane.read`: the attach stream is the truth. Only a
  mirrored pane (Windows, or no PTY host: the Rust host cannot run there) is drawn from
  `pane.read`, so never assume a pty exists.
- Nothing the user typed is sent automatically after a disconnect: it waits in a draft until the
  user sends or discards it.
- Prompt answers go through `POST /api/pane/prompt/answer`, never guessed digit keys.

## Tests and QA
- Tests, screenshots and recordings never touch the user's herdr session or real state: they use
  the demo or the isolated test session.
- An Ovis server an agent starts for someone to open binds to this PC's Tailscale address
  (`HOST=$(tailscale ip -4) PORT=<free port> bun run server`), never `0.0.0.0`. Moving a port that
  `tailscale serve` already fronts to the Tailscale address breaks that HTTPS address.
- The maintainer's "herdr main" test app (`https://home-server.tail1e211e.ts.net:17421`, user unit
  `herdr-web-main.service`) serves the latest main by itself.
- Mac and iOS Simulator checks run on `ssh eamac` only, in a fresh `git clone` in `/tmp` that is
  deleted afterwards. Never drive the MacBook Pro (`ssh macbook`, `ssh mymac`): automation there
  takes over the maintainer's keyboard and focus.
- Native Windows checks run on `ssh winvm` only, one run at a time, never on `home-window` (the
  maintainer's own PC):
  `ssh winvm "pwsh -File C:\ProgramData\winvm\Invoke-InSession.ps1 -Command '& C:\ProgramData\winvm\pr-check.ps1 -Pr <N>'"`.
  When a run leaves state behind, `winvm reset`, then `winvm start`.
  CI's runner holds the VM's lease while it runs (`winvm status` says `ci-winvm-runner`): stop it
  with `systemctl --user stop ovis-winvm-runner` (it finishes a job in progress), take the lease,
  and `systemctl --user start ovis-winvm-runner` after `winvm release`.
- On this PC `/tmp` is a tmpfs capped at about a million files (inodes), which clones and test runs
  use up: run checks and review checkouts with `TMPDIR=$HOME/.cache/ovis-tmp/<name>` (create it
  first, delete it when done).

## Maintainer workflow
- A merge goes through `pr-merge <PR>` only (`pr-merge --help`; `--check` prints the gates and
  merges nothing). It never passes `--admin`.
- A release waits for the maintainer's go.
- Never push a `v*` tag by hand: installed updaters act on tags alone.
- Remove a worktree with `herdr worktree remove --workspace <id>`, never `git worktree remove`.
- Everything written to git and GitHub (commits, branches, PRs, reviews, issues, changelog
  fragments) is in English.
