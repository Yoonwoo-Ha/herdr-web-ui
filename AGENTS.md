# Ovis

Browser UI for the herdr terminal multiplexer: a React 19 + libghostty client (`src/`), a Bun
backend (`server/`) that bridges herdr's unix-socket API, and the wire contract both import
(`shared/`). herdr owns every pty, scrollback and agent state; this app is only a bridge.

## Machines

- This PC is `home-server` on Tailscale. Its "herdr main" test app is
  `https://home-server.tail1e211e.ts.net:17421` (user unit `herdr-web-main.service`).
- Mac and iOS Simulator: `ssh eamac`.
- Windows: `ssh winvm`, one run at a time. `winvm reset`, `winvm start` and `winvm release` manage
  it, and CI's runner `ovis-winvm-runner` holds its lease while it runs.
- The MacBook Pro (`ssh macbook`, `ssh mymac`) and `home-window` are the owner's own machines and
  are not automated.
