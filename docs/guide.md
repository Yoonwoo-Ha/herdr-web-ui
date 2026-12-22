# User guide

[← README](../README.md) · [Quick start](#quick-start) · [Ovis and herdr](#how-ovis-fits-with-herdr) · [Supported agents](#supported-agents) · [Features](#features) · [Phone](#on-your-phone) · [Remote PCs](#remote-pcs-over-ssh) · [Access and safety](#access-and-safety) · [Configuration](#configuration) · [Updates](#updates) · [Keyboard shortcuts](#keyboard-shortcuts) · [How it works](#how-it-works) · [FAQ](#faq)

Install, connect and use Ovis on your desktop and phone.

## A look around

<table>
  <tr>
    <td colspan="2"><img src="media/look-chat.png" alt="Chat view of a Claude Code pane: its &quot;Worked for 2m 36s&quot; block opened into Grep, Read, Edit, Write and Bash rows, above a Markdown answer with a code block and a link."></td>
  </tr>
  <tr>
    <td colspan="2" align="center"><b>Chat</b>: the agent's own transcript, each turn's work folded into one line you can open</td>
  </tr>
  <tr>
    <td width="50%"><img src="media/look-prompt.png" alt="A Codex pane waiting for input: an &quot;Allow command?&quot; card for git push with its three options, answered from the chat."></td>
    <td width="50%"><img src="media/look-terminal.png" alt="Terminal view of a shell pane: git history and a passing bun test run in the live herdr terminal."></td>
  </tr>
  <tr>
    <td align="center"><b>Answer prompts</b>: approvals and questions become cards, answered from the chat</td>
    <td align="center"><b>Terminal</b>: the same pane, live, through<br><code>herdr terminal attach</code></td>
  </tr>
</table>

<p align="center">
  <img src="screenshots/demo-mobile.gif" width="219" alt="Phone demo: scrolling a chat, opening the session list, approving a Codex command, the terminal with its key bar, and typing a message.">
  <img src="screenshots/mobile-chat.png" width="200" alt="Phone chat view of a Claude Code pane.">
  <img src="screenshots/mobile-terminal.png" width="200" alt="Phone terminal view with the Esc, Tab, Ctrl, arrow and Ctrl+C key bar.">
  <img src="screenshots/mobile-sessions.png" width="200" alt="Phone session list with Claude Code, Codex, gjc, omo and shell panes and their live status.">
</p>

<details>
<summary><b>▶ Watch the demos in HD</b> (desktop 1920×1200, phone 1080×1920)</summary>

https://github.com/user-attachments/assets/4ca73671-ebfc-4c18-b8f2-99331abf9fa7

https://github.com/user-attachments/assets/2f030569-1004-425e-835d-9e775ec6e4c8

</details>

## Quick start

> **Want a look first?** [Try it in your browser](https://ovis.sh/demo/): the app on a fictional session, nothing to install. Nothing in it is live.

> **Setting it up with a coding agent?** Point it at [INSTALL.md](../INSTALL.md), a step-by-step guide written for agents.

**With the desktop app, in four steps:**

1. **Get the app** for [Mac](https://ovis.sh/Ovis-mac-arm64.dmg) ([Intel](https://ovis.sh/Ovis-mac-x64.dmg)), [Windows](https://ovis.sh/Ovis-win-x64.exe) or [Linux](https://ovis.sh/Ovis-linux-x64.deb) (Debian or Ubuntu, x64; [all builds](#the-desktop-app) has the others). It needs nothing else.
2. **Open it and start an agent.** The app runs terminals of its own: **New workspace** starts Claude Code, Codex or another agent installed on this computer, in a folder you pick.
3. **Add this PC to your account.** Open **Settings → PCs & devices → Add a connection → Ovis relay**, sign in with GitHub, Google or Apple, and choose **Add this PC to my account**.
4. **Open it on your phone.** Get the [iPhone app](https://apps.apple.com/app/id6824664162) or the [Android app](https://play.google.com/store/apps/details?id=sh.ovis.app), or open [app.ovis.sh](https://app.ovis.sh) in any browser, sign in to the same account and open this PC.

Stuck? [The desktop app](#the-desktop-app) has the details, [Through an account](#through-an-account) the sign-in, and [Support](https://ovis.sh/support/) the rest.

### With herdr or the Herdr app

To see the terminals you already have in herdr or the Herdr app, set Ovis up beside it instead.

**1. Install it** with one line, on Linux (x64, arm64) or macOS:

```bash
curl -fsSL https://ovis.sh/install.sh | sh
```

It does, in order, only what is not done yet:

- **The runtime.** Where herdr (its program, its config or its socket) or an earlier Ovis plugin is on the PC, Ovis runs on [herdr](https://github.com/herdrdev/herdr) 0.9.3+, installed when it is missing, for your user only and without sudo, into `~/.local/bin`. On a fresh PC with neither, it runs on herdr-core instead: the one already there (the Herdr app's included; the Herdr app with no herdr-core answering takes herdr and never makes it download one), or herdr-core 0.1.23 installed into `~/.local/bin` (checked against a pinned checksum, no sudo), started at login by a user service (or once, with `--no-service`), with no herdr plugin. On supported releases its first start has the server save herdr-core as **Settings > Runtime**'s choice, so the PC stays on it when herdr shows up later; **Settings > Runtime** shows which one runs and changes it.
- **The app**: the latest release's compiled server, in `~/.local/share/ovis`, taken only once the release's signature and checksums verify. It needs no Bun or Node. On herdr, the installer links it into herdr, which starts it along with itself, on `127.0.0.1:7317`, following the socket of the current herdr session. Terminals run on the Rust PTY host each release ships; where it cannot run, panes are mirrored, and the server's log says why. `OVIS_REF=<branch>` or `OVIS_FROM_SOURCE=1` installs from source instead, with Bun (into `~/.bun`).
- **herdr, running.** When herdr is not running, the installer starts its server headless, and the app with it, and sets up what starts herdr again: on a Linux PC used without a desktop, the user service `ovis-herdr` (`systemctl --user`), where lingering is on or can be turned on without a password, so herdr starts at boot and runs after you log out; on a Mac, the `sh.ovis.herdr-server` LaunchAgent, at login. Elsewhere (no lingering, a Linux desktop, no service manager, or `--no-service` / `OVIS_NO_SERVICE=1`), it starts herdr once, sets up nothing, and its last lines say what starts herdr after a restart. The service never stops herdr, and terminals herdr opens get its environment: your PATH as the installer saw it, not what your login profile exports. A herdr that already runs is left as it is. The [Uninstall](#uninstall) steps remove the service.
- **The phone address.** When Tailscale runs on this PC, it serves the app to your tailnet (`tailscale serve`, see [On your phone](#on-your-phone)), tells you the command that undoes it, and prints the address as a QR code. Without Tailscale, it says what to set up.
- **The app in your browser.** On a new install, on a PC with a desktop, it opens `http://127.0.0.1:7317`: click **Install** in the address bar to add the app. In CI, over SSH, or with `OVIS_NO_OPEN=1` it prints the address instead; over SSH, with the tunnel to run from your own computer, `ssh -L 7317:127.0.0.1:7317 <this-pc>`.

Run it again at any time, for example after setting up Tailscale: it keeps what is there and prints the address and QR code again.

<details>
<summary>Other ways to install</summary>

**On Windows** (x64), in PowerShell: `irm https://ovis.sh/install.ps1 | iex`. It needs Git for Windows, installs herdr when it is missing and the release's compiled server, for your user only, with no administrator and no Bun. Where herdr is not running, it starts herdr's server with no window, and the app with it, and sets herdr to start at your sign-in (**Ovis** in Task Manager's Startup apps). Signing out of Windows ends herdr with every terminal in it; lock the PC instead. `-Help` lists its options; [INSTALL.md](../INSTALL.md) describes them.

**From a checkout**, for developing Ovis:

```bash
git clone https://github.com/ovis-sh/ovis.git
cd ovis
bun install
bun run start
```

You need herdr 0.9.3+, running, and Bun 1.5+, and for attached terminals the Rust PTY host (`cargo build --release --manifest-path crates/pty-sidecar/Cargo.toml`, or `bun scripts/pty-sidecar.ts install` on a release tag); without it, panes are mirrored. It talks to `~/.config/herdr/herdr.sock` unless `HERDR_SOCKET` says otherwise.

</details>

**2. Open it** at **http://127.0.0.1:7317**. The installed app belongs to that exact address: `localhost:7317` is another address to the browser. Every workspace of your herdr session is a row in the sidebar, as in herdr's own; its tabs are a strip over the pane area, and the active tab shows all its split panes together. Start an agent with **New workspace**, or add a tab with **New tab** (the strip's `+`, a tab's right-click menu, or the command palette). Right-click a tab, a pane or an agent's row for its actions (rename, move, split, zoom, swap, **Bring pane here…**, close); on a phone, the selected tab's **⋯** has them. Drag a tab to reorder it, and drag the line between two panes to resize them. A tab's menu also has **Pin tab**, which keeps the tab first in the strip as its icon and status alone on every device of this server, and **Close other tabs** and **Close tabs to the right**, which ask first, close only the tabs that were there when the menu opened, and leave pinned tabs and tabs holding a locked agent open. Closing a pinned tab asks first too. Each pane keeps its own Chat/Terminal view and unsent draft. Turn on Settings → Appearance → **List switch atop the sidebar** for a switch between **All**, **Workspaces** and **Agents**.

To see two panes side by side, drag a workspace row, an **Agents** row, a tab or a pane's title onto the left or right half of the pane area. Within one tab, drop a pane's title on another pane's title to swap them, or on another pane's body or edge to move it beside, above or below that pane, up to four at once.

A tool that starts background workers or subagents can keep them out of the way: tag each such
pane with `herdr pane report-metadata <pane_id> --source <id> --token role=background`. The
**Agents** list then shows those panes, and the helpers they start, after the others under
**Background agents**, folded at first. A background agent that asks a question moves up with the
others until it is answered. Workspaces can be set apart the same way: tag each one with
`herdr workspace report-metadata <workspace_id> --source <id> --token role=background`, and turn on
**Settings > Appearance > Background workspaces apart** (off by default) to list them under
**Background workspaces**.

To close several agents at once, Cmd-click (Ctrl-click off a Mac) or Shift-click their rows in the
**Agents** list, then right-click one of them and choose **Close N agents**: it asks once, saying
how many are still working or waiting for you.

**3. Take it with you.** Scan the installer's QR code with a phone signed in to the same Tailscale account, then install the app from the browser. No Tailscale? Turn on the [Ovis relay](#through-the-ovis-relay) and scan its QR code instead. See [On your phone](#on-your-phone).

### The desktop app

The desktop app carries everything Ovis needs: the Ovis server, herdr-core (`hc`) for its terminals, and Bun to run the server. Nothing else has to be installed, not even herdr.

- **Mac:** [Apple silicon](https://ovis.sh/Ovis-mac-arm64.dmg) or [Intel](https://ovis.sh/Ovis-mac-x64.dmg); drag it to **Applications**.
- **Windows (x64):** [Ovis-win-x64.exe](https://ovis.sh/Ovis-win-x64.exe); run it. If Windows shows **Windows protected your PC**, choose **More info** → **Run anyway**.
- **Linux:** on Debian or Ubuntu, the `.deb` for [x64](https://ovis.sh/Ovis-linux-x64.deb) or [arm64](https://ovis.sh/Ovis-linux-arm64.deb) (`sudo apt install ./Ovis-linux-*.deb`); elsewhere the AppImage, [x64](https://ovis.sh/Ovis-linux-x64.AppImage) or [arm64](https://ovis.sh/Ovis-linux-arm64.AppImage) (`chmod +x Ovis-linux-*.AppImage`).

Its terminals are its own. The app starts a herdr-core of its own (the session `ovis`), apart from herdr's sessions and from the Herdr app's terminals, so it shows neither of those: to see them in Ovis, install with the one line above instead ([Herdr app terminals](#herdr-app-terminals)). Closing the window leaves Ovis running in the tray, so a phone or a browser keeps reaching it; **Quit Ovis** there stops the server, and the terminals keep running for the next start. A phone connects as with any other install ([On your phone](#on-your-phone)). [apps/desktop/README.md](../apps/desktop/README.md) has the rest: where the app keeps its files, its tray menu and its updates.

### In a terminal

**The phone address, again:** run the one-line installer again. On a PC where the app is installed it installs nothing and prints the address and its QR code, serving the app to your tailnet first if nothing does yet. From a checkout, `bun apps/cli/plugin.ts phone` does the same.

**The `ovis` command:** the installer puts it in `~/.local/bin` (on Windows, `install.ps1` puts `ovis.cmd` on your PATH). It runs the installed Ovis's own command line, so it keeps working after an update or a reinstall. An `ovis` of your own already on your PATH is left as it is, and the installer says so. From a checkout, run `bun apps/cli/plugin.ts <command>` instead.

```bash
ovis           # at a terminal with a running herdr-core: its terminals; otherwise: ovis status
ovis tui       # herdr-core's terminals in this terminal, with herdr's keys (Linux and macOS)
ovis login     # add this PC to your Ovis account (also: ovis add): sign in, type yes, then press Add on your phone
ovis logout    # take this PC out of its account: Revoke all (code-paired devices too), after a typed yes
ovis pair      # a pairing code (--relay: the relay QR code and pairing link, renewed until Ctrl+C)
ovis status    # whether the app runs, where, its account and its version (--json: one object for a script or an agent)
ovis audit     # the remote action log: where it is, its size, its last write error (--tail <n>: its last lines)
ovis --help    # every command; ovis <command> --help for one
```

**In the desktop app**, **Settings → About → Terminal command → Add the command** puts `ovis` on your PATH (`~/.local/bin/ovis` on a Mac and Linux, the app's `cli` folder on Windows), running against the app's own server; open a new terminal window afterwards. An `ovis` another install put there is never replaced: Settings names it instead.

A terminal Ovis opens needs none of this: it has the app's `ovis` first on its PATH, and its full path in `OVIS_CLI` (on a one-line install, the installer's `~/.local/bin/ovis`), so `ovis status` and the other commands reach this app from it. zsh and bash keep that folder first without any file of yours being changed; in another shell, `"$OVIS_CLI"` still works.

**A pairing code, on a PC with no browser of its own:** `ovis pair` prints the code, the address the phone opens when Tailscale serves one, and that address as a QR code. While the [Ovis relay](#through-the-ovis-relay) is online, it also prints the relay's pairing link and its QR code.

**Adding the PC to your account, from its terminal:** `ovis login` signs the PC in to your Ovis account with a code you enter on any device. Whoever signs in with that code names the account the PC joins, so keep it to yourself: before anything is listed, the command shows the start of the account's id and asks you to type `yes`. Compare that id with **Settings → PCs & devices → Manage account → Account ID**, or `ovis status` on a PC you already use: another account can name its PCs like yours. `--account <id>` checks that id instead of asking, which is the way to run it where nobody can type. Then open Ovis on your phone or another PC signed in to that account: it asks **Add this PC to your account?**, and **Add** adds it. On Ctrl+C, or after 10 minutes without Add, it tries to take the PC off the account's list again and says what is left.

To install and add in one line, give the installer `--add` (`curl -fsSL https://ovis.sh/install.sh | sh -s -- --add`, or `OVIS_ADD=1`); where nobody can answer, as when a script or a coding agent sets up a new server, also name the account (`--add --account <id>`, or `OVIS_ADD_ACCOUNT=<id>`), and the installer exits non-zero when the PC was not added. On a PC other people log in to, set `OVIS_TOKEN` first ([Who counts as this PC](relay.md#a-pc-with-no-screen)).

The actions the installer adds to herdr start, stop and report on the server:

```bash
herdr plugin action invoke devswha.ovis.start    # leaves a running server alone
herdr plugin action invoke devswha.ovis.status
herdr plugin action invoke devswha.ovis.phone    # visible phone setup pane
herdr plugin action invoke devswha.ovis.stop
```

Its PID and log live under `HERDR_PLUGIN_STATE_DIR`. For persistent settings (see [Configuration](#configuration)), add `KEY=value` lines to the `.env` or `env` file in the directory that `herdr plugin config-dir devswha.ovis` prints; `.env` wins where both set a key. The `status` action prints the files it read. Protect that file if it holds a token.

### Uninstall

On Windows the actions end in `-windows` (`devswha.ovis.stop-windows`). Where `install.ps1` set herdr to start at your sign-in, remove that too, only when it is the installer's (the Ovis app's **Remove** takes away its own); herdr keeps running: `$run = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'; if ("$((Get-ItemProperty $run -Name Ovis -ErrorAction SilentlyContinue).Ovis)" -like '*\ovis\start-herdr.ps1"') { Remove-ItemProperty $run -Name Ovis }`.

```bash
# an install from before the rename runs, or is registered, under its old id until the installer moves it
herdr plugin action invoke devswha.ovis.stop || herdr plugin action invoke devswha.herdr-web-ui.stop
herdr plugin uninstall devswha.ovis || herdr plugin uninstall devswha.herdr-web-ui
tailscale serve --https=<port> off    # the port the installer printed, if it served the app
# the installer's ovis command, and only that: an ovis of your own there stays
[ ! -L ~/.local/bin/ovis ] && [ "$(sed -n 2p ~/.local/bin/ovis 2>/dev/null)" = "# ovis launcher, written by install.sh" ] && rm -f ~/.local/bin/ovis
# the user service the installer starts herdr from, where it made one: herdr keeps running
systemctl --user disable ovis-herdr; rm -f "${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user/ovis-herdr.service"; systemctl --user daemon-reload   # Linux
launchctl disable gui/$(id -u)/sh.ovis.herdr-server; rm -f ~/Library/LaunchAgents/sh.ovis.herdr-server.plist   # macOS
# lingering, only where the installer turned it on and nothing else on this PC relies on it
if [ -f ~/.local/share/ovis/lingering ]; then loginctl disable-linger && rm ~/.local/share/ovis/lingering; fi
```

None of it stops herdr now, which may hold your agents: `herdr server stop` stops it and every terminal in it. Once the service is gone nothing starts herdr again at login or boot. A herdr the service started runs in your user's service manager, so once lingering is off it ends at your next logout, with every terminal in it: turn lingering off only on a PC where nothing else (a container, another service) relies on it. `launchctl disable` leaves the label listed as disabled in launchd's per-user overrides, which is harmless: the installer and the Mac app enable it again when they set it up.

The compiled server stays in `~/.local/share/ovis` (`bin`, `releases` and `plugin`; remove them to free the space). The installer's herdr stays too (`~/.local/bin/herdr`), and so does Bun (`~/.bun`) where a source install put it, since other tools may use them. Push keys, paired devices and the identity file that owns the app's Portal address are in `~/.config/ovis`.

## How Ovis fits with herdr

- **[herdr](https://github.com/herdrdev/herdr)** is a terminal multiplexer for coding agents. It keeps their terminals running and knows which agent is working, blocked or idle.
- **The [Herdr app](https://herdr.dev/download/)** is herdr's own desktop app. Its terminals run on **[herdr-core](https://herdr.dev/core)** (`hc`).
- **Ovis** is an independent project on top of them: a chat, a phone app and a browser client for the same terminals.

Ovis replaces none of them. The terminals it shows from herdr or the Herdr app are the same live ones, so you use both at once, with nothing to move over. Which terminals you see depends on how Ovis was installed:

- **The one-line install** shows your herdr sessions (herdr 0.9.3 or newer). On Linux or macOS with no herdr and no earlier Ovis plugin, it shows herdr-core's terminals instead, the Herdr app's where it is there and its herdr-core answers (with none answering, herdr's, and nothing is downloaded for the app) ([Herdr app terminals](#herdr-app-terminals)). On Windows the installer starts on herdr unless herdr-core is installed and herdr is not.
- **The desktop app** keeps terminals of its own ([The desktop app](#the-desktop-app)).

## Supported agents

Every agent herdr runs shows up with its live status, terminal and alerts. How much of the chat works depends on the agent: all of it for Claude Code; most of it for Codex, omp and omo; part of it for pi, OpenCode, Hermes, Devin CLI, Antigravity, Grok, gjc and the rest of the table, with fewer prompt cards and extras. Any other agent shows the terminal's text where the chat would be, and the real terminal always works.

The chat view reads the agent's own session files wherever it knows where they are:

| Agent | Chat | Answer prompts from chat |
| --- | --- | --- |
| **Claude Code** | Native transcript with a live preview of replies | ✓ approvals, questions, plan and menu picks, the `/model` list, and the `/effort` levels with Ultracode's switch |
| **Codex** | Native rollout, with live reply previews, tool results and commentary | ✓ approvals and questions, including queued ones, and the `/model` lists |
| **omp** | Native session file, in the store the pane's omp writes to (`~/.omp/agent`, a profile's, or its `--session-dir`; on Windows only `~/.omp` and its profiles) | ✓ approvals, questions, and the model picker of `/model` and `/switch` |
| **omo** | Native session file | ✓ the `/model` list; other menus — use Terminal |
| **gjc** | Native session file, with the GJC extension installed (below) | — use Terminal |
| **pi** | Native session file; after `/tree`, the branch in play | ✓ its dialogs: a question, a confirmation, an answer typed in |
| **Command Code** (`cmd`) | Native session under `~/.commandcode/projects/` (below). Start it from **New workspace**, **New tab with agent…** or **New worktree** on Linux and macOS | ✓ allow once, deny, or answer a question in Chat; hand it back to Terminal |
| **OpenCode** | Native session in OpenCode 2's database: `~/.local/share/opencode/opencode.db` (`%USERPROFILE%\.local\share\opencode\opencode.db` on Windows), or where `XDG_DATA_HOME` or `OPENCODE_DB` puts it | ✓ on OpenCode 2, its questions and its permission requests (Allow once, Always allow or Deny); other prompts, and OpenCode 1 — use Terminal |
| **Devin CLI** | Native session when herdr or the live process names it (`devin --resume <id>`); otherwise terminal text | — use Terminal |
| **Grok** | Native update log on Linux and macOS; Windows uses Terminal | — use Terminal |
| **Hermes** | Native SQLite session store | — use Terminal |
| **Muse Code** | **Linux untested with real Muse.** Native session log on macOS and Linux; Windows uses Terminal | — use Terminal |
| **Antigravity (agy)** | **Experimental; macOS untested.** Native ledger; Windows uses terminal text | — use Terminal |
| **Letta Code** | **Experimental; Linux and macOS.** Read-only native transcript, once herdr's Letta integration is installed (`herdr integration install letta`). See [Letta Code](#letta-code) below | ✓ the `/model` list and the reasoning level it then shows |
| **DeepSeek Harness** (`dsh-tui`) | **Linux.** Native session log. Install it from **Settings → Agents** or the setup guide (`npm install -g @deepseek-ai/dsh @deepseek-harness-tui/dsh-tui`; its first start needs pnpm), and start it from **New workspace**, **New tab with agent…** or **New worktree**. macOS uses Terminal; Windows is not offered | — use Terminal |
| **GitHub Copilot CLI** | Linux native transcript: run `herdr integration install copilot` before starting the pane, and resume the session in the CLI (`/resume`) if Chat cannot verify it. macOS and Windows use Terminal | ✓ named options of single-choice questions; use Terminal for **Other** and approvals |
| **Kimi Code** | **Experimental; tested on Linux and Windows, expected on macOS.** Native wire log of the pane's own Kimi process | — use Terminal |
| **Prime Agent** | **Linux.** Native session file, once Prime Agent reports the pane to herdr (a pane that only ran `prime-agent attach` stays in Terminal). While its agents view is open, or on macOS and Windows, Chat uses Terminal | — Prime Agent asks nothing; use Terminal for its menus |
| **Anything else** | The terminal's text | — use Terminal |

While Claude Code writes a reply, Chat can preview the lines visible in its terminal.
Line breaks and formatting may change when Claude saves the original Markdown.
For replies longer than 16 KiB, the preview stops growing until the full text is saved.
If Ovis can't confirm the active session or identify the reply on screen, Chat waits for the saved text.

GJC chat and GJC done alerts need the web UI's GJC extension, and pi needs the web UI's pi
extension to answer the `ask_user` form of [`@eko24ive/pi-ask`](https://www.npmjs.com/package/@eko24ive/pi-ask)
from the chat, to suggest the slash commands pi's extensions register, to switch pi's model and
thinking level from the composer's model pill, to open pi's native Chat view on `herdr-core`
(including Windows), and to send messages from Chat. Nothing installs them for you: on each PC that runs
the agent, from a checkout, run

```sh
bun scripts/install-gjc-integration.ts
bun scripts/install-pi-integration.ts
```

then restart the agent's running sessions. Run it again after an update, and with `--remove` to
take the extension out. Each writes only its own file (pi's is `~/.pi/agent/extensions/herdr-web-ui.js`, or under
`PI_CODING_AGENT_DIR`). A remote PC with only the runtime bundle runs the installer the bundle
carries with its own server, `cd ~/.local/share/herdr-web-ui/remote-vN && BUN_BE_BUN=1 ./ovis-server scripts/install-gjc-integration.js`
(or `install-pi-integration.js`; on Windows, in `%LOCALAPPDATA%\herdr-web-ui\remote-vN`, `set BUN_BE_BUN=1`
then `ovis-server.exe scripts\install-gjc-integration.js` or `ovis-server.exe scripts\install-pi-integration.js`), where `N` is the bundle version. Without
the extension a GJC pane uses Terminal, and its status can stay on working after a turn ends; a pi-ask
form stays in Terminal, and a pi pane on `herdr-core` stays in Terminal. [gentle-shell](https://github.com/Gentleman-Programming/gentle-shell)
runs pi under a home of its own: on Linux, install the pi extension there with
`PI_CODING_AGENT_DIR=~/.gentle-shell/agent bun scripts/install-pi-integration.ts`.

When Ovis starts Command Code 1.93.4 or later in the 1.x series on local herdr-core, it passes a
session-only `--mod` that lets a connected device answer a permission request or
`ask_user_question` in Chat, changing no Command Code settings; **Answer in terminal**, or five
minutes, returns a prompt to the terminal. For a `cmd` you start yourself, copy
`apps/host/integrations/cmd-session.ts` to `~/.commandcode/mods/ovis-session.ts` and restart Command Code, so
Chat follows that session.

**Settings → Chat → Collapse work** controls how work appears on this device. **Off** shows
commands as they run. **Commands only** folds commands, file reads and edits while keeping
progress updates visible. **Commands & updates** folds those updates into the same row.
Expand the row to read them in order. Chat only folds messages the agent identifies as progress.
Ordinary replies stay visible, even between commands.

Choose a model and reasoning level for each agent in **Settings → Models**. You can override
them when creating a workspace, tab or worktree. Pick a model to see its available reasoning
levels. Choose **Other model…** to enter a model ID, or type it directly if the agent has no
list. **Default** leaves the choice to the agent.

To [change a running session](agent-commands.md#choosing-a-model), open the model beside the
message box when available. A check marks the current choice. Search by name, provider or
ID across the agent's list. Use the icons on the left to see one provider or your favorites.
Star a model to save it in this browser for that PC and agent. The star has no effect on what
the agent runs.

A ring by the message box shows how much of the model's context the last request filled, with its
token counts on a tap. A todo list the agent recorded folds into the turn's work block. The button
by the message box lists background tasks (subagents, background commands, monitors and timers),
with a count while some run, led by the pane's plan (Claude Code's `TaskCreate` / `TaskUpdate`, or
Codex's `update_plan`) and its done count (`2/5`). A turn that ends while such work still runs reads
**Background**, not Done, and the finish is alerted once, when that work's turn ends.

### Letta Code

Letta Code's chat reads the transcript the pane's own `letta` process keeps, once herdr's Letta
integration is installed (`herdr integration install letta`, experimental; start `letta` once
before installing it, since it needs `~/.letta`). It shows a conversation only while herdr, Letta's
own record in the project folder and the running `letta` agree on it. After `/new` or `/resume`, a
start on another conversation, a move to another folder, or a second `letta` in the same folder,
Chat uses the terminal's text until `letta` starts again on that conversation; in the home folder
it always does.

Letta writes a turn only when it ends, so a turn appears once it is done, and a cancelled one
never does. While it runs, Chat shows **Working…** and the Terminal shows the turn as it happens.
With Letta's local backend, the composer shows the model and reasoning effort the conversation
runs with. Choose **Letta Code** in **New workspace**, **New tab with agent…** or **New worktree**
where `letta` is installed, or run `letta` in a herdr pane's **Terminal**.

In rare cases after a folder move by Letta's own tools, Chat can show the conversation the pane
left ([#2314](https://github.com/ovis-sh/ovis/issues/2314)): check the Terminal when Chat looks behind.

## Features

| | |
| --- | --- |
| **Read the conversation** | Prompts and Markdown answers (links, code blocks, tables). Each turn's commands, edits and progress are folded into one "Worked for …" block. Copy an answer as Markdown or plain text. A picture opens in a full-screen viewer to zoom, pan, copy or download. Once you have sent four or more messages, a rail of dashes at the left jumps between them. |
| **Follow the plan** | A supported todo-tool call folds into the turn's work block like any tool: it reads as the done count or the step it took, and opened, as the whole list by phase. |
| **Drop into the real terminal** | libghostty on the live pane: full-screen TUIs, raw keys and herdr's scrollback, shared with your own herdr TUI. Drag to select and it is copied on release, unless herdr's `[ui] copy_on_select` is off; Ctrl+C copies a selection instead of interrupting. In an OpenCode pane hold Shift (Option on a Mac) to select in Ovis rather than in OpenCode. **Quote in message**, shown while text is selected, adds the selection to that pane's chat draft. |
| **Type a password** | When the last visible line is a familiar password, SSH passphrase or PIN request, both views show a **Password or PIN** field. It hides what you type, sends it straight to the terminal with Enter, and never keeps it in the message queue, drafts or chat history. **Cancel** sends Ctrl+C. It knows a narrow list of English prompts. |
| **Search** | **Search conversation**, from the pane's menu or the command palette, finds a word in what you wrote and in the agent's answers. **More → Find in terminal** or Mod+Shift+F searches the terminal. On herdr-core it searches the output loaded on your device and moves only your view. On herdr TUI it moves the shared viewport. |
| **Jump across PCs** | The command palette (Mod+Shift+K) searches all connected PCs at once by PC, workspace, branch, tab, pane title or agent kind, finds Settings pages and actions by related words (try `theme`), and browses folders from a path such as `~/`. |
| **See each PC's load** | The status bar shows the selected PC's CPU, memory and fullest disk; click it for details. Turn it off in **Settings → PCs & devices → More settings → PC load in the status bar**. |
| **Answer prompts** | Approval, question and plan menus become cards. Tap an option, or type its number in the composer. The server checks that the menu is still current before answering. |
| **Compose** | `/` commands and `@` file mentions, any file or image up to 32 MB attached by path, and a draft per pane. [Send a follow-up](#send-a-follow-up) while the agent works. `/resume` opens **Earlier sessions…**. [Agent commands in Chat](agent-commands.md) explains where each agent's commands come from. |
| **Follow every agent** | Live Working / Needs you / Done / Ready / Background status for all panes, and alerts when an agent needs input, finishes or its terminal ends. |
| **Open what agents make** | A file path in an answer opens in a viewer (images, video, audio, PDF, text), or find it with **Browse files**, and download it to your phone. A link with `:line` or `#L12` opens at that line. |
| **Edit a text file** | Off by default: turn on **Settings → Chat → File viewer → Edit text files** on this device. A UTF-8 text file under the pane's folder, up to 1 MB, then shows **Edit file**; **Save** asks once more, and writes nothing if the file changed on the PC since you opened it. Only a device that drives the PC can edit, never a file outside the pane's folder or in `.git`, and only on Linux and macOS PCs. |
| **Keep a file per tab** | Off by default: turn on **Settings → Chat → Reopen files on return** on this device, and a file left open on a tab shows again when you come back to it. |
| **See what changed** | **Browse files → Changes** lists what changed in the pane's git repository (the **Working tree**, what is **Staged**, or two **Commits**) with each file's diff, **Unified** or **Split**. The files a turn's edit tools changed open the same diff. It only reads. |
| **Manage sessions** | Start an agent in a folder you type or pick with **Browse**, add a tab (as herdr's prefix+c), rename and reorder workspaces (drag a row; Alt+Up/Down on a focused one), and jump anywhere from the command palette. For Claude Code, New workspace and New tab have an **Ultracode** switch (see [Starting an agent with a first message](agent-commands.md#starting-an-agent-with-a-first-message)). |
| **Work in a worktree** | A workspace row's **⋯** menu offers **New worktree**, which checks a branch out as a git worktree and opens it as a workspace, and **Open worktree…**. **Delete worktree checkout…** deletes the folder but keeps the branch; a checkout with unsaved changes asks a second time. |
| **Speak instead of typing** | Once turned on, a mic beside Attach in the composer and beside Send in the terminal input line; the words land at the caret and are never sent by themselves. See [Voice input](#voice-input). |
| **Watch your plan limits** | Beside the Settings gear, how much of each AI subscription signed in on the PC is left, or used. See [Subscription usage](#subscription-usage). |
| **Make it yours** | English, Korean, Japanese or Simplified Chinese. Dark, light or system mode, with a dark theme and a light theme picked from Codex (the default), Amber, Charcoal, Catppuccin, Black and herdr's built-in themes, or imported from a [theme file](themes.md) of colors (a Base16 scheme works as it is); density, fonts and sizes, Enter behavior and thinking visibility. |

### Send a follow-up

While an agent works, type a message and press **Send**. By default, Ovis sends ordinary
follow-ups to the agent's own queue when it can verify the target and the input box.
The agent decides when to read them. Claude Code can read a follow-up between tool calls
in the same turn. Once the agent takes a message, manage it in **Terminal**.

Ovis uses the following default terminal shortcuts. If you changed a shortcut in the agent,
check its queue in **Terminal** before you send the same message again.

| Agent | Queue shortcut |
| --- | --- |
| Claude Code, Grok, Antigravity | Enter |
| Codex, Gemini CLI | Tab |
| Pi | Alt+Enter |
| Oh My Pi, GitHub Copilot CLI | Ctrl+Q |
| OpenCode 2 with a known session | Ctrl+X then Enter |
| Hermes CLI | Tab or Enter, as indicated by the active prompt |

Ovis keeps commands and other messages that need to wait above the input box.
For example, a new message waits behind an earlier queued request on the same pane.
Codex sessions that report a turn directly to Ovis can also wait for that turn to finish.
Use **Send now** to send a waiting message immediately or **Discard** to remove it.
If the terminal asks a question or holds a draft, check it before sending again.

Press **Alt+Enter** to hold one message in Ovis. To hold follow-ups by default, turn off
**Settings → Chat → More settings → Send queued messages automatically**.
**Ctrl+Enter** asks the agent to take a message immediately and can interrupt the current turn.
With an empty input box, press **Stop** to stop the agent. With a draft, press **Escape**.

See [Control an agent in an Ovis pane](sdk-sessions.md) for the SDK, CLI and MCP commands.

## Subscription usage

The strip beside the **Settings** gear shows the plan limits of the AI tools signed in on the PC the app's server runs on: for each account its provider's logo and one limit, what is left of its 5-hour session by default, or its week, or the share used, as chosen in Settings (red from 80% used). As many accounts show as the row has room for, the rest as `+N`. Tap it for every limit (5-hour session, week, month, per model where a plan has them) and when each starts over. On a local desktop pane, the composer also shows the agent's provider's limit in short. It is off until you turn it on in **Settings → Usage → Plan limits**: turning it on sends the sign-ins on the server's PC to each provider's usage endpoint (Antigravity's own CLI asks for its limits instead).

| Provider | Sign-in it reads |
| --- | --- |
| Claude | Claude Code: the macOS keychain item `Claude Code-credentials`, else `~/.claude/.credentials.json`; the same for each config directory in `CLAUDE_CONFIG_DIR` or `~/.claude-*` (a `~/.claude-*` that is your own link to a folder of yours counts too). The email from its `.claude.json` |
| Codex | `auth.json` in `CODEX_HOME`, `~/.config/codex`, `~/.codex` and each `~/.codex-*` (or your own link to a folder of yours), else the macOS keychain item `Codex Auth`. The email in its token |
| Cursor | The Cursor app's `state.vscdb` and the `cursor-agent` CLI's macOS keychain item, once when both are one account. Its monthly share, and within it Cursor's own models and the rest |
| Copilot | `~/.config/github-copilot/apps.json` or `hosts.json`, then every account the GitHub CLI holds (`gh auth status`): per GitHub login, the first token that finds a plan |
| Grok | Every account in `~/.grok/auth.json` |
| Antigravity | None: its own CLI gives its Gemini and other-model quota (`agy usage --json` on 1.5.22 or later, `agy --print /usage` on earlier versions). Its sign-in is never read, as [Antigravity's terms](https://antigravity.google/docs/faq) let only its own CLI use it. The email the CLI prints for `agy login --status` (1.6.1 or later); an earlier CLI's account is not named |
| OpenCode | OpenCode Go: the `opencode-go` key, else the `opencode` key, and the active console sign-in (`opencode auth login`'s device or browser flow), from `opencode.db` (`~/.local/share/opencode/opencode.db`, or where `XDG_DATA_HOME` and `OPENCODE_DB` put it). An active key takes precedence over the console sign-in; an imported key does not hide it. With no OpenCode 2 store, keys come from `~/.local/share/opencode/auth.json` (`opencode/auth.json` under `XDG_DATA_HOME` when set). If there is no stored key or usable console sign-in, `OPENCODE_API_KEY` can supply the rolling, weekly and monthly limits. A key without Go is left out; a console sign-in without Go is listed without limits |
| Kimi | Kimi Code: `credentials/kimi-code.json` in `~/.kimi-code` (or the directory `KIMI_CODE_HOME` names), or the global region's `kimi-code-env-*.json` beside it. A sign-in the CLI scoped to another API base (`KIMI_CODE_BASE_URL`) is not read. The nickname or email from the account's profile |

Only providers with a sign-in, or with another tool's record of one (below), are shown, each account named by its email (a login for Copilot). Where each sign-in lives and which endpoint states its limits follows [OpenUsage](https://github.com/robinebers/openusage).

- **Read only.** The server never refreshes a token: Claude, Codex, Cursor and Grok rotate refresh tokens, and a refresh the tool did not make would sign it out. An expired or refused sign-in says so; using the tool once may renew it, and otherwise sign in again (**Sign in again** for Claude and Codex).
- **Accounts used through another tool.** Ovis never reads another tool's sign-in. Where **Oh My Pi** or **Gajae Code** keeps its own record of Claude's limits in its `agent.db`, Ovis shows that record, marked **Recorded by Oh My Pi** or **Recorded by Gajae Code** with how long ago.
- **Asked only while someone looks.** Nothing runs in the background, and the server asks a provider at most every five minutes.
- **Yours to arrange.** **Settings → Agents** lists each coding agent on the PC with its version, its sign-in and, opened, its accounts; **Settings → Permissions** and **Settings → Models** set how New workspace starts each agent. An agent that another agent or a script starts through `ovis sdk` uses the saved permission too. Within each provider you order the accounts and hide any, and **Plan limits** picks the limit the strip shows.
- **Add an account.** **Other accounts → Add account** signs in to Claude, Codex, Cursor, GitHub Copilot, Grok, Antigravity, OpenCode or Kimi in a new terminal tab, or connects a CLIProxyAPI **Hub** by its URL and server-saved management key. For Claude Code and Codex a dialog shows the sign-in page to open (only on the provider's own address) and takes the code Claude's page shows, which Ovis types into the login and keeps nowhere.
- **The server's PC only.** Remote PCs are not included.
- **Claude's limits from its own status line.** Where Anthropic's usage endpoint is refused (it
  answers 403 from some networks), turn on **Read Claude's limits from its status line** in
  Settings → Usage → Plan limits; nothing turns it on for you, though a Claude that Ovis starts keeps
  its limits this way without it. It points `statusLine` in the `settings.json` of Claude's config
  directory (`CLAUDE_CONFIG_DIR`, else `~/.claude`) at a wrapper in `herdr-statusline/` there, which
  runs your own status line command unchanged and keeps the last limits in
  `~/.herdr/statusline-last.json` and each session's context limit under
  `~/.herdr/statusline-context/`, readable only by you. Turning it off puts `settings.json` back as
  it was and deletes the wrapper's files; if you have since changed the status line yourself, it
  changes nothing and says so. Not on Windows.
- On macOS, a server started outside the logged-in desktop session (over SSH, or by a multiplexer started there) reads the keychain item through a one-shot job in that desktop session.

## Voice input

The mic is off until you turn it on in **Settings → Chat → Microphone button**: Auto shows it in the chat on a desktop, On also on a phone and in the terminal input line. Then tap the mic beside Attach (chat) or Send (the terminal input line), speak, and tap it again to finish; with a mouse, or with an OpenAI API key, you can also hold it while you speak. A pill above the box shows that it is recording, with a timer; Esc or ✕ cancels. On a desktop, hold Ctrl+Shift+Space (Cmd+Shift+Space on a Mac). The text goes in at the caret and is never sent by itself, so you can read it first.

- **With an OpenAI API key** (recommended for Korean, Japanese and Chinese mixed with code terms): paste it under **OpenAI API key** in the same section, or set `OVIS_OPENAI_API_KEY` for the server. The server sends each recording to `gpt-transcribe` with the dictation language and English, and the pane's slash commands as hints. In chat, a second call tidies the text (fillers, spacing) and leaves code, paths and flags as you said them; the terminal keeps the words as transcribed unless you turn tidying on there.
- **In an iPhone home-screen app**, turning Voice input on does not ask for the microphone; the first tap of the mic does.
- **Dictation language** (same section) is the language you speak. Auto listens for the app's language, or for the browser's first language when the app is not translated into it. Pick another from the list when you dictate in a language your browser does not put first.
- **Without a key**, the browser recognizes the speech itself. Chrome and Edge send the audio to Google or Microsoft for that; Safari uses Apple's. On a touch screen it starts and finishes with a tap, never a hold. When the device's own recognition is off (on an iPhone, Siri & Dictation), the mic says so.
- **The key stays on the server.** It is kept in `voice.json` under `OVIS_STATE_DIR` (readable by your user only) and never sent to a browser. Every device that can type into your terminals (your own Tailscale login, a paired device, the token) dictates with it, and the use is billed to that key. A device paired to watch only can neither dictate nor change the key.
- **Silence is mostly not sent.** Where the browser lets the recorder pause, it runs only while it hears speech, so the pauses around your words are neither uploaded nor billed, and a recording with no speech is not sent at all.
- Recording needs HTTPS (or `localhost`): the mic is turned off on a plain `http://` LAN address. To use another OpenAI-compatible server, set `OVIS_OPENAI_BASE_URL`; a key from `OVIS_OPENAI_API_KEY` is only ever sent there or to OpenAI.

## On your phone

A phone reaches the app on this PC in one of two ways. The **Ovis relay** needs nothing set up on your network: turn it on and scan a QR code, signing in on the PC and the phone first where it asks for that. **Tailscale** keeps everything inside your own network, with an HTTPS address for this PC. Either way the app installs on the phone's home screen and gets push alerts. With the relay on, the iPhone and Android apps also connect straight to this PC on the same Wi-Fi or over Tailscale, and use the relay only when neither answers ([Which way the app connects](#which-way-the-app-connects)).

On an iPhone or iPad the app needs iOS 16 or later (Safari 16 or later on a Mac), and push alerts need iOS 16.4 or later.

**The iPhone and Android apps open on three tabs: Ovis relay, Tailscale and SSH.** **Ovis relay** holds the sign-in, one button for each sign-in the account service offers (GitHub, Google, Apple). There is nothing to create first: the first sign-in makes your account ([Through an account](#through-an-account)). **Tailscale** takes the PC's Tailscale address and offers **Scan a QR code** (the one on the PC's screen) where the app can scan. **SSH** takes `user@host` for the app's own SSH setup, and **Add by address** a PC's `https://` address.

### Android APK without Google Play

Signed Android APKs built from `main` are published on the [android-nightly](https://github.com/ovis-sh/ovis/releases/tag/android-nightly) GitHub prerelease (`Ovis-android-nightly-<YYYYMMDD>-<commit>.apk` with its `.sha256` checksum):

- **Installs beside the store app.** The APK uses package ID `sh.ovis.app.nightly` (**Ovis Nightly**), signed with a dedicated Nightly-only certificate (`SHA-256: 8c785c533cc4fd1593330726d19e9197542363edc9857858400b057a4eb62bdb`), so newer builds install over the previous signed Nightly without losing your paired PCs or app data.
- **Updates itself.** When Ovis Nightly opens, it checks the android-nightly prerelease (at most every half hour), downloads a newer Nightly, checks its SHA-256 and offers to install it; **Settings → About** shows the running Nightly with **Check for updates** and **Restart to Update**. Android asks once to let Ovis Nightly install apps. **Settings → About → Get beta updates** (on by default) turns the check when the app opens off; Check for updates still works by hand. The store app never updates itself this way.
- **Obtainium.** To track updates in [Obtainium](https://obtainium.imranr.dev/) without depending on GitHub's recent-releases page limit, add the app with:
  - **App Source URL:** `https://github.com/ovis-sh/ovis/releases/expanded_assets/android-nightly`
  - **Override Source:** `HTML`
  - **Custom APK link filter by regular expression:** `Ovis-android-nightly-\d{8}-[0-9a-f]{9}\.apk$`
  - **Version string extraction regular expression:** `Ovis-android-nightly-(\d{8}-[0-9a-f]{9})\.apk$`, with **Match group to use** set to `1`

  The app's version name (`1.0.12-nightly.5540`) does not match the version taken from the APK's name, so Obtainium turns off its version detection after the first install and tracks the version taken from the APK's name.
- **Without Google Play Services.** Connecting over the Ovis relay, Tailscale, Wi-Fi and SSH works without Google Play Services. Push alerts don't: the app's alerts go through Firebase Cloud Messaging, which needs Google Play Services.

### Through the Ovis relay

The Ovis relay lets your phone reach this PC from anywhere, with no Tailscale and nothing to set up on your network. It's off until you turn it on. While it's on, the PC and the phone each connect out to a relay that Ovis runs at `relay.ovis.sh`, which passes their traffic between them. Everything they send is end-to-end encrypted between the phone and the PC, so the relay can't read it. On a fresh install, the setup guide's **Connect your phone** offers it first: choose **Turn on the Ovis relay** and its QR code shows right there. **Use Tailscale or Wi-Fi instead**, under it, shows this page's own address and pairing QR code, or sends you to **Settings → PCs & devices** when the page is open on the PC itself.

Step by step:

1. On the PC, open **Settings → PCs & devices → Add a connection**, which opens on the **Ovis relay** tab. Signed out, it shows only the ways to sign in; signed in, choose **Add this PC to my account**, which turns the relay on too. Once the relay is online, choose **Phone QR code** on the same tab. It works for ten minutes, **New code** makes another, and it comes down when the dialog closes. A PC that is already in an Ovis account shows another QR code there: it opens this PC in the Ovis app (or at `app.ovis.sh`), which signs in to that account and then opens the PC, with nothing to approve ([Through an account](#through-an-account)). Where this PC uses no account service (`OVIS_ACCOUNT_SERVICE_URL=off`, or it cannot be reached), the QR code and **Copy link** show at once, and **New code** makes a new one. The relay's switch and **Reset relay identity** are also under **More settings** on that page.
2. Scan the QR code with the phone's camera. With an account, sign in to the same account on the phone first, at `app.ovis.sh`; without one (this PC uses no account service), the phone signs in to nothing. Ovis opens in the phone's browser at `app.ovis.sh` and asks whether to pair with this PC: tap **Pair**. The QR code of this PC's own address (**Settings → Agents → Setup guide**) needs no account either: it opens this PC's own address on the phone.
3. Install it: in Safari, choose **Share → Add to Home Screen**; in Chrome, choose **Install app** or **Add to Home screen** from its menu. Then open the **⋯** menu at the top right and tap **Alerts** to get alerts on this phone. iPhone needs iOS 16.4+ and the home-screen app.

If the relay cannot start, the switch stays off and shows **The relay did not start: …** with the
reason. Fix the cause, then press **Try again**.

The phone pairs once. It makes a key of its own for this PC, which never leaves the phone, and proves itself with it on every connection, so there's no token or password to type. The PC lists the phone under **PCs & devices**, marked **via relay**, and **Revoke** there removes it and closes its connections at once. Opened again later, the app connects by itself. Each PC is an app of its own: pair another PC from its own QR code, and `app.ovis.sh` lists every PC the phone is paired with.

**On an iPhone or iPad, add it to the Home Screen to stay paired.** In a Safari tab, the phone's key for a PC can be cleared after a week without a visit, and the phone then has to pair again. The home-screen app keeps it, and the app reminds you of this in Safari.

**What the relay sees.** It sees which PC a phone connects to, from which address, when and for how long, and how much goes each way, down to the timing of the keys you type in a terminal. What you type, what the PC shows and your files stay hidden from it, and it can't change any of them. The app at `app.ovis.sh` is the part you have to trust: it's the code that runs on your phone and holds its key. [The relay's trust model](relay.md#trust-model) has the details.

**Limits.** In a browser, the app's service worker streams files through the relay, so pictures, PDFs and videos load as they arrive and a video can skip ahead. The worker opens each file with its scripts turned off, so a file from one PC can't reach the app or your other PCs. Without that service worker, text, source and Markdown files still show in the file viewer as usual. For other files, only pictures, videos, sounds and PDFs open in the app; any other file, SVG pictures included, downloads instead. Such a file loads whole before it shows, and only up to 64 MiB: for a larger one the file viewer says it's too large to open on the phone, so download it on the PC. Rendered HTML pages open with their scripts running, but their own large videos and sounds don't play ([how files load](relay.md#files)). Up to 8 open apps or tabs can use the relay to one PC at a time.

**It's a best effort.** The maintainer runs `relay.ovis.sh` with no promise that it's always up. A relay update drops every connection for a moment; the PC and the app reconnect by themselves, and nothing you typed is sent again: it waits as a draft, as after any disconnect. When that matters, [run your own relay](#running-your-own-relay).

Good to know:

- Relay controls require drive access and a direct connection to this PC. A Portal visitor sees the relay's state but gets no switch, no QR code and no identity reset, and the hosted app at `app.ovis.sh` offers no relay controls at all: open Ovis on the PC or at its direct address, with the token or a paired device that drives it.
- `OVIS_TAILSCALE_SERVE_ONLY=1` keeps the relay off: that setting says `tailscale serve` is the only way into this PC, and the relay would be another.
- Turning the relay on closes the device gate when no device has paired yet and no token is set. From then on a new browser needs a pairing code or the token ([Access and safety](#access-and-safety)).
- Only a phone paired through the relay gets in through it. The token and device cookies don't work there.
- Turning the relay off closes every connection through it, and the PC then makes no connection to the relay at all.
- **Reset relay identity**, below the switch, gives this PC a new identity on the relay and removes every phone paired through it; each then needs a new QR code. Use it when a QR code or pairing link may have been seen by someone else.
- On a PC with no browser of its own, `pair` in a terminal also prints the relay's QR code while the relay is online ([In a terminal](#in-a-terminal)).

#### Which way the app connects

When the iPhone and Android apps can reach this PC on the same Wi-Fi or over Tailscale, they connect to it directly, which is faster than the relay. This is **Direct connection** under **Settings → PCs & devices → More settings → Devices and access** (on by default; turn it off to keep every connection on the relay). While it and the relay are on, this PC also takes connections straight from the apps: on its home network addresses and, when Tailscale runs on it, on its Tailscale address. Each time the app opens the PC, it has three ways in:

- **Same Wi-Fi**: the PC's home network address.
- **Tailscale**: the PC's Tailscale address, when the phone has Tailscale on.
- **The relay**, which always works.

The app tries both direct ways at once, opens the relay too when neither answers quickly, and keeps whichever connects first. A firewall that blocks the PC's direct port leaves it on the relay: **Direct connection** then says so, with the one command for the PC's system and **Copy**, to run on the PC. While the relay carries it, the app checks the direct addresses again now and then, such as when the phone joins another network, and moves back to one once nothing is under way. The PC tells the app these addresses inside the encrypted connection, so they follow the PC to another network. A browser, including the home-screen app from `app.ovis.sh`, always uses the relay.

Nothing new is trusted. Only a device paired with this PC can sign in on those addresses, with the same key and the same end-to-end encryption, and a new phone pairs there only with the one-use code of the QR code this PC shows. The one **Direct connection** switch governs both the home network and the Tailscale address; off, this PC listens on neither. With it off, a phone app that saved the PC by its Tailscale or home address still lists that way under the arrow beside its row in **Your PCs** (**More ways to open** the PC). On an iPhone the app asks for Local Network access once; declining it keeps the app on the relay. On Windows the PC shows Windows' firewall prompt the first time; declining it leaves the relay as the only way in. [Direct on the same network](relay.md#direct-on-the-same-network) has the details.

**How each device is connected.** **Settings → PCs & devices** says how a device paired through the relay reaches this PC right now while it is connected: **Same Wi-Fi, direct**, **Tailscale, direct**, **Seoul relay** or **Through the relay**, with its round trip in milliseconds once one was measured. A device that is not connected shows when it was last seen. **Check now** measures them all again. On the phone, **Your PCs** shows the same line for each saved PC, with **Check now** above the list, and the header of the app always says how this device reaches Ovis.

#### Running your own relay

The relay is part of this repository ([`apps/relay/`](../apps/relay/README.md)) and runs anywhere Bun does. From a checkout:

```bash
bun apps/relay/bun.ts --port 8787 --hostname 127.0.0.1
```

It listens on plain HTTP, so put it behind a TLS proxy (Caddy, nginx, `tailscale serve`): the PC and phones connect to it only over `wss://`. Then set `OVIS_RELAY_URL` on the PC to its `wss://` address (see [Configuration](#configuration)) and restart Ovis. Out of the box it takes 120 new connections a minute from one address and 600 in all; behind a proxy every connection comes from the proxy's address, so raise those limits for it ([the relay's limits](relay.md#operations)). The app at `app.ovis.sh` works with it as is, since it connects to whichever relay the QR code names. A phone keeps the relay it paired through, so on a phone paired before the change, choose **Forget this PC** in the app's Settings and scan a new QR code, then revoke its old entry under **PCs & devices** on the PC. [apps/relay/README.md](../apps/relay/README.md#running-your-own) also covers running the relay as a Cloudflare Worker on your own account.

To stop trusting `app.ovis.sh` too, host the app yourself. `bun run build:shell` builds it into `dist-shell/`. Serve that folder over HTTPS from a host that follows its `_redirects` and `_headers` files, as Cloudflare Pages does (another host needs the same rewrites and headers), and set `OVIS_RELAY_APP_URL` on the PC to its address: the PC's QR codes then open your copy. Build it from the same release as the PC's Ovis.

### Through an account

Signing in links your devices once instead of pairing each phone with each PC. It's optional: a pairing code and the QR code of a PC's own address work with or without an account.

1. Sign in with one of the sign-ins the account service offers (GitHub, Google, Apple): in the iPhone and Android apps, which open on it, in the desktop app, on a PC's own page (**Settings → PCs & devices**), or on a phone at `app.ovis.sh`, which opens on **Connect a PC** with the desktop's three tabs, **Ovis relay** (its sign-in, chosen first), **Tailscale** and **SSH**, so nothing asks for a sign-in first (a hosted app built with `OVIS_ACCOUNT_SERVICE_URL=off` opens on **Add a PC** instead). Once it has a PC, `app.ovis.sh` opens straight into the PC this device opened last; Back from it leads to the front page. There is nothing to create first: your first sign-in makes the account. **Your PCs** lists the PCs of your account and the ones this phone is already paired with.
2. A phone already paired by QR code needs nothing more: the next time it opens each PC, it moves that pairing into the account by itself. Until then the PC's row says **Ready · not in the account yet**, since removing the phone through the account would not reach it.
3. That's all a new device needs: signing in to the account lets it open every PC of the account, with nothing to approve. A PC on an older Ovis may show a waiting line until it's updated; the app tries again by itself.

**Signing in a PC.** The desktop app signs in through your browser. A PC's own page (a browser at the PC's address) and a PC with no screen (`ovis login`, see [In a terminal](#in-a-terminal)) show one code instead, with a QR code that fills it in: open `account.ovis.sh/link` on any device, check the code, sign in and confirm. The page says which PC asked, its system and roughly where from ("Asked by Desk (Linux), near Seoul, South Korea"): continue only if you started it on your own PC just now. Signing in only lists the PC in your account; a device already in the account then asks **Add this PC to your account?**, and **Add** there adds it.

**Ways to sign in.** **Settings → PCs & devices → Manage account** lists your account's sign-in methods with their latest changes (when, what, and the number of the device that made it), the plan, its devices and PCs, and **Delete account** last. In the desktop app, the phone apps and at `app.ovis.sh`, **Add Google** (or **Add GitHub**, **Add Apple**) adds one on purpose, and **Remove** takes one away, except the one this device signed in with.

**One email, one account.** Where the account service has this turned on, when you first sign in with a new method whose verified email already belongs to your Ovis account, Ovis adds the method to that account instead of making a second one. It doesn't for an account that already has that kind of method: that sign-in makes a separate account. Every device of the account is told. The device that signed in says **Signed in to the account made with GitHub** (with the masked email). A method you remove is never added by email again. If Ovis says it could not check your email, sign in again.

**The account's other PCs.** **Manage account** lists every device and PC of the account. **Disconnect** on a device (a lost phone or browser) disconnects it from every PC of the account. A PC the account has not heard from for 15 minutes (reinstalled, given away, turned off) has **Remove**, which only takes it off the account's list: it revokes nothing, and a PC that is used again is listed again when a device of your account opens it. On a PC in the account, with the relay on, the **Ovis relay** tab of **Add a connection** is the signed-in line and the phone's QR code only: the account's PCs are in the sidebar ([Adding a PC](account.md#adding-a-pc)). To put another PC in the account, sign in on it with the same account.

In a browser, in a phone app, or in the desktop app, expand another PC of your account in the sidebar to open its workspaces directly over the relay with your signed-in device's key. Signing out closes those connections.

In **Settings → PCs & devices → Connection map**, follow the line from your viewing device to the PC you opened. A dashed line means relay and a solid green line means direct. The time beside the PC is the latest round trip measured on that connection. The host's incoming connection count can be zero while you work on another PC from this device.

When you switch apps or browser tabs, Ovis keeps healthy relay connections to those sidebar PCs for 15 seconds. If your phone suspends Ovis, it checks how long you were away when you return. It reopens the PCs you still have expanded or in use. Your terminals keep running on their PCs.

Who gets into a PC is still decided by that PC alone, in **Settings → PCs & devices**, where **Revoke** always works. The account service at `account.ovis.sh` lists your PCs and carries signed messages between your devices; it can't read your sessions or add a device by itself ([how it works](account.md)). It keeps no email address, name or username: for a GitHub or Google sign-in only a keyed fingerprint of the verified address, so it can add a new sign-in method to the account that already has that email (above). [The privacy policy](https://ovis.sh/privacy/) says what it stores and for how long.

#### A sign-in method that belongs to another account

**Add Google** (or GitHub, or Apple) is refused when that sign-in already has an Ovis account of its own, for example one made by signing in with Google on another device. Neither account changes. If the other account is empty, that Google has the same verified email as this account, and neither account rejected Google with **Not me** or removed it before, you don't need the steps below: sign out, then sign in with that Google, and Ovis folds the empty account into this one. Otherwise, take that sign-in off the other account first:

1. Sign out, then sign in with that Google to open the other account and see what is in it.
2. If that account has another way to sign in, sign out and sign in to it that way, then remove Google under **Settings → PCs & devices → Manage account → Ways to sign in** (the method a device signed in with can't be removed from that device).
3. If Google is that account's only way to sign in, it can't be removed yet. To keep that account, first give it another way in: in the desktop app, a phone app or at `app.ovis.sh`, signed in to it with Google, add a sign-in no account uses yet (another GitHub or Apple), then sign in with that and remove Google as in step 2. If nothing in that account is needed, you can delete it instead (**Delete account**, same place); its PCs keep the devices it added until you revoke them on each PC.
4. Sign in to this account again and choose **Add Google**.

Don't delete this account instead: the other account may already have a sign-in of the same kind (each account has one per provider), and then it still couldn't take this one.

### Through Tailscale

Serve the app over **HTTPS** to install it and receive push alerts. The simplest way is Tailscale: keep the server on `127.0.0.1` and let Tailscale add the HTTPS address.

```bash
tailscale serve --bg --https=443 http://127.0.0.1:7317
```

The one-line installer runs this for you when Tailscale runs on the PC and does not serve the app yet, on the first free port of 443, 8443, 7317 and 17317, and prints the command that undoes it. To keep 443 for something else, name the port in `OVIS_TAILSCALE_HTTPS_PORT` (see [Configuration](#configuration)), or set it for the installer's run alone: `curl -fsSL https://ovis.sh/install.sh | OVIS_TAILSCALE_HTTPS_PORT=9443 sh`. On Linux, `tailscale serve` needs root or `sudo tailscale set --operator=$USER` once; the installer says so when Tailscale refuses.

An address that already serves the app is kept as it is. To move it to another port, turn the old one off (`tailscale serve --https=443 off`), then run the installer again. The installed app on a phone stays on the address it was installed from, so install it again from the new one.

Only devices in your tailnet can open that address. Your own devices get in without a code as it is: `tailscale serve` states your login. If your own phone is asked to pair anyway, `OVIS_TAILSCALE_SERVE_ONLY=1` lets it in without a code on a tailnet one login owns, and only when nothing else, such as a public reverse proxy or tunnel, reaches this port (see [Access and safety](#access-and-safety)). Devices that belong to someone else pair with a six-digit code.

**Settings → PCs & devices → Add a connection → Tailscale** in the app does this step for you as far as it can: one press, or the exact command still to run. The setup guide (**Settings → Agents → Setup guide**) shows the address Tailscale already serves for this PC as a QR code.

1. Open the address.
2. Install the app: in Safari, choose **Share → Add to Home Screen**; in Chrome, open **Settings → PCs & devices → More settings → This device** and choose **Install app**; when it shows steps instead of the button, follow them (Chrome's menu has **Install app** or **Add to Home screen**). Each PC installs as an app of its own: set `OVIS_APP_NAME` on each to tell them apart (see [Configuration](#configuration)).
3. Open the **⋯** menu at the top right and tap **Alerts** to turn on alerts for that device. iPhone needs iOS 16.4+ and the home-screen app.

To check alerts later, choose **Settings → Alerts → Send test**. The result tells you
whether the test was sent or failed; a missing subscription offers **Turn alerts on again**.

A visible, focused Ovis window on any device holds back alerts, for at most five minutes. Each pane keeps one alert: a new one replaces its last.

An alert for an approval or a question with two short options (**Allow** / **Deny**, **Yes** /
**No**) carries them as buttons on desktop browsers and Android: a tap answers it without opening
the app, unless the question changed or was answered elsewhere meanwhile. Other questions, and
alerts on iOS, in the relay app and on a device paired to watch only, open the pane.

To get the same alerts in a chat app, choose a destination under **Settings → Alerts → Also send
to**: an ntfy topic, a Slack or Discord webhook, a Telegram bot, or plain JSON to any URL. It is
saved on this PC, owner-only, and shown masked afterwards. A message names the PC, the pane and
what happened, with a link to the pane, never what the agent asked or said; but the pane goes by its
terminal title, which an agent may take from your task. **Send a test** checks it.

### Using the app

On a phone:
- Agent panes open in the chat.
- The terminal's default **Lean** key bar puts **Input line** beside Esc. Tap it to edit a draft
  before sending. Tap it again to type directly without sending or clearing the draft.
  The keyboard button on the left shows or hides the keyboard. Ctrl, Alt and Shift combine with each
  other and with letters and symbols typed directly.
  Some programs cannot tell every chord apart (for example Ctrl+I and Tab).
  **Settings → Terminal → Key bar → Edit key bar** opens a separate screen to add, remove and
  reorder every key, register a combination such as Ctrl+W, add editing keys or F1–F12, or restore
  the default row.
- Hold a word in the terminal to select it. Drag either handle to adjust the selection, then tap
  **Copy** or **Select text**. The **Paste** button shows its destination. It uses the input line
  when open and the terminal otherwise. A keyboard paste goes to the focused field, so tap the
  input line first to edit a draft. If the program has bracketed paste off, each line break can run a
  command. Check each ↵ in the preview, including one at the end, before tapping **Paste**.
  Ovis refuses a direct paste in this case if the text also contains tabs, other control characters
  or text direction controls. Open **Input line** to paste and edit the text before sending it.
- To read output without typing, open the **Arrow pad** and tap the book icon for **Reading mode**.
  You can still select text, copy and scroll through available history. A full-screen program that
  needs wheel events to scroll will stay in place. Tap **Exit reading mode** to type again.
- Dragging the terminal scrolls the real herdr pane; a quick flick keeps scrolling. **Wheel scroll speed**
  in Settings → Terminal changes the mouse wheel and trackpad only.
- **Settings → PCs & devices → More settings → This device → Keep screen on** keeps the screen awake while a terminal or chat
  pane is open. It is off by default and needs HTTPS or localhost.
- A font named in **Settings → Terminal → Terminal font**, **Chat → Chat font** or the custom
  interface font only draws where it is installed, and a phone has none of your PC's fonts. To
  use one there, copy its files into `fonts/` under `OVIS_STATE_DIR` (default
  `~/.config/ovis/fonts/`) on the PC, named by family with an optional `-Regular`, `-Bold`,
  `-Italic` or `-BoldItalic` (`D2Coding-Bold.ttf`), as `.woff2`, `.woff`, `.ttf` or `.otf`. The PC
  serves them to its signed-in devices only. Reload the app after adding a file.

On an iPad with a hardware keyboard, the small bar that rises from the bottom when a field gets the
focus is iPadOS's shortcuts bar. It covers the composer and makes iPadOS scroll the whole page on
every tap and keystroke. Turn it off with **Settings → General → Keyboard → Shortcuts**; the
keyboard's globe key still switches languages.

On a computer, install the app from `http://127.0.0.1:7317`. When the app runs on a PC you reach over SSH, tunnel to it first with `ssh -L 7317:127.0.0.1:7317 <this-pc>` and open that address on your own computer; the installer prints this line when you install over SSH.

A plain HTTP LAN address also works in the browser, but it can't install the app or receive push.

The running server sends the alerts. Keep it running, and keep `OVIS_STATE_DIR` across restarts, since it holds the push key and device subscriptions.

## Remote PCs over SSH

Open **Settings → PCs & devices**, choose **Add a connection** and its **SSH** tab (the command palette's **Add PC** does it too), then enter an SSH alias or `user@host` for a Linux or macOS computer. The setup dialog walks you through the host fingerprint, the password or key passphrase, and an explicit install approval. The PC's workspaces then join the sidebar, and chat, files, terminal input and alerts all follow the PC you pick.

**Settings → PCs & devices → Add a connection** has three tabs:

- **Ovis relay** signs this PC in to your Ovis account (**Sign in to Ovis** opens `account.ovis.sh/link` with the code filled in) and shows the **Phone QR code** for the phone's Ovis app, which works from anywhere; a PC already in an account shows a QR code that opens this PC in the Ovis app instead. A phone or tablet is shown no QR code, since it cannot scan its own screen. With no account service on this PC, no sign-in is asked.
- **Tailscale** lists the other PCs of your own Tailscale login; **Connect** reaches one over SSH, never through the relay. When Tailscale is one step from giving the phone an address, it shows that step, each one press: **Get Tailscale**, **Open Tailscale**, or **Open with Tailscale**, which runs `tailscale serve` for this PC. Only when Tailscale refuses the serve (on Linux, a user that is not Tailscale's operator) does it show the command to run once, with `sudo tailscale set --operator=$USER`. The phone needs the Tailscale app on too.
- **SSH** takes an SSH alias, `user@host` or a tailnet name, with the hosts of this PC's ssh config and the PCs saved in herdr one press away; **Connect** opens the setup dialog ([Remote PCs over SSH](remote-pcs.md)). **Add by address**, a text link under the field, takes another PC's Ovis by its `https://` address instead: on that PC, open **Settings → PCs & devices → Pair with a code** (on the **Ovis relay** tab, or under **SSH** where that PC has no relay) and type the six-digit code it shows ([By its address](remote-pcs.md#by-its-address)). At the foot of the tab, **Portal** gives this PC a public address ([Behind a reverse proxy](#behind-a-reverse-proxy)).

A PC added over SSH:

- **SSH runs on the server**, as the web server's account, with its OpenSSH configuration and agent. The browser never opens SSH itself.
- **The remote side gets a private runtime bundle** and a loopback-only bridge, reached through an SSH forward.
- **A herdr already running there** is never stopped or replaced.
- **Bridge updates:** when an app update needs a newer bridge, PCs that connect with their saved key are updated in the background.

More in [remote PCs](remote-pcs.md).

### One always-on PC for all your PCs

With several PCs, you don't need Ovis on each of them. Install it on one PC that stays on, such as a desktop or a home server, and add the others to it as remote PCs. That one app reaches them over SSH and sets up its own bridge on each, so the other PCs need only an SSH server (setup brings herdr where it is missing).

1. **Install Ovis on the always-on PC** as in [Quick start](#quick-start), with its [phone address](#on-your-phone).
2. **On each other PC, stop its own Ovis** if it has one, and keep herdr from starting it again:

   ```sh
   # an install from before the rename has the old id
   herdr plugin action invoke devswha.ovis.stop || herdr plugin action invoke devswha.herdr-web-ui.stop
   herdr plugin disable devswha.ovis || herdr plugin disable devswha.herdr-web-ui
   ```

   On Windows:

   ```powershell
   herdr plugin action invoke devswha.ovis.stop-windows
   herdr plugin disable devswha.ovis
   # an install from before the rename: devswha.herdr-web-ui.stop-windows, then disable devswha.herdr-web-ui
   ```

   From a checkout, stop `bun run start` instead, and whatever starts it again.

   An Ovis left running there still works with the always-on app, but it stays a second app: it sends its own alerts and updates only through its own updater, which the always-on app can at most ask to run. Once it is stopped, the always-on app runs its own bridge there and keeps that bridge on its own version.
3. **Add each PC in the always-on app:** Settings → PCs & devices → **Add a connection** → **SSH**, then approve the install once. A PC already saved in herdr (`herdr machine`) is listed there already: choose **Connect**. The always-on PC must reach it over SSH as the account Ovis runs under, so try `ssh <pc>` there first. A PC the app already had, connected while that PC's own Ovis ran, keeps waiting for that Ovis to come back: right-click its name in the sidebar (press and hold it on a phone) to open its menu, choose **Reconnect / setup** and approve the install.
4. **Open the always-on PC's address everywhere**, in the other PCs' browsers and on your phone, install the app from there, and turn on **Alerts** in it on each device. Pairings and alerts set up with a PC's own Ovis stay with that Ovis, so pair a device again if the new address asks.

Then there is one app to update: each release is downloaded and built once, the bridges on the other PCs follow it in the background (when SSH gets in with the saved key, without a password; otherwise the PC's card offers the update), push alerts come from one place, and no versions have to be kept in step.

- **While the always-on PC is off or asleep**, the other PCs have no Ovis. herdr keeps running on each of them, and its own terminal app works as before.
- **A laptop's sessions go through the always-on PC**, so a laptop that cannot reach it, offline for example, has no Ovis for them.
- **With no PC that stays on**, install Ovis on each PC and keep them on the same version. An app that finds an older Ovis on a PC it adds offers to update it when that Ovis can update itself, and otherwise says why not ([Disconnects and updates](remote-pcs.md#disconnects-and-updates)).

## Access and safety

Anyone who can reach the server can type into your terminals, so what matters is who gets in. It listens on `127.0.0.1` by default, which means only this computer. With no token set, a browser here opens it with nothing at a local name (`localhost`, a `*.localhost` name, a `127.x` address, `[::1]`); under another name, such as the PC's hostname, it is asked to pair (see below). From anywhere else, a request gets in in one of four ways:

- **It is you, says Tailscale.** `tailscale serve` states the requesting device's Tailscale login in a header it strips from anything incoming. A login that matches this PC's own gets in at this PC's full tailnet name (`<pc>.<tailnet>.ts.net`) or its `100.x` address; under another name (a short MagicDNS name, a domain of your own), that device is asked to pair. Another login is refused, and a tagged device (one with no person's login) needs pairing. With `OVIS_TAILSCALE_SERVE_ONLY=1`, which says `tailscale serve` is the only way in, a serve request that states no login is the owner's too, but only while `tailscale status` on this PC lists one login on every node it sees and no tagged node. Where this PC's own Tailscale node is tagged, it has no login of its own: every device pairs, or you name your login in `OVIS_TAILSCALE_OWNER`.
- **It is a paired device.** **Settings → PCs & devices**, on the PC (or on a device already paired), shows a six-digit code that lives ten minutes and a QR code that carries it; on a headless PC, `ovis pair` prints the same ([In a terminal](#in-a-terminal)). The other device enters it once and keeps its own credential in an HttpOnly cookie; the list shows it, and **Revoke** immediately closes its connections and refuses its requests. A script or CLI pairs with `POST /api/devices/pair` and `{"code": "<code>", "label": "<name>"}` (with `X-Herdr-Machine: 1`, `Content-Type: application/json` and `Accept: application/json`), gets its credential back as `{"token": "..."}`, and sends `Authorization: Device <token>` with every request, revocable by itself like any paired device.
- **It holds the token.** `OVIS_TOKEN`, for scripts and proxies, as a cookie after sign-in or as `Authorization: Bearer <token>`. When a token is set, everything else needs it, this computer and your own Tailscale login included: enter it once on each device, and that browser stays signed in for a year. A paired device, or a visitor Portal's own sign-in let in, still gets in without it.
- **It passed Portal's own sign-in.** Only where the app started its own Portal with one (a private link, an Ethereum wallet or an OIDC account: [Who may open the address](#who-may-open-the-address)). Portal tells the app who signed in, and that visitor may watch by default, like a paired watch device, but cannot type, read files, pair or revoke devices, subscribe to push alerts or control Portal. The same headers from anything else are ignored.
- **It comes through the Ovis relay from a phone paired there.** The relay is off by default ([Through the Ovis relay](#through-the-ovis-relay)). A phone pairs once by scanning the relay's QR code under **Settings → PCs & devices**, which gives it a key of its own for this PC, and proves itself with that key on every connection. Through the relay only that key counts, never the token, a device cookie or a Tailscale login. **Revoke** closes its connections at once, as for any paired device.

| How you reach it | What gets you in |
| --- | --- |
| This computer only (default) | Nothing needed. With a token set, the token |
| SSH tunnel (`ssh -L 7317:127.0.0.1:7317 host`) | Nothing needed. With a token set, the token |
| `tailscale serve`, your own devices | Nothing needed: your login. With `OVIS_TAILSCALE_SERVE_ONLY=1` on a one-login tailnet, the owner's phone needs nothing either. With a token set, the token, once per device |
| `tailscale serve` on a tailnet you share with others | Your devices: your login (with a token set, the token once). Theirs: refused unless you pair them |
| Your LAN (`HOST=0.0.0.0` or a LAN address) | Pair each device, or set a token |
| Your LAN over HTTPS (`OVIS_LAN_HTTPS_PORT`, see [On your LAN over HTTPS](#on-your-lan-over-https)) | Pair each device, or the token. Never open, even before the first pairing |
| A public domain, reverse proxy or Portal | Set a token, with HTTPS, and set the proxy up as in [Behind a reverse proxy](#behind-a-reverse-proxy). Never `tailscale funnel` it. Portal can also ask [its own sign-in](#who-may-open-the-address) first |
| The Ovis relay | Paired devices only: pair each phone once by scanning the relay's QR code. No token needed, see below |

The relay needs no token where a public proxy does, because it has no open address. A proxy puts the app itself on the internet: anyone who finds the address reaches it, and until a device pairs, an install with no token lets them in. Through the relay, a request reaches this PC only inside an encrypted connection that a phone opens with the PC's public key from the QR code, and the PC then admits it only with a valid pairing code or the key of a phone it paired before. Turning the relay on also closes the device gate when it was still open.

Until the first device is paired, and with no token set, a server bound to `0.0.0.0` or a LAN address is open to every other device that reaches it over the network, under whatever name it uses: the server warns on startup. A request from this PC itself over loopback (a browser here that opens a local address, or a reverse proxy running on this PC) gets in without pairing only under a local name (`localhost`, a `*.localhost` name, a `127.x` address, `[::1]`) or this PC's own tailnet name or `100.x` address; under any other name, such as a domain the proxy passes on, it is asked to pair. A browser here that opens this PC's LAN address arrives like any other device on the network. Behind a proxy on this PC while its Tailscale login is known, as with `tailscale serve`, a request that carries no login needs pairing from the start, unless `OVIS_TAILSCALE_SERVE_ONLY=1` applies as above. The first pairing closes access once the browser has its new device cookie (a script that pairs for a JSON token closes it at once); if the cookie is blocked, retry after checking browser and proxy cookie settings. Once closed, the gate stays closed: revoking every device does not reopen it. This also applies behind a proxy with its own authentication. Without a token, this computer itself stays in at a local name whatever happens, so you can never lock yourself out: revoke everything and pair again from `http://localhost:7317`. With a token set, this computer signs in with the token.

A token is a credential on the wire as much as a cookie is: on plain `http://`, anyone on the network path reads it, and then every keystroke after it. Reach this PC over Tailscale, put it behind a TLS-terminating proxy, or keep it on loopback and tunnel in; the server says so on startup when it is bound to another address over http.

The pairing code is a one-time secret: five wrong tries spend it.

### On your LAN over HTTPS

A phone on the same network as the PC can reach Ovis directly over HTTPS, beside the address it uses today (a tunnel, `tailscale serve`, loopback). It is off unless you set `OVIS_LAN_HTTPS_PORT` (for example `7318`) where Ovis starts, as with `HOST` and `PORT` ([Configuration](#configuration)).

- **Where it listens.** On that port of each private IPv4 address the PC has (`10.x`, `172.16-31.x`, `192.168.x`, `169.254.x`), never on every address. `OVIS_LAN_HTTPS_HOST=<address>` binds one address instead (`0.0.0.0` only when you write it). The main listener stays as it is. The addresses are read when Ovis starts: restart it after the PC joins another network.
- **Who gets in.** Only clients on a private IPv4 network, and only with the token or a paired device: never "this computer", a Tailscale login, the bridge token or an open install, even before the first device is paired. Pair a device with a code shown on the PC (Settings → PCs & devices): a code started through the relay is not taken here. A code has five tries of its own here, so wrong tries here never spend it for a phone pairing another way. Twenty wrong codes within ten minutes pause pairing here for ten minutes, and wrong tokens from every address here share one budget.
- **Its certificate.** Unless you give one, Ovis makes a self-signed certificate on first start and keeps it in the state folder (`lan-https/`, the key readable only by you). It names the PC's addresses, and a new one is made when they change or it runs out (after 825 days). Startup prints each address with the certificate's SHA-256 fingerprint.
- **Your own certificate.** Set `OVIS_LAN_HTTPS_CERT` and `OVIS_LAN_HTTPS_KEY` to PEM files, for example from a local CA made with [mkcert](https://github.com/FiloSottile/mkcert) (`mkcert -install`, then `mkcert 192.168.1.20` with the PC's address).

A bad value, a busy port or a certificate that does not load turns only this listener off, with a message at startup.

**Trust the certificate before you sign in through it.** A browser warns about a certificate it does not know, and clicking through that warning without checking it is how someone else on the network would collect your token or pairing code. Either:

- **Compare the fingerprint** the browser shows (the padlock or the warning's details) with the one Ovis printed, and continue only when they match. That is enough for a browser tab, but browsers turn off service workers on such a page, so the installed app, alerts and the microphone need the next way.
- **Trust a local CA on the phone.** Use the mkcert way above and copy mkcert's `rootCA.pem` (`mkcert -CAROOT` says where it is) to the phone. The self-signed certificate Ovis makes is not a CA, so phones do not offer to trust it this way: for it, compare the fingerprint.
  - iPhone and iPad: open the file (AirDrop or Files), install the profile in Settings → General → VPN & Device Management, then turn it on under Settings → General → About → Certificate Trust Settings.
  - Android: Settings → Security → Encryption & credentials → Install a certificate → CA certificate (the menu names differ between makers).

Keep the main listener off the same LAN address over plain http (`HOST` set to that address) while you use this: the browser keeps one cookie per address, so signing in over HTTPS signs that http tab out.

### Behind a reverse proxy

**Set a token first** (`OVIS_TOKEN`). A proxy on this PC connects from this PC, so the server knows a proxied request only by what the proxy sends: an `X-Forwarded-For` header (or another forwarding header), or a `Host` that is not `localhost` or `127.0.0.1`. A proxy that sends neither makes every visitor count as this computer: they get in with nothing, and pairing a device does not close it. nginx's plain `proxy_pass` is such a proxy. With a token set, every visitor needs the token whatever the proxy sends.

The proxy has to do four things:

- keep the browser's `Host`, so the app's own requests are not refused as coming from another site (`invalid_origin`);
- send `X-Forwarded-For`, so a visitor is not taken for this computer;
- send `X-Forwarded-Proto: https` when it serves HTTPS, so cookies are marked Secure and the app's own requests are accepted;
- pass the WebSocket upgrade for `/ws`, which carries the terminal.

Caddy does all four by default, and gets the certificate itself:

```caddyfile
herdr.example.com {
	reverse_proxy 127.0.0.1:7317 {
		header_up -Tailscale-User-Login
	}
}
```

nginx does none of them by default:

```nginx
map $http_upgrade $connection_upgrade {
    default upgrade;
    ''      close;
}

server {
    listen 443 ssl;
    server_name herdr.example.com;
    ssl_certificate     /etc/letsencrypt/live/herdr.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/herdr.example.com/privkey.pem;

    location / {
        proxy_pass http://127.0.0.1:7317;
        proxy_http_version 1.1;
        proxy_set_header Host $http_host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header Tailscale-User-Login "";
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection $connection_upgrade;
        proxy_read_timeout 1h;
        proxy_buffering off;
    }
}
```

The `map` block goes in the `http` section. `proxy_read_timeout` keeps an idle terminal connected, and `proxy_buffering off` lets the PC list update live.

Both examples drop a `Tailscale-User-Login` header a visitor sends. That header is how `tailscale serve` names your own login, and on a PC that runs Tailscale the server trusts it from any proxy on this PC, so a public proxy must not pass a visitor's copy on. With a token set the server asks for the token whatever that header says, so a proxy that does pass it on gives a visitor nothing.

**If the proxy already signs people in** (basic auth, Authelia, oauth2-proxy and the like), let it hand the app the token, so nobody signs in twice and Settings stops warning that this address is open. Set `OVIS_TOKEN`, then have the proxy send it on every request it lets through, the terminal's `/ws` connection included. In Caddy, inside `reverse_proxy`:

```caddyfile
		header_up Authorization "Bearer {env.OVIS_TOKEN}"
```

In nginx, inside `location /`:

```nginx
        proxy_set_header Authorization "Bearer <your token>";
```

The proxy's own sign-in is then the only one: anyone it lets through gets in, and nobody needs to pair a device. Settings then offers no **Sign out**: the proxy would send the token again with the next request, so signing out is done at the proxy. Keep the app's port closed to everything but the proxy, as `HOST=127.0.0.1` does.

To check the app's gate, request its `/api/session` directly without a token: it must answer 401.
If the proxy signs people in, also check that a signed-out visitor cannot reach the app through
the public address.

[Cloudflare Tunnel](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/) gives this PC a public HTTPS address on a domain in your Cloudflare account, with no port open on this PC. `cloudflared` does all four things with no settings: Cloudflare keeps the public `Host`, sends `X-Forwarded-For` and `X-Forwarded-Proto: https`, and passes the `/ws` upgrade. Keep `HOST=127.0.0.1` and set `OVIS_TOKEN` first, then [create the tunnel and route its hostname](https://developers.cloudflare.com/tunnel/features/locally-managed-tunnels/create-local-tunnel/) (`cloudflared tunnel login`, `cloudflared tunnel create ovis`, `cloudflared tunnel route dns ovis herdr.example.com`) and point that hostname at the app in `~/.cloudflared/config.yml`:

```yaml
tunnel: <tunnel ID>
credentials-file: /home/<you>/.cloudflared/<tunnel ID>.json
ingress:
  - hostname: herdr.example.com
    service: http://127.0.0.1:7317
  - service: http_status:404
```

`cloudflared tunnel run ovis` then starts it. A tunnel made in the Cloudflare dashboard ignores this file: set its public hostname's service to `http://127.0.0.1:7317` there.

To try it without an account, `cloudflared tunnel --url http://127.0.0.1:7317` prints a random `https://<words>.trycloudflare.com` address. It changes on every run, and cookies and the installed app are tied to the address, so it suits a test only. A quick tunnel also carries no [Server-Sent Events](https://developers.cloudflare.com/tunnel/get-started/quick-tunnels/), so the sidebar and the PC list may not update by themselves.

Unlike the Caddy and nginx examples, Cloudflare passes on a `Tailscale-User-Login` header a visitor sends. Keep a token set, which makes that header give a visitor nothing, and to drop it as well, add a [Request Header Transform Rule](https://developers.cloudflare.com/rules/transform/request-header-modification/) for that hostname that removes it. Do not set `OVIS_TAILSCALE_SERVE_ONLY=1` on a PC a tunnel reaches.

Cloudflare Access can put its sign-in in front of that hostname, but it adds no `Authorization` header to the requests it lets through, so keep the app's own gate on behind it: each device signs in to Access, then enters the token once or is paired from **Settings → PCs & devices**. A script reaches the app through Access with an Access [service token](https://developers.cloudflare.com/cloudflare-one/access-controls/service-credentials/service-tokens/), allowed by a **Service Auth** policy, in its `CF-Access-Client-Id` and `CF-Access-Client-Secret` headers, plus `Authorization: Bearer <your token>` for the app. The Android app cannot get past the Access sign-in ([#2008](https://github.com/ovis-sh/ovis/issues/2008)): open the address in the phone's browser instead.

[Portal](https://github.com/gosuda/portal-tunnel) gives this PC a public HTTPS address with no account and no domain of your own. From v2.6.1, its `--http-route` does all four things and can drop a header a visitor sends; the plain `portal expose 7317` sends no `X-Forwarded-Proto`, so the app's own requests are refused (`invalid_origin`).

**On a PC that runs Tailscale, keep `--strip-request-header Tailscale-User-Login` in the command.** Without it Portal passes on a visitor's copy of that header, and with no token set the server trusts it, so a visitor who sends your Tailscale login gets in. Do not set `OVIS_TAILSCALE_SERVE_ONLY=1` while Portal runs either: it says `tailscale serve` is the only way into this port, and Portal is another (see [Configuration](#configuration)). `tailscale serve` is the simpler route on such a PC.

Set `OVIS_TOKEN` to a long random value first (for example from `openssl rand -hex 32`; [In a terminal](#in-a-terminal) says where settings go), then start Portal:

```bash
portal expose --http-route /=7317 \
  --strip-request-header Tailscale-User-Login \
  --name herdr-$(openssl rand -hex 8) \
  --identity-path ~/.config/portal/herdr.json \
  --relays <relay> --discovery=false --hide
```

Take `<relay>` from `portal list`; it has to run v2.6.1 or later, and be one you trust. A `portal` process on this PC ends the HTTPS connection, so the relay sees connection addresses, timing and volume, not the traffic, but it holds the certificate for its domain, so a relay set up to intercept could read it ([Portal's security model](https://gosuda.github.io/portal-tunnel/security-model)). `--discovery=false` keeps one address, which cookies, the installed app and alerts are tied to; `--hide` keeps it off the relay's public list; the identity file keeps the same name from one start to the next.

Portal prints `service ready at https://<name>-<address>.<relay>:443`. That address belongs to the identity, so nobody else can take it, even while Portal is stopped: keep the identity file private and keep using it. Check it as above: `https://<name>-<address>.<relay>/api/session`, opened from another device without signing in, must answer 401. Then open it on the phone and sign in with the token, or pair the phone from **Settings → PCs & devices → Pair with a code** on the PC. Use that address, not the shorter `https://<name>.<relay>`, which another identity can claim while Portal is stopped.

**Settings → PCs & devices → Add a connection → SSH → Portal** (one row at the foot of the tab: where Portal is not installed, too old or has no token, one line and a link here; else **Settings** opens its controls) runs that command for you once Portal v2.6.1 or later is installed on this PC ([Portal's install script](https://github.com/gosuda/portal-tunnel#quick-start) puts `portal` in `~/.local/bin`): enter a relay and press **Start**, after choosing [who may open the address](#who-may-open-the-address). It starts only with `OVIS_TOKEN` set and `OVIS_TAILSCALE_SERVE_ONLY` off. The address and its QR code show on every signed-in device, any device that can type into your terminals can stop it, and one left on comes back when the app restarts. If Portal stops on its own, the app starts it once more on the same relay and identity (**Recovering…**); if that fails too, the panel shows the error with Portal's output, and **Stop** and then **Start** begin again. The app keeps an identity file of its own in `OVIS_STATE_DIR`, so its address stays the same from one start to the next and differs from the one a `portal` you run yourself has.

At startup, the app waits for any recorded Portal process to stop before answering requests. If `portal/state.json` under `OVIS_STATE_DIR` is damaged, or the recorded process cannot be identified or stopped, requests fail closed rather than risk exposing a server restarted without a token. Check the server log. After confirming that this app's Portal process has stopped, repair or remove only `portal/state.json` and restart the app. Keep `portal/identity.json` to preserve the address; never discard the state record while its tunnel may still be running. Servers on different ports need separate state directories to control their own Portal addresses.

**Sign out of this PC** in Settings → PCs & devices → More settings → Devices and access clears, after asking once, this browser's token and device cookies, and ends its Portal session; terminal sessions and agents keep running. It does **not** sign out of Google or your company identity provider, which can sign you straight back in through Portal: sign out there too if you want the next visit to ask for credentials. Sign out is not offered when a proxy sends the token in the `Authorization` header (sign out at the proxy), or for automatic local or Tailscale access.

If `devices.json` under `OVIS_STATE_DIR` (default `~/.config/ovis`) is corrupt or unreadable, the server keeps unrecognized external clients out and preserves the file. Local access and the owner's trusted Tailscale login without a configured token, and a valid token, still work. Settings → PCs & devices and the server log explain the error. Restore a valid registry from backup or fix its permissions, then restart; pairing and device changes remain disabled until it is repaired.

Nothing is typed without you:
- Input typed while disconnected waits as a draft for you to send or discard.
- A follow-up already in the agent's queue stays there when you disconnect. Ovis can also deliver a follow-up in its own queue after checking your access and the original session. If a message comes back marked **Not confirmed**, check the terminal before you send it again. Held messages wait for **Send now** or **Discard**.
- A typed answer that picks an option of an approval, plan or menu waits for **Confirm**.

Attaches and reconnects wait when another client holds the terminal. **Open here** on the waiting
notice explicitly takes that pane with `--takeover`: the other web bridge waits in turn, while a
standalone `herdr terminal attach` exits. The herdr TUI stays connected.
Observe connections cannot take a pane, and a displaced bridge never takes it back automatically.

#### Who may open the address

By default the app's own token or a paired device lets a visitor in, as above. **Settings → PCs & devices → Add a connection → SSH → Portal** also offers to put Portal's own sign-in in front of the whole address, so a visitor must pass it before the app is reached at all:

- **Token or paired device only** is the default: Portal asks no sign-in of its own.
- **Private link** (`--auth credential`) lets in only people you send a link to. While Portal runs, **Invite someone** takes a name and 1, 7, 30 or 90 days (30 by default) and shows the link once. It is a bearer secret: whoever holds it gets in until it expires, so send it only to its person; the app keeps no copy, and the link works only for that Portal address. Add link names to the list to accept only links issued to those names; **with none, every unexpired link you issue works**. A browser that is in through Portal's own sign-in cannot issue links, or a link's holder could issue a new one before theirs expires.
- **Ethereum wallet** (`--auth siwe`) lets in only the wallets you list, each proving itself with a signature. At least one is required here: with none, Portal would let any wallet in.
- **Google or company login** (`--auth oidc`) lets in only the verified emails, `@domain`s (the exact domain) and `sub:<id>` accounts you list, signed in at an OpenID Connect provider: Google, or any https issuer. Register **both redirect URIs** the running panel shows, for the address-bound host and for the short host: registering only one leaves the other with `redirect_uri_mismatch`. Put the provider's client secret in `OVIS_PORTAL_OIDC_CLIENT_SECRET` in the server's environment: the app hands it to Portal's environment and nowhere else, so it is never typed in the panel, shown in a process list or saved.

Whoever passes Portal's sign-in may **watch by default**, with no app token asked, under the same restrictions as a paired watch device: no terminal input or resize, file reads, workspace changes, pairing or device changes, push subscriptions, or Portal Start, Stop and **Invite someone**, whatever role an invitation names. The owner's app token still gives drive access, and an existing paired device keeps its role; no link name, wallet or OIDC account is guessed to be the owner.

Each invitation stores its name and `watch` role in `portal/state.json`, never its bearer link. Issuing another link for the same name sets it to watch again; a request cannot choose a drive role. Missing invite records and missing roles default to watch. Giving someone the app token or a driving device still gives them a shell as your user on this PC.

Portal checks its sign-in on every request, and the app closes such a browser's open terminal connection and live updates every 5 minutes so they too come back through Portal: a link that expires, a name taken off the list or a sign-out ends a page left open within 5 minutes. The sign-in choice is saved with the rest of Portal's state and changed only while Portal is stopped. **Settings → PCs & devices** says who signed in through Portal, above its devices.

A sign-in needs **Portal v2.7.3 or later on this PC**, one whose `portal expose --help` lists `--auth`, `--auth-allow`, `--auth-identity-headers` and `--auth-identity-proof`. On an older Portal the panel offers no sign-in ("This Portal does not support it yet"), and **Start** with a sign-in refuses it, says which version this PC has, and asks you to update Portal or start without a sign-in. Without a sign-in, v2.6.1 is still enough. With a sign-in, visitors on the short address sign in again after Portal restarts or registers again; the address that holds the identity, and invite links, keep working.

Portal proves to the app who signed in with a secret the app makes at each launch of that Portal and keeps in memory only. The app ignores the identity headers on any request without that proof, so another proxy on this PC, a local process or any other way to the app's port gets nothing by typing them. Whoever can read the server's or Portal's environment can read the proof, as with `OVIS_TOKEN`. A `portal expose` you run by hand with `--auth` is just a proxy to the app, which still asks for its token.

## Herdr app terminals

The [Herdr desktop app](https://herdr.dev/download/) runs its terminals on herdr-core (`hc`), a
runtime apart from herdr's TUI server. Ovis can show those terminals instead of the TUI's: this
PC's panes are then the app's. One server serves one runtime, chosen as it starts:

1. `OVIS_RUNTIME` (`herdr` or `herdr-core`) in the server's environment, when it is set;
2. else the choice made in **Settings → Runtime** (saved as `runtime-<port>.json` in the state folder);
   On a PC the one-line installer sets up on herdr-core, its own first start has the server save
   herdr-core here (`OVIS_FIRST_RUNTIME`, supported releases), so that PC stays on it when a herdr trace
   appears later;
3. else what the PC has: the fresh-install rule, which only a PC with no saved choice goes by. Any trace of herdr's TUI (a file named `herdr` on the `PATH` or in
   `~/.local/bin`, `~/.config/herdr/config.toml`, its socket or a named session's) or an Ovis that ran
   as a herdr plugin keeps herdr, and nothing is run to decide it. Only a PC with neither looks for
   herdr-core, the Herdr app's included, and picks it when an `hc` answers `--version`.

Ovis needs **herdr-core 0.1.23 or newer** speaking protocol generation 1. This applies to the
`hc` command, the running core and each core reached through it on another PC. After an update,
`hc --version` may already show the new release while a previous core still runs. Ovis leaves an
older core and its terminals running. Update it and restart it when you can interrupt the work
there, then reconnect. Settings shows an update hint when the installed command is too old to use.

With `OVIS_HC_BIN` set Ovis runs that hc and no other. Otherwise it looks in the usual install
places, then the `PATH`, and runs a candidate only
when it and every folder on the way to it belong to you or root and nobody else can write them (on
Windows, only from inside your profile folder). When nothing is found, the error names each `hc`
passed over and why: set `OVIS_HC_BIN` to the `hc` you trust, or, for an installer-made
`~/.local/bin` that is group-writable, run `chmod g-w ~/.local/bin`.

**Settings → Runtime** says which runtime this PC serves and, when the PC has the other one too,
offers **Switch**, which saves the choice and restarts Ovis on it. Text left unsent in one
runtime's panes waits in **Recover unsent text**. A start that fails on the chosen runtime goes back
to the previous one. Only a device that drives this PC can switch, and only under Ovis's own
launcher (the one-line install or `bun run start`); when `OVIS_RUNTIME` is set, it decides. On Windows
the automatic choice stays on herdr. The desktop app always serves its own bundled herdr-core, and
Settings cannot switch it: to see herdr TUI's terminals, install Ovis with the one-line installer
instead.

On a phone using herdr, choose **Reading mode → Read a copy** to search, select and scroll
up to 2,000 recent lines without moving another viewer. Use **Refresh** for newer output.
See [what moves to herdr-core](runtime-move.md) before choosing a runtime.

**Moving everything to herdr-core.** On a Linux or macOS PC where Ovis serves herdr's TUI through
its own launcher and no Herdr app is installed, **Settings → Runtime** offers **Move everything to
herdr-core**. It shows its plan first, then rebuilds every workspace, tab, split and pane name on
herdr-core. Check which agents can resume and confirm any fresh starts. Shells open in the same
folder when it still exists. The move waits while an agent works or a shell runs a command.
Scrollback and programs running in a shell stay behind, and
herdr itself is never closed. Without herdr-core, it installs herdr-core 0.1.23 into `~/.local/bin`
first (checked against a pinned checksum, no sudo). [Moving herdr's session to
herdr-core](runtime-move.md) has the details.

On a Linux or macOS PC with no herdr and no earlier Ovis plugin, the one-line installer sets this up
by itself: no herdr, herdr-core 0.1.23 where none is installed and no Herdr app is, the release's compiled
server on herdr-core, herdr-core saved as Settings' choice, and a user service that starts it at login (`systemctl --user status ovis` on
Linux, the `sh.ovis.server` LaunchAgent on macOS; none with `--no-service`).
See [INSTALL.md](../INSTALL.md#2-choose-the-install-method).

- **Sidebar:** each of the app's spaces is a workspace and each of its tabs a tab; every terminal
  block in a tab is a pane. A terminal an agent started with `hc run` has a tab of its own beside
  its agent's; any other terminal no tab holds is under **Other terminals**.
- **Starting an agent:** the agent's command is typed into the pane's shell, so it starts only in a
  pane that runs a plain shell (sh, bash, zsh, fish and the like; PowerShell or cmd on Windows)
  with nothing else running in front of it. On Windows an argument the shell would change is
  refused before anything is typed, and where PowerShell's execution policy blocks scripts (the
  Windows default) an agent installed with npm fails to start, and the pane says why.
  If Ovis created the pane but could not confirm a start or resume, choose **Open Terminal**
  to check the program in that pane before trying again.
- **Status and alerts:** Ovis uses the agent's reports and, where available, verified prompts
  and session activity. An agent without a known state stays visible under **Status unknown**
  when grouped by state. Open Terminal to check on it.
- **Pins and read finishes** are shared with the Herdr app, through herdr-core's terminal labels.
- **Terminal:** the terminal takes the size of the viewer that last typed in it or resized it, and
  the browser keeps the scrollback, 10 MB of it for each terminal unless Settings > Terminal >
  Scrollback says otherwise (2 to 50 MB, for terminals opened after the change). Each attach starts
  with all the history herdr-core keeps for the terminal, up to its last 10,000 lines; a second
  device that opens a pane already open elsewhere starts with its newest 128 KB.
- **Chat:** while a line the terminal wrapped is on screen, a grey suggestion Claude Code or Hermes
  leaves in an empty input box reads as typed text, and a send waits for you to confirm it. pi's
  chat needs the pi extension ([Supported agents](#supported-agents)); agents whose chat needs
  herdr's session report, OpenCode for example, use Terminal.
- **Layout:** on a herdr-core no Herdr app arranges, Ovis keeps the layout itself
  ([its format](herdr-core-layout.md)); where the Herdr app arranges it, Ovis shows the app's
  layout and hides the actions that would change it.
- **Find in terminal** searches the current screen and the history loaded on this device.
  Use the arrows to go between matches. Swipe to scroll, then long-press and drag the
  selection handles to copy or quote text. Other viewers keep their own position.
  A full-screen program on the alternate screen has only its current screen to search.
- **Plugins:** herdr plugin actions require the herdr TUI runtime.
- **Worktrees:** Ovis can manage worktrees when it owns the local core's layout.
- **Other machines:** each machine the core reaches (`hc machine add vps`, or added in the Herdr
  app) is a PC of its own in the sidebar, reached through this PC's core with nothing of Ovis
  installed on it. Its files are read there, as its user; diffs, git, file search and editing are
  not offered for it. Temporary machines (`hc machine add --temp`) are not shown.

## Configuration

The `HERDR_WEB_*` names these settings had before Ovis took its name (`HERDR_WEB_UI_REF` for `OVIS_REF`) are renamed once, the first time Ovis starts through the plugin or the `ovis` command after the update: in the plugin's `env` and `.env` files the line is rewritten in place (the old file is kept beside it as `.bak`), and one set anywhere else, such as a shell or a service unit, is used for that start and written to the plugin's `env` file. A server started directly (`bun run server`, or a service unit that runs it) reads an old name it is started with but writes it nowhere, so rename the setting in that unit or shell yourself before you remove the old name. Where both names are set, the `OVIS_*` one wins and nothing is rewritten.

| Variable | Default | Purpose |
| --- | --- | --- |
| `HOST` | `127.0.0.1` | Bind address. Use `0.0.0.0` or a LAN address only with `OVIS_TOKEN` set or once a device is paired: until then that address is open to any other device that reaches it (see [Access and safety](#access-and-safety)) |
| `PORT` | `7317` | HTTP and WebSocket port. Left unset, the one-line install takes the next of 17317, 27317, 37317 and 47317 when 7317 cannot be opened, keeps that port for later starts, and the installer and the **Ovis status** action print the address. A port set here is never changed |
| `HERDR_SOCKET` | `~/.config/herdr/herdr.sock` | herdr socket for API calls and terminal attach; for a named session, `~/.config/herdr/sessions/<name>/herdr.sock`. The one-line install follows the socket of the herdr session that starts it, unless its settings file sets this ([In a terminal](#in-a-terminal)) |
| `HERDR_RPC_COUNT` | unset (off) | `1` counts the server's requests to herdr's socket API per method and writes the tally as one line on standard error when the server exits cleanly (the one-line install keeps it in its server log). The counts are sent nowhere |
| `OVIS_TOKEN` | unset | Shared token for scripts and proxies. Once set, every client that is not a paired device needs it, this computer and your own Tailscale login included |
| `OVIS_LAN_HTTPS_PORT` | unset (off) | Opens an HTTPS listener on this port for devices on the same network, beside the main one; only the token or a paired device gets in there (see [On your LAN over HTTPS](#on-your-lan-over-https)) |
| `OVIS_LAN_HTTPS_HOST` | unset (every private IPv4 address) | The one IPv4 address that listener binds instead; `0.0.0.0` only when written |
| `OVIS_LAN_HTTPS_CERT`, `OVIS_LAN_HTTPS_KEY` | unset (self-signed, kept in the state dir) | PEM files of your own certificate and key for that listener, for example from a local CA; set both or neither |
| `OVIS_CSP` | unset (enforced) | `report-only` sends the policy as `Content-Security-Policy-Report-Only`: the browser reports what it would block and the app keeps working |
| `OVIS_FRAME_ANCESTORS` | unset (`'none'`) | Whitespace-separated `https://` origins (no wildcards, paths or credentials) allowed to frame the app, for example an internal dashboard you control. Invalid values are logged and ignored, so the default `'none'` stays. The owner signed in through `tailscale serve` needs no cookie, so a listed origin frames a signed-in app for them: list only origins you trust as much as this PC |
| `OVIS_TAILSCALE_OWNER` | this PC's Tailscale login | The Tailscale login that gets in through `tailscale serve` without pairing, at this PC's full tailnet name, its `100.x` address or a local name. Set it on a PC whose Tailscale node is tagged, which has no login of its own |
| `OVIS_TAILSCALE_SERVE_ONLY` | unset (off) | `1` declares `tailscale serve` the only way anything reaches this port. Then the owner's own device gets in through serve without a code, on a tailnet one login owns with no tagged node. Enable it only when no public reverse proxy, tunnel or other forwarding server exposes this port: a visitor through one would otherwise get the owner's access. It also keeps the [Ovis relay](#through-the-ovis-relay) off |
| `OVIS_TAILSCALE_HTTPS_PORT` | unset (first free of 443, 8443, 7317, 17317) | The HTTPS port the installer publishes the app on with `tailscale serve`, and the one **Settings → PCs & devices → Add a connection → Tailscale** suggests. When another service already uses it, the installer stops and says so instead of taking another port |
| `OVIS_RELAY_URL` | `wss://relay.ovis.sh` | The [Ovis relay](#through-the-ovis-relay) this PC connects to while the relay is on: a `wss://` address with no path, such as [your own](#running-your-own-relay). Unset, the PC chooses a [regional relay](relay.md#regional-relays) when one answers much faster, else `relay.ovis.sh`, and fails over to `relay.ovis.sh` if a regional relay becomes unreachable. Read when the server starts; a value that is not such an address keeps the server from starting |
| `OVIS_RELAY_APP_URL` | `https://app.ovis.sh` | The address the relay's QR codes open on a phone: an `https://` address with no path. Set it when you [host the app yourself](#running-your-own-relay). A value that is not such an address keeps the server from starting |
| `OVIS_STATE_DIR` | `~/.config/ovis` | Push keys, device subscriptions, PC registrations, update builds, the app's Portal and relay identities, and the Portal sign-in you chose |
| `OVIS_PORTAL_OIDC_CLIENT_SECRET` | unset | The OIDC client secret for **Google or company login** in Portal's panel ([Who may open the address](#who-may-open-the-address)). Read at each start into Portal's environment only; set here, it cannot be changed from the app |
| `OVIS_OPENAI_API_KEY` | unset | OpenAI API key for [voice input](#voice-input). Set here, it cannot be changed from the app |
| `OVIS_OPENAI_BASE_URL` | `https://api.openai.com/v1` | OpenAI-compatible API root for voice input |
| `OVIS_AUTO_UPDATE` | `0` | `1` installs new releases without asking |
| `OVIS_UPDATE_CHANNEL` | unset (`stable`, or `beta` in a beta build of the desktop app) | `beta` also offers the [beta builds](#beta-builds) made from main; `stable` turns them off whatever the state dir's `update-channel` file says |
| `OVIS_CODEX_APP_SERVER` | unset (off) | Set to `1` on the Ovis host to use a private app server for supported new Codex launches on local herdr-core on Linux and macOS. This lets Chat send turns and answer approvals directly, and finish `$skill`, `/review`, `/rename`, `/goal`, `/status`, `/usage`, `/mcp` and `/skills` without the terminal ([how](agent-commands.md#codex-on-its-own-app-server)). Codex's own remote control (`/rc`) is unavailable in these panes. |
| `OVIS_CODEX_THREAD_ID` | unset (on) | Set to `0` before the first local Codex launch to skip [automatic thread ID setup](sdk-sessions.md#identify-a-local-codex-conversation). It leaves an ID already on the status line in place. |
| `OVIS_CODEX_SHELL` | unset (off) | Set to `1` to enable the [Codex integration in new Bash and zsh terminals](sdk-sessions.md#follow-codex-in-an-interactive-shell). This also uses a private server for supported commands. |
| `OVIS_TELEMETRY` | unset (on) | `0` sends no [anonymous usage counts](#anonymous-usage-counts), whatever the switch in Settings says. `DO_NOT_TRACK=1` does the same |
| `OVIS_PUSH_SUBJECT` | this repository's URL | VAPID contact URL or `mailto:` address |
| `OVIS_BUNDLE_MANIFEST` | unset | Remote-PC bundle manifest (path or URL) that overrides local and published bundles |
| `OVIS_HERDR_BIN` | `herdr` | herdr executable used for terminal attach |
| `OVIS_RUNTIME` | chosen | `herdr-core` shows the terminals of [herdr-core](https://herdr.dev/core) (`hc`), the core the Herdr desktop app runs on, instead of herdr's TUI server. Set, it wins over Settings: see [Herdr app terminals](#herdr-app-terminals). The desktop app always uses its own herdr-core |
| `OVIS_HC_BIN` | found | The hc executable used with `OVIS_RUNTIME=herdr-core`, and the only one tried when set: one whose `--version` does not say `hc …` stops the server (see [Herdr app terminals](#herdr-app-terminals)). `HC_SESSION` and `HC_SOCKET` pick the core as for any hc command |
| `OVIS_SSH` | `ssh` (Git for Windows' on Windows) | OpenSSH client for [remote PCs](#remote-pcs-over-ssh); the `sftp` and `ssh-keygen` beside it are used too |
| `OVIS_APP_NAME` | unset (`Ovis`) | The name the installed app has on a phone or computer, for example the PC's name, so each PC's app can be told apart. An app already installed takes the new name when the browser next updates it. Keep it short: a home screen cuts a long label |
| `OVIS_PASTE_DIR` | `<pane cwd>/.ovis` | Where pasted and attached files are saved: an absolute path or `~/…`. Set it to keep them out of your projects; an agent may then ask before reading one. It covers the panes of this server's PC; a remote PC keeps the default |
| `OVIS_MEDIA_ROOTS` | unset | Folders besides its own that a rendered HTML page may play a video or sound from, through a symlink beside it or a `../` link: absolute paths separated by `:` (`;` on Windows). Any page can then find out which files exist there. A large video plays from an address made for that render, for 30 minutes, from the device's network address that opened the page; the page's own script can share that address, so anyone behind the same network address can play that file meanwhile. On a Mac, every folder from the one named here down to the file must belong to the user Ovis runs as and be writable by no one else, or nothing in it plays |
| `CODEX_HOME` | `~/.codex` | Where Codex sessions are read |

## Updates

The one-line install on Linux and macOS, and `bun run start`, look for a newer **release** 10 seconds after start and then every 5 minutes. A release is a `vX.Y.Z` tag ([changelog](../CHANGELOG.md)); commits between releases never reach installs. When a new version is out, a line under the header names it, and its **Update** button installs it and shows the install's steps; **Settings → About** has the same controls and the full error when an install fails. The release's notes are there too, under **What's new**, in the app's language, with **Show every change** opening that release's changelog. After the update and the reload, the line says which version now runs until you close it, and **Settings → About** keeps the notes under **What the last update brought**. To install releases without asking, set `OVIS_AUTO_UPDATE=1`.

An update is installed beside the running server, which keeps serving meanwhile: on Linux and macOS, the compiled server the one-line installer put in place downloads the new release's server and checks its signature, and a source install builds and typechecks the release in a private checkout. The new server must pass a health check, or the previous one comes back. herdr and your agents keep running, and a **Reload app** notice lets you save drafts before the new frontend loads.

On Windows, the one-line install of the compiled server does not update itself: **Settings → About** says to run the installer again (`irm https://ovis.sh/install.ps1 | iex`), which stops the running server, puts the new release in its place and starts it.

After a `git pull` and a build in the checkout the app runs from, reloading the page cannot bring the update in: the server keeps running its old code. The page says so in place of the **Reload app** notice and asks you to restart Ovis on the PC. On herdr-core, the one-line install restarts with `ovis stop`, then `ovis start`; on herdr, with its actions in herdr:

```sh
herdr plugin action invoke devswha.ovis.stop
herdr plugin action invoke devswha.ovis.start
herdr plugin action invoke devswha.ovis.stop-windows    # on Windows
herdr plugin action invoke devswha.ovis.start-windows
```

From a checkout, stop `bun run start` and run it again.

A source install updates only from a clean checkout: `main`, or the one the installer made. Local changes block an update, and they are never overwritten. More in [app updates](app-updates.md).

### Beta builds

A PC can also take the beta builds made from `main`: once a day the newest commit whose checks pass
is tagged `beta/vX.Y.Z-beta.N`, where X.Y.Z is the next release. They are off unless you opt in, and a PC that
did not is never offered one. To opt in, write `beta` to the `update-channel` file in the state dir
(`~/.config/ovis/update-channel`, or `OVIS_STATE_DIR`'s), or set `OVIS_UPDATE_CHANNEL=beta`. The
next check, within 5 minutes, offers the newest beta, and it installs like a release. To leave,
remove the file or write `stable`: nothing is downgraded, and the PC waits for the next release.

A beta build of the desktop app has a switch for it: **Settings → About → Get beta updates** (Mac and
Linux; there are no beta builds of the Windows app). A release build does not show it: to get the
betas there, install a beta build of the app from the
[desktop-beta](https://github.com/ovis-sh/ovis/releases/tag/desktop-beta) release, which then
follows the betas by itself, also through the releases it updates to. Turning it off downgrades
nothing: the app keeps the beta it runs until a newer release. `OVIS_UPDATE_CHANNEL` wins over the
switch, which is then not shown.

### Updating herdr

herdr itself is updated from **Settings → About → Update herdr**. herdr refuses `herdr update` typed into one of its panes ("run `herdr update` outside herdr"), and every terminal in the app is a pane, so the server runs it instead, for the herdr on the PC the app runs on:

- It installs the newest herdr and moves the running panes onto it with a live handoff. Panes and agents keep running, and open terminals reconnect.
- If a newer herdr was already installed from a shell, the running server is still the old one: Settings says so, and the button only moves the panes.
- What herdr printed is shown under the button. A herdr installed with Homebrew, mise or Nix is updated with that tool, and herdr's message names the command.

This is for Linux and macOS. On Windows, and for a remote PC, update herdr on that PC.

## Anonymous usage counts

The app tells its maintainer how many installs there are, which versions they run, which countries the messages come from, which app settings people choose and how often the app's buttons are used. It sends one message when it is first installed and one each time it runs a new version, plus a daily active message and, once that day has ended, a counts message, both described below. The first time you open the app, a line under the header says so. Tapping its text opens **Settings → About → Anonymous usage counts** with its switch, and **Turn off** on the line turns the counts off in one tap. Nothing is sent or kept before that line has been shown, but the random install ID, made on this PC. The first message waits ten minutes after it, so turning the switch off there stops it. An existing choice to turn counts off stays off.

A message holds the event (`install` or `update`), a random ID made on this PC, the app's version and the version an update replaced, the OS and CPU architecture, how the app is started (by herdr, by `bun run start`, or by `bun run server`), the terminal runtime its server serves (`herdr` or `herdr-core`), and an allowlisted `settings` snapshot. The snapshot contains actual choices for appearance, terminal and chat behavior, notifications, language, voice controls, usage-meter display and the file viewer, including defaults. Custom fonts, shortcuts, key-bar layouts, quick replies and the usage meters' account order are represented by customization flags, not their text, key combinations or account names; quick replies and hidden usage accounts also have counts. Account identifiers and the order itself, paths, addresses, credentials, commands, terminal content, conversations and files are not collected.

The daily active message goes out at most once per UTC day on which the app is opened in a browser, dated with that day even when it goes out later, and again the same day only when a new kind of coding agent shows up or, at most once an hour, when the day's usage below changed. It holds the event (`active`), the day, the random ID, the app's version, the OS and CPU architecture, how the app was installed, the terminal runtime, `harnesses`: the kinds of coding agents running in herdr panes, taken from a fixed list (such as `claude` or `codex`), with any other agent counted as `other`, and `usage`:

- the kinds of screen the app was opened on that day (the iOS, Android or Mac app, an installed web app or a browser tab, each on a phone or a computer);
- how those screens reached this PC (from this PC itself, the local network, Tailscale, Funnel, a device paired through the Ovis relay, Portal or another proxy; only those words, never an address, a Portal name or a relay ID);
- three counts: prompt answers sent from the app, pane alerts that reached a device, and pane alerts tapped;
- `agents`: for each kind of agent seen that day, the most of its panes seen at one visit, split into the ones this Ovis server started (`ovis`) and the rest (`other`), and the versions its sessions named, as major.minor only and at most four (only Claude Code, Codex and OpenCode, whose session records say it);
- `answers`: how the day's answers to agents' questions and approvals went, each as a range (1: 1-2 times, 2: 3-9, 3: 10-29, 4: 30 or more): `native` (through the agent's own service, hook or extension, with no keys), `record` (keys for a card read from the agent's session record), `screen` (keys for a card read off the screen), and `terminal` (a wait the agent reported ended with no answer from the app).

A count made on a day the app is not opened is never sent. Pane names, paths, terminal content, which pane or agent an answer or alert was for, and the time of day are never part of the active message, and a remote PC's panes aren't included.

Once a UTC day on which the app was used has ended, a counts message goes out once for that day. It holds the event (`counts`), the day, the random ID, the app's version that day, and how often the app's fixed controls were used that day, in a window at most 640 pixels wide (`narrow`) and in a wider one (`wide`) apart. Each count has a name from a fixed list (`TELEMETRY_COUNTERS` in [`packages/protocol/telemetry.ts`](../packages/protocol/telemetry.ts)): chat messages sent; the composer's Attach, voice, Paste and send, Stop, hold, slash-command, quick-reply and suggestion buttons; switches between chat and terminal, counted once under the kind of agent in the pane (from the same fixed list as `harnesses`, or `shell` for a pane with none) and once under how the switch was asked for (the header's buttons, the pane's own control, the shortcut or the command palette); some actions (new workspace, new tab, split, close pane, files, settings, sidebar) by how they were taken (a button, a menu, the shortcut or the palette); and how a PC was opened: by the account's sign-in key (`open_by_account_key`), by a pairing saved on this device (`open_by_saved_pairing`), by that saved pairing after the PC refused the account key (`open_by_saved_fallback`), or by making a new pairing (`open_by_join`). An action is counted when it is asked for and the app can act on it then. A count is sent only as a range, 1-2, 3-9, 10-29, or 30 or more, and a control not used is left out. With them goes a list of the controls that were shown that day (such as the voice button), so a control nobody saw can be told from one nobody used. Only what is pressed while the switch is on is counted, and an action on a pane only on this PC's own panes: a remote PC's panes, a watching device and a switch the app makes by itself are not. What was typed, which pane, workspace or project, what an agent said, and when in the day something was pressed are never part of it. The exact numbers stay on this PC; the message goes once, after the day has ended. It carries no country, and the receiver keeps none with it; the same day's active message, which does carry one, can be matched to it by the random ID and the day.

The snapshot is the last one a browser reported to this server, not a list of devices or a complete picture of a person. Before a browser reports, `settings` is `null`. The receiver ([`apps/telemetry/`](../apps/telemetry/README.md)) keeps the event fields, the day and the country the message came from (two letters, such as `KR`, worked out by its host from the connection), and never stores your IP address or anything finer than the country. The random install ID and settings can link events from an installation; they do not guarantee anonymity.

**Settings → About → Anonymous usage counts** shows the next message exactly as it would be sent under **What is sent**, with today's counts so far, and its switch turns the counts off for this PC. Turning them off deletes everything not sent yet. Turned on again, nothing captured before is sent. `OVIS_TELEMETRY=0` or `DO_NOT_TRACK=1` in the server's environment turns them off whatever the switch says, and like the switch deletes what was not sent yet, and they are always off in CI. A remote PC's bridge sends nothing.

## Keyboard shortcuts

`Mod` is **⌘** on Apple platforms and **Ctrl** elsewhere. Global app shortcuts add Shift, so the terminal keeps its own Ctrl keys. These are the defaults:

| Shortcut | Action |
| --- | --- |
| `Mod+Shift+K` | Command palette |
| `Mod+Shift+J` | Switch Chat / Terminal |
| `Mod+Shift+E` | Focus the current pane's message box, terminal input line or terminal |
| `Mod+Shift+PageUp` / `PageDown` | Scroll the current pane up / down, retaining one line |
| `Mod+Shift+B` | Toggle sidebar |
| `Mod+Shift+O` | New workspace (`Mod+Shift+N` too, in the installed app: a Chrome tab keeps `Ctrl+Shift+N` for an incognito window) |
| `Mod+Shift+↑` / `↓` | Previous / next pane |
| `Mod+Shift+[` / `]` | Previous / next tab (on a Mac a browser tab keeps `⌘⇧[` / `]` for its own tabs, and the installed app's page gets them) |
| `Mod+Shift+,` | Settings (`⌘,` too, in the Mac and desktop apps: a browser tab keeps `⌘,` for its own settings) |

Selecting a pane or opening chat focuses its message box on desktop, while touch screens keep
focus where it was. **Mod+Shift+E** focuses the selected pane's input in any mode, including the
terminal's input line and direct input; it prefers masked input while a secret prompt is open. The
shortcut can be reassigned or disabled in Settings → Shortcuts.

**New tab**, **Rename tab**, **Split pane right** and **Split pane down** have no default key.
**Settings → Shortcuts** changes each app binding, adds one, or turns it off: press **Record** on a
row, then the new chord (Escape cancels). A Mod+Shift chord is always safe for the terminal. A chord
the browser, the OS or text editing keeps (`Mod+W`/`T`/`N`, `⌘+Q`, `Mod+C`/`V`/`X`/`A`/`Z`) is
refused. A plain Ctrl or Alt chord is a shell's, editor's or agent's key (`Ctrl+R`, `Ctrl+A`/`E`):
the row saves one only after **Save anyway**, and from then on that key no longer reaches the pane.
Bindings are saved in this browser, and **Reset shortcuts** restores the defaults. Other
combinations can still be taken by your browser, OS or extensions.

**Previous agent** and **Next agent** have no default key either. They step through the agents in
the Agents list's order (working and waiting agents, and resting ones when their fold is open)
across workspaces and PCs, and round at the ends; a folded or offline row, or one whose tab is zoomed
onto another pane, is passed over. From a
pane that is no agent (a shell) they go to the first or the last. With no Agents list shown
(**Workspaces** alone, **Agents** list hidden in Settings, or the list folded) they follow pinned
agents first and then herdr's order. While you keep stepping, a finished agent that turns idle
keeps its place in the tour until you pick another row or change the list's sort, grouping or filter.

**Settings → Shortcuts → Use herdr's prefix keys** (off by default) brings herdr's own prefix
keys to the app: it reads `[keys]` in herdr's `config.toml` on the PC serving the page, and after
herdr's prefix (`ctrl+b` unless the config sets another), a key herdr binds to a tab, split, zoom,
workspace, sidebar, settings or picker action runs the same action here. The Settings row lists
what it read; every other binding stays herdr's, and a key with no action behind it goes to the pane
as typed, so the prefix pressed twice sends it.

On a phone, use the header, the tab's ⋯ and the More menu for app actions; the command palette
needs a wider screen or an external keyboard. The terminal key bar is configured under
**Settings → Terminal**. Plain PageUp/PageDown scroll the chat transcript, even while its message
box is focused; in the terminal they belong to the running program. For an iPad keyboard without
PageUp/PageDown, assign letters to **Scroll pane up** and **Scroll pane down**.

On a desktop, Enter sends and Shift+Enter adds a line. On a touch screen, Return adds a line and the Send button sends the message, unless you turn off Settings → Chat → Composer → Return inserts a new line, which makes Return send. While the agent works, Ctrl+Enter sends the message now, as the queued row's ↑ Send now would, the same key Claude Code uses for this in its own input. On a desktop, turning off Enter sends switches sending to Mod+Enter. On a touch screen with a hardware keyboard, Mod+Enter sends while Return inserts a new line is on. This choice is saved per device.

## How it works

```mermaid
flowchart LR
  subgraph devices [Your devices]
    B[Browser / phone app]
  end
  subgraph pc [This PC]
    S[Ovis<br/>Bun server]
    H[(herdr server)]
    A[Agents in herdr panes<br/>Claude Code, Codex, …]
    T[(Agent session files)]
  end
  subgraph remote [Other PCs]
    R[Private bridge + herdr]
  end
  B <-- HTTP / WebSocket --> S
  S <-- socket API and terminal attach --> H
  H --- A
  A -. writes .-> T
  S -. reads .-> T
  S <-- SSH forward --> R
```

A React client talks to a Bun HTTP/WebSocket server.

- **Status:** the server reads workspaces and agent status from herdr's Unix socket.
- **Terminal:** it streams the real `herdr terminal attach` output through the Rust PTY host (`crates/pty-sidecar`) on Linux and macOS; where it cannot run, panes are mirrored. Browsers watching one pane share one attach, with a bounded replay and backpressure ([terminal flow control](terminal-flow-control.md)).
- **Chat:** it reads the agents' own session files, and sending types into the same live pane.
- **Relay (optional):** while it's on, the server also keeps a WebSocket open to the [Ovis relay](relay.md), and a paired phone's requests come in through it, end-to-end encrypted, to the same handlers as a browser's.

herdr owns the processes and the scrollback.

With `OVIS_RUNTIME=herdr-core`, the server answers herdr's socket API itself from herdr-core
(`apps/host/herdr-core/` uses the socket transport in `packages/hc/`), through one `hc connect`, and streams the live terminals over that same
connection.

## FAQ

<details>
<summary><b>Does it replace herdr's own TUI?</b></summary>

No. Both attach to the same terminals at the same time. Use the TUI at your desk and the web app anywhere else. Nothing needs to be stopped or handed over. herdr-core has no screen of its own: there, `ovis tui` is the one, with herdr's keys ([Terminal screen](tui.md)).
</details>

<details>
<summary><b>Do I need Tailscale?</b></summary>

No, but a phone needs two things Tailscale gives at once: a way to reach the PC from outside your network, and HTTPS, which installing the app and push alerts both require. Without it:

- **The Ovis relay**, built in and off by default: turn it on under **Settings → PCs & devices** and scan its QR code, signing in on the PC and the phone first where it asks for that. The phone needs nothing else, and what passes through the relay is end-to-end encrypted ([Through the Ovis relay](#through-the-ovis-relay)).
- **An SSH tunnel from the phone** (Termux, Blink): `ssh -L 7317:127.0.0.1:7317 <pc>`, then open `http://localhost:7317` on the phone. Browsers treat localhost as secure, so installing and alerts should work while the tunnel is up. The phone still has to reach the PC over SSH.
- **A VPN into your home** (WireGuard, ZeroTier, a router VPN): the LAN address works in the browser, but a plain `http://` address can neither install the app nor receive alerts.
- **A reverse proxy with a real certificate** on a domain you own, with a token set and the proxy sending `X-Forwarded-For`: [Behind a reverse proxy](#behind-a-reverse-proxy) has Caddy, nginx and Cloudflare Tunnel examples to copy. This exposes the server to the internet, so read [Access and safety](#access-and-safety) first.
- **A public address with Portal**, a tunnel with no account and no domain of your own, with a long random token set: [Behind a reverse proxy](#behind-a-reverse-proxy) has the command, and **Settings → PCs & devices → Add a connection → SSH → Portal** runs it for you. This exposes the server to the internet too.
</details>

<details>
<summary><b>Does my code or conversation leave my machine?</b></summary>

Session files stay on the PC running each agent, and their contents are sent to browsers connected to the app. Signing in to the account service is optional (see [Through an account](#through-an-account)), and the relay is off unless you turn it on. The agents' own connections to model providers depend on their configuration.

Optional features can send data off the PC:
- [Voice input](#voice-input) sends recordings to the configured transcription provider; polishing also sends the transcribed text. Without a configured API key, browser speech recognition may use the browser vendor's service.
- [Subscription usage](#subscription-usage), when enabled, sends each provider's credentials to that provider's usage endpoint.
- Updates and remote-PC setup fetch releases or configured runtime bundles over the network; remote panes are reached over SSH.
- Enabled push alerts go through the browser vendor's push service as encrypted notifications.
- A destination under **Settings → Alerts → Also send to** gets each alert it chose in plain text: the PC's and the pane's names (a pane's is its terminal title, which an agent may take from your task, and its tab's name when the tab has one), what happened and a link to the pane.
- [Portal](#behind-a-reverse-proxy), while it runs, carries every connection to the app through the relay you chose: the relay sees connection addresses, timing and volume, and holds the certificate for the address.
- The [Ovis relay](#through-the-ovis-relay), while it's on, carries everything between a paired phone and this PC through `relay.ovis.sh`, end-to-end encrypted: the relay sees connection addresses, timing and sizes, down to the timing of keystrokes, but none of the content. The app on the phone comes from `app.ovis.sh`, which itself sees only requests for the app's files, whose path names the PC. You have to trust whoever serves that app, since it's the code that holds the phone's key and shows you the PC ([trust model](relay.md#trust-model)).

See [Access and safety](#access-and-safety) for who can connect to the app.
</details>

<details>
<summary><b>An agent is missing from the chat, or shows only terminal text.</b></summary>

Full chat history needs the agent's own session file. Check that the agent runs in a herdr pane on this PC (or on an added PC) and has already written its first message. Agents without a native reader always get the terminal-text view, and the Terminal view always works.

You can switch to **Chat** without setting up a Codex status line or entering a session ID.
If Ovis cannot identify the saved conversation, Chat shows the questions and replies it can recognize in the pane's recent terminal output.
This view can miss older messages, formatting, and tool output. Choose **Open Terminal** to check the active conversation before sending.
Chat switches back to the saved conversation automatically when Ovis can identify it.

Codex chooses its own background server by default. Several panes can share it. **Earlier sessions** keeps the original `codex resume` command.

On Linux and macOS, Chat can preview a reply from the local Codex server while you watch a conversation.
Ovis checks that the thread is already loaded and active. It leaves approvals and remote control with Codex.
If the server can't supply a complete preview, Chat can show the visible reply above the terminal's input box.
The preview can lose formatting or stop growing at 16 KiB. The saved answer replaces it in Chat.
If the selected thread becomes unclear, Ovis stops the server preview.

On Linux and macOS, Ovis adds `thread-id` to the built-in status line the first time you launch or resume local Codex through Ovis. This helps Chat find the full history when two conversations look the same or the identifying text has scrolled away. Anyone who can see the terminal can see the ID, including in Codex sessions outside Ovis.

You can remove the ID in `/statusline`. Ovis respects that choice. It also leaves a disabled status line or a custom provider alone. For a shorter marker, you can [choose the Ovis Chat status line](sdk-sessions.md#identify-a-local-codex-conversation).

On Windows, Ovis finds the conversation by the file the pane's own Codex holds open. When panes share Codex's app-server daemon, that one process holds every file, so two panes of one folder need `thread-id` in `/statusline`.

To read a specific conversation without switching the terminal, run `/status` in Codex and copy the ID on the **Session** tab. In Chat, choose **View Codex history by ID** in the fallback message or **Find in chat**. Paste the ID and choose **View messages**. The conversation must still be loaded in the local Codex store that pane uses. The viewer is read-only, supports earlier messages and refreshes on request. It is unavailable on watching devices or with a remote Codex app server.

On local herdr-core, you can [enable a private Codex app server](#configuration) for new launches. Restart the Ovis host after changing the setting. Existing panes keep their original backend. A private server gives Chat direct access to turns and approvals but disables Codex's own `/rc` in that pane.
</details>

<details>
<summary><b>The colors look too dark, or the light theme looks dark, in Samsung Internet.</b></summary>

Samsung Internet has a forced dark mode that repaints every page, including one that brings its own light and dark themes, as this app does. A light theme comes out dark, and a dark one is darkened a second time: similar shades run together, and the bars of the plan meters can look empty. Turn off **Force dark mode for web content** in Samsung Internet's settings, or open the app in Chrome.
</details>
