# Ovis

Browser UI for the herdr terminal multiplexer: a React 19 + libghostty client (`apps/web/src/`), a Bun
backend (`apps/host/`) that bridges herdr's unix-socket API, and the wire contract both import
(`packages/protocol/`). herdr owns every pty, scrollback and agent state; this app is only a bridge.

## Terminal first

Keep the agent's native launch, daemon, permissions and recovery behavior by default. Chat must
work with the running terminal. A change of backend requires explicit opt-in. Keep Chat discovery
off the terminal input and output paths. If the conversation is ambiguous, offer Terminal and
hold actions bound to an unverified target. Test new launches, resumes and runtime moves.
See [the launch decision](docs/decisions/0011-terminal-first.md) and [session controls](docs/native-sessions.md).

## Machines

- This PC is `home-server` on Tailscale. Its "herdr main" test app is
  `https://home-server.tail1e211e.ts.net:17421` (user unit `herdr-web-main.service`).
- Mac and iOS Simulator: `ssh eamac`.
- Windows: `ssh winvm`, one run at a time. `winvm reset`, `winvm start` and `winvm release` manage
  it, and CI's runner `ovis-winvm-runner` holds its lease while it runs.
- The MacBook Pro (`ssh macbook`, `ssh mymac`) and `home-window` are the owner's own machines and
  are not automated.
