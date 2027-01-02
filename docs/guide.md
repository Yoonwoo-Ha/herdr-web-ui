# User guide

[← README](../README.md) · [Quick start](#quick-start) · [Ovis and herdr](#how-ovis-fits-with-herdr) · [Supported agents](#supported-agents) · [Features](#features) · [Phone](#on-your-phone) · [Remote PCs](#remote-pcs) · [Access and safety](#access-and-safety) · [Configuration](#configuration) · [Updates](#updates) · [Keyboard shortcuts](#keyboard-shortcuts) · [How it works](#how-it-works) · [FAQ](#faq)

Install, connect and use Ovis on your desktop and phone.

## The new screens in 0.6

Open the same PC address, bookmark or home screen icon as before. Where nothing is open the
place beside the list is empty: **+** over the list opens a terminal. Agents are installed in
**Settings → Agents**. On a PC, **Connect** in **Settings → PCs & devices** leads a phone here:
it shows a QR code where this PC has an address that a phone can open or its relay is on (in a
browser on another device that is not paired yet, press **Show QR** first). Where it has
neither, it offers to [turn on the Ovis relay](#through-the-ovis-relay), and **Tailscale**
beside **Route** leads through the steps for that.
If you updated from 0.5.19 in an open tab, finish typing and choose **Reload app** when the update
is ready. Other tabs keep their current page until you reload them.

Bookmarks, alerts and addresses that begin with `/next` lead to the same place as before. Message
drafts, terminal input lines, settings and the alert subscription carry over at the same address. A
message that was still queued in 0.5.19 stays there so it cannot be sent twice. The new screens
recognize all 21 built-in themes from 0.5.19 and the saved Chat Markdown style.

The screens of 0.5.19 are no longer part of Ovis. A saved link to one of them opens the same thing in the new
screens: a pane, a file, a form for new work or a settings page. Another PC in your list that still runs 0.5.19
has **Update Ovis**, and a way to its own page. At [app.ovis.sh](https://app.ovis.sh) and in the phone apps such
a PC opens in the screens of 0.5.19 until you update it.

Such a PC [updates by itself](#a-pc-that-is-too-old-to-open) when you open the list, as soon as a release with
the new screens is out for it.

The screenshots below show the screens of 0.5.19.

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
  <img src="screenshots/mobile-sessions.png" width="200" alt="Phone session list with Claude Code, Codex, omo and shell panes and their live status.">
</p>

<details>
<summary><b>▶ Watch the demos in HD</b> (desktop 1920×1200, phone 1080×1920)</summary>

https://github.com/user-attachments/assets/4ca73671-ebfc-4c18-b8f2-99331abf9fa7

https://github.com/user-attachments/assets/2f030569-1004-425e-835d-9e775ec6e4c8

</details>

## Quick start

> **Want a look first?** [Try it in your browser](https://ovis.sh/demo/): the app on a fictional session, nothing to install. Nothing in it is live.

> **Setting it up with a coding agent?** Point it at [INSTALL.md](../INSTALL.md), a step-by-step guide written for agents.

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

**2. Open it** at **http://127.0.0.1:7317**. The installed app belongs to that exact address: `localhost:7317` is another address to the browser. Every workspace of your herdr session is a row in the sidebar, as in herdr's own; its tabs are a strip over the pane area, and the active tab shows all its split panes together. Start an agent with **New workspace**, or add a tab with **New tab** (the strip's `+` or a tab's right-click menu). Right-click a tab, a pane or an agent's row for its actions (rename, move, split, zoom, swap, **Bring pane here…**, close); on a phone, the selected tab's **⋯** has them. Drag a tab to reorder it, and drag the line between two panes to resize them. A tab's menu also has **Pin tab**, which keeps the tab first in the strip as its icon and status alone on every device of this server, and **Close other tabs** and **Close tabs to the right**, which ask first, close only the tabs that were there when the menu opened, and leave pinned tabs and tabs holding a locked agent open. Closing a pinned tab asks first too. Each pane keeps its own Chat/Terminal view and unsent draft.

To see something beside the open tab, drag its name onto the pane area: an **Agents** row, a worktree, a workspace or a tab, also of another PC. A light shows the side it goes to: left, right, above or below. In the middle of one that is shown already it takes that one's place, and the arrow in its title leads back. Up to three are shown around a tab. They stay there whichever tab you open, until you choose **Take away**, which ends nothing. Each stays where it is in herdr, and only this browser window shows it there: drag its title to another side, and drag the lines between them to resize them. Press in one, or click its title, to work in it: its title is lit then, **Chat** and **Terminal** at the top turn that one, and the next name you press in the list, or the key for the next agent, comes to its place instead of opening its own tab. On a tablet, rest a finger on a name in the list first to drag it. An agent's menu has **Open beside** for the same.

To close several agents at once, Cmd-click (Ctrl-click off a Mac) or Shift-click their rows in the
**Agents** list, then right-click one of them and choose **Close N agents**: it asks once, saying
how many are still working or waiting for you.

**3. Take it with you.** Scan the installer's QR code with a phone signed in to the same Tailscale account, then install the app from the browser. No Tailscale? Turn on the [Ovis relay](#through-the-ovis-relay) and scan its QR code instead. See [On your phone](#on-your-phone).

### In a terminal

**The phone address, again:** run the one-line installer again. On a PC where the app is installed it installs nothing and prints the address and its QR code, serving the app to your tailnet first if nothing does yet. From a checkout, `bun apps/cli/plugin.ts phone` does the same.

**The `ovis` command:** the installer puts it in `~/.local/bin` (on Windows, `install.ps1` puts `ovis.cmd` on your PATH). Where herdr installed Ovis as its plugin, **Settings → Runtime** puts it there as it moves or switches the PC to herdr-core; where it cannot, or cannot read the PATH of your login and interactive shells to look for an `ovis` of your own, the move goes on without it and the server's log says why. It runs the installed Ovis's own command line, so it keeps working after an update or a reinstall. An `ovis` of your own already on your PATH is left as it is, and the installer (or, for a move, the server's log) says so. From a checkout, run `bun apps/cli/plugin.ts <command>` instead.

```bash
ovis           # the same as ovis status
ovis login     # add this PC to your Ovis account (also: ovis add): sign in, type yes, then press Add on your phone
ovis logout    # take this PC out of its account: Revoke all (code-paired devices too), after a typed yes
ovis pair      # a pairing code (--relay: the relay QR code and pairing link, renewed until Ctrl+C)
ovis status    # whether the app runs, where, its account and its version (--json: one object for a script or an agent)
ovis audit     # the remote action log: where it is, its size, its last write error (--tail <n>: its last lines)
ovis --help    # every command; ovis <command> --help for one
```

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

This takes off an install on herdr. For one on herdr-core, with no herdr, follow [INSTALL.md](../INSTALL.md#uninstall).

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

The compiled server stays in `~/.local/share/ovis` (`bin`, `releases` and `plugin`; remove them to free the space). The installer's herdr stays too (`~/.local/bin/herdr`), and so does Bun (`~/.bun`) where a source install put it, since other tools may use them. Push keys and paired devices are in `~/.config/ovis`.

## The desktop app

For Mac, Windows (x64) and Linux (`.deb` or AppImage, x64 and arm64), from [ovis.sh](https://ovis.sh). It is a window for the one Ovis of your computer, which runs beside it: agents, terminals and your phone go on when you close or quit the app.

- **On a computer without Ovis** it asks where you want to work. **This computer** sets Ovis up on herdr-core at the same places as the command above, with no terminal and no administrator, and starts it again when you sign in. **Connect to another PC** opens [app.ovis.sh](https://app.ovis.sh), where you sign in to reach the PCs of your account.
- **On a computer that has Ovis,** however it was installed, the app opens that one and changes nothing of it. The browser, the app and your phone show the same Ovis.
- **The sheep in the tray** (the menu bar on a Mac) shows that agents wait for you, with their number beside it on a Mac. Click it to read the whole question and answer it there, without the window. On Linux, choose **Answer…** in its menu.
- **Alerts** come from the app itself, with no push service, also while its window is closed. They follow [the same settings](#using-the-app) as in a browser.
- **Closing the window** leaves the app in the tray. Where a Linux desktop has none, the app ends with its window; Ovis goes on either way.
- **Links** such as `ovis://open?pane=t3&view=terminal` show a pane in the app. `ws` names its workspace and `machine` another PC.

**Updates.** The app fetches a new version in the background and installs it when you quit, or at once with **Restart to Update** in the tray; a `.deb` asks for your password, so only when you choose it. It then brings the Ovis that it set up to the same version. One that you installed yourself keeps [its own updates](#updates).

**From the app of 0.5.** That one ran an Ovis of its own. The new one goes on with it where it stands: sign-in, paired phones, settings and open terminals stay, at the same address. If you had installed another Ovis beside it, the app asks once which of the two to keep, and deletes neither.

**Removing it.** On Windows (**Settings > Apps**) and with `sudo apt remove ovis-desktop` the Ovis that the app set up goes with it. On a Mac, or with an AppImage, first choose **Remove Ovis…** in the menu of the app or of its sign in the tray, then delete the app. Your settings, your account and herdr-core with its terminals stay. An Ovis that you installed yourself is not touched.

## How Ovis fits with herdr

- **[herdr](https://github.com/herdrdev/herdr)** is a terminal multiplexer for coding agents. It keeps their terminals running and knows which agent is working, blocked or idle.
- **The [Herdr app](https://herdr.dev/download/)** is herdr's own desktop app. Its terminals run on **[herdr-core](https://herdr.dev/core)** (`hc`).
- **Ovis** is an independent project on top of them: a chat, a phone app and a browser client for the same terminals.

Ovis replaces none of them. The terminals it shows from herdr or the Herdr app are the same live ones, so you use both at once, with nothing to move over. The one-line install shows your herdr sessions (herdr 0.9.3 or newer). On Linux or macOS with no herdr and no earlier Ovis plugin, it shows herdr-core's terminals instead, the Herdr app's where it is there and its herdr-core answers (with none answering, herdr's, and nothing is downloaded for the app) ([Herdr app terminals](#herdr-app-terminals)). On Windows the installer starts on herdr unless herdr-core is installed and herdr is not.

## Supported agents

Every agent herdr runs shows up with its live status, terminal and alerts. How much of the chat works depends on the agent: all of it for Claude Code; most of it for Codex, omp and omo; part of it for pi, OpenCode, Hermes, Antigravity, Grok, Devin CLI, Gajae Code, Kimi Code, Muse Code, Gemini CLI and the rest of the table, with fewer prompt cards and extras. Any other agent shows the terminal's text where the chat would be, and the real terminal always works.

The chat view reads the agent's own session files wherever it knows where they are:

| Agent | Chat | Answer prompts from chat |
| --- | --- | --- |
| **Claude Code** | Native transcript with a live preview of replies | ✓ approvals, questions, plan and menu picks, the `/model` list, and the `/effort` levels with Ultracode's switch |
| **Codex** | Native rollout, with live reply previews, tool results and commentary | ✓ approvals and questions, including queued ones, and the `/model` lists |
| **omp** | Native session file, in the store the pane's omp writes to (`~/.omp/agent`, a profile's, or its `--session-dir`; on Windows only `~/.omp` and its profiles) | ✓ approvals, questions, and the model picker of `/model` and `/switch`; an approval in a pane too narrow for the keys that approve (43 columns, or 55 where omp writes them as words) — use Terminal |
| **omo** | Native session file | ✓ questions, its permission requests and `/thinking`; other menus, such as `/model` — use Terminal |
| **pi** | Native session file; after `/tree`, the branch in play | ✓ its dialogs: a question, a confirmation, an answer typed in; the questions of the extensions rpiv-ask-user-question and pi-ask (for this one, see below) |
| **OpenCode** | Native session in OpenCode 2's database: `~/.local/share/opencode/opencode.db` (`%USERPROFILE%\.local\share\opencode\opencode.db` on Windows), or where `XDG_DATA_HOME` or `OPENCODE_DB` puts it. OpenCode 2 takes a skill from its own `@` list: Chat offers them behind `@`, before the files, and picks each one there as it sends the message. It offers those in its folders and settings, not those of a plugin, an MCP server or a web address. A skill that this list does not have goes along as plain words, and so does an `@name` in code. In a short message OpenCode 2.7.0 and later attach one that stands between backticks themselves | ✓ on OpenCode 2, its questions and its permission requests (Allow once, Always allow or Deny; where OpenCode has no room for all that Always allow stands for, give that answer in Terminal); other prompts, and OpenCode 1 — use Terminal |
| **Grok** | Native update log on Linux and macOS. Grok Build 2.0 keeps a database instead, which is read on Linux; of its tools Chat names only the reading of a file. Everything else uses Terminal | ✓ approvals and questions |
| **Hermes** | Native SQLite session store | ✓ approvals and questions |
| **Antigravity (agy)** | **Experimental; macOS untested.** Native ledger. On Windows, Chat only reads it, while the runtime or `agy --conversation <id>` names the conversation; send from Terminal | ✓ approvals, questions and folder trust |
| **Devin CLI** | Native session in its own database, found by the lock its process holds | ✓ folder trust, approvals, questions and plans |
| **Gajae Code** (`gjc`) | Native session file. It needs no extension of Ovis | ✓ questions and hook approvals; a plan in a pane narrower than about 97 columns — use Terminal |
| **Kimi Code** | Native wire log of the pane's own Kimi. On herdr, install its integration (`herdr integration install kimi`): without it a Kimi at work looks idle. On macOS a `KIMI_CODE_HOME` is found only beside `~/.kimi-code`, under a name that begins so (`~/.kimi-code-work`); elsewhere the terminal's text stands in for the chat | ✓ folder trust, approvals, questions and plans |
| **Muse Code** | Native session log on Linux and macOS | ✓ folder trust, approvals and questions; one that has no room in a low pane — use Terminal |
| **Gemini CLI** | Native session file. Its status comes from the title of its terminal: leave **Dynamic Window Title** on in its `/settings` | ✓ folder trust, approvals, plans, and questions with up to three answers in sight; longer lists — use Terminal |
| **DeepSeek Harness** (`dsh-tui`) | **Linux.** Native session log. Install it from **Settings → Agents** (`npm install -g @deepseek-ai/dsh @deepseek-harness-tui/dsh-tui`; its first start needs pnpm), and start it from **New workspace**, **New tab with agent…** or **New worktree**. macOS uses Terminal; Windows is not offered | ✓ its questions, with the answers they offer; an answer in your own words, a question too long for its screen, and other prompts — use Terminal |
| **Anything else**, Letta Code and Prime Agent included | The terminal's text | — use Terminal |

Devin CLI, Gajae Code, Kimi Code, Muse Code and Gemini CLI were not tried on Windows: there Chat knows a conversation
only by the words on the screen, and shows the terminal's text where those fit more than one.

While Claude Code writes a reply, Chat can preview the lines visible in its terminal.
Line breaks and formatting may change when Claude saves the original Markdown.
For replies longer than 16 KiB, the preview stops growing until the full text is saved.
If Ovis can't confirm the active session or identify the reply on screen, Chat waits for the saved text.

pi needs the web UI's pi extension to answer the `ask_user` form of [`@eko24ive/pi-ask`](https://www.npmjs.com/package/@eko24ive/pi-ask)
from the chat, to suggest the slash commands pi's extensions register, to switch pi's model and
thinking level from the composer's model pill, to open pi's native Chat view on `herdr-core`
(including Windows), and to send messages from Chat. Nothing installs it for you: on each PC that runs
pi, from a checkout, run

```sh
bun scripts/install-pi-integration.ts
```

then restart pi's running sessions. Run it again after an update, and with `--remove` to
take the extension out. It writes only its own file (`~/.pi/agent/extensions/herdr-web-ui.js`, or under
`PI_CODING_AGENT_DIR`). Without the extension you answer a pi-ask form key by key, as its terminal
shows it, and a pi pane on `herdr-core` stays in Terminal. With it, your answers to a form go in together
once its last question is answered: until then the terminal does not have them. [gentle-shell](https://github.com/Gentleman-Programming/gentle-shell)
runs pi under a home of its own: on Linux, install the pi extension there with
`PI_CODING_AGENT_DIR=~/.gentle-shell/agent bun scripts/install-pi-integration.ts`.

While an agent works, Chat shows what it says and what it runs in turn. Once it is done, all of that but its
last words folds into one row, **Worked** with the time it took. If you are reading further up as it ends, or have
marked text there, the turn stays open until your next message. So does a turn that you stop. One in which you
opened a step stays open after that too. A long answer that only one more step and a few closing words follow stays
in sight beside those.
Expand the row to read them in order. **Settings → Appearance → Show thinking** sets whether the agent's
reasoning is hidden, folded or expanded.

**Settings → Appearance → More settings → Chat → Show delegated tasks** lists the tasks an agent hands to other panes, and
those it gets from them, in the list at the message box on this device. It is off until you turn it on.
The list opens the other pane and cancels a task. The tasks run the same
either way, and a pane that waits for you still alerts you.

Choose a model and reasoning level for each agent in **Settings → Agents**. You can override
them when creating a workspace, tab or worktree. Pick a model to see its available reasoning
levels. If the agent has no list, type a model ID there. **Default** leaves the choice to the agent.

To change a running session, open the model beside the message box when available. A check
marks the current choice. Search by name, provider or ID across the agent's list. Use the icons
on the left to see one provider or your favorites. Star a model to save it in this browser for
that PC and agent. The star has no effect on what the agent runs.

A ring by the message box shows how much of the model's context the last request filled, with its
token counts on a tap. Claude Code tells the size of its context only to a status line: on Linux and
macOS the ring shows for a Claude that Ovis started while Claude Code has a status line of yours, or
for any with **Read Claude's limits from its status line** on. A todo list the agent recorded folds
into the turn's **Worked** row. The button by the message box lists background tasks (subagents,
background commands, monitors and timers), with a count while some run, led by the pane's plan
(Claude Code's `TaskCreate` / `TaskUpdate`, or Codex's `update_plan`) and its done count (`2/5`). A
turn that ends while such work still runs reads **Background**, not Done, and the finish is alerted
once, when that work's turn ends.

## Features

| | |
| --- | --- |
| **Read the conversation** | Prompts and Markdown answers (links, code blocks, tables). Each turn's commands, edits and progress are folded into one **Worked** row. Copy an answer as Markdown or plain text. In a wide window a line beside the chat for each of your messages shows where you are and leads there. A picture opens in a full-screen viewer to zoom, pan, copy or download. |
| **Follow the plan** | A supported todo-tool call folds into the turn's **Worked** row like any tool. While the agent works, **Plan** at the message box says how many steps are done, and opened, lists them all. |
| **Drop into the real terminal** | libghostty on the live pane: full-screen TUIs, raw keys and herdr's scrollback, shared with your own herdr TUI. Drag to select and it is copied on release, unless herdr's `[ui] copy_on_select` is off; Ctrl+C copies a selection instead of interrupting. In an OpenCode pane hold Shift (Option on a Mac) to select in Ovis rather than in OpenCode. **Quote in message**, shown while text is selected, adds the selection to that pane's chat draft. |
| **Type a password** | When the last visible line is a familiar password, SSH passphrase or PIN request, both views show a **Password or PIN** field. It hides what you type, sends it straight to the terminal with Enter, and never keeps it in the message queue, drafts or chat history. **Cancel** sends Ctrl+C. It knows a narrow list of English prompts. |
| **Search** | **Search conversation**, from the pane's menu, finds a word in what you wrote and in the agent's answers. **More → Find in terminal** or Mod+Shift+F searches the terminal. On herdr-core it searches the output loaded on your device and moves only your view. On herdr TUI it moves the shared viewport. |
| **Find a pane on any PC** | **Search Ovis**, atop the sidebar (Mod+Shift+K), narrows the list on all connected PCs at once by PC, workspace, branch, pull request, tab, folder, pane title or agent. **Settings** has a search of its own. |
| **See each PC's load** | The status bar shows the selected PC's CPU, memory and fullest disk; click it for details. Turn it off in **Settings → PCs & devices → More → PC load in the status bar**. |
| **Keep the PC awake** | While an agent works, or somebody uses Ovis on a device, the PC does not fall asleep by itself, and for a minute after. Its screen still turns off; closing the lid, or sending it to sleep yourself, still does that. On battery it sleeps as usual unless you turn on **Also on battery**, which holds down to 20%. Turn it off in **Settings → PCs & devices → More → Keep this PC awake while agents work**, which also says how it stands now. Linux needs `systemd-inhibit`, or GNOME's or KDE's own helper; a server that nobody is logged in to may not be allowed it. In WSL it is not offered, as Windows puts the PC to sleep there. |
| **Answer prompts** | Approval, question and plan menus become cards. Tap an option; for a question you can also type its name or its number in the composer. The server checks that the menu is still current before answering. |
| **Compose** | `/` commands and `@` file mentions (in OpenCode 2 also `@` skills), any file or image up to 32 MB attached by path, and a draft per pane. [Send a follow-up](#send-a-follow-up) while the agent works. `/resume` opens **Earlier sessions…**. |
| **Follow every agent** | Live Working / Needs you / Done / Ready / Background status for all panes, and alerts when an agent needs input, finishes, stops on an error or its terminal ends. A plain shell that ends alerts nobody. |
| **Open what agents make** | A file path in an answer opens in a viewer (images, video, audio, PDF, text), or find it under **Files**, which the pane's folder button opens, and download it to your phone. A link with `:line` or `#L12` opens at that line. |
| **Edit a text file** | A UTF-8 text file below the pane's folder, up to 1 MB, has a pencil, **Edit**, in its header. **Save** writes nothing over a file that changed on the PC since you opened it: it asks which one shall stay. Only a device that drives the PC can edit, never a file outside the pane's folder or in `.git`. |
| **Keep files open** | The files you open stand beside the pane as tabs, up to eight, in one row with their tools. **Show on its own below**, in the **More** menu, takes one out of the tabs to see two at once, and **Close all** is there too. Drag the line between two things that stand one under the other there, such as a file and a web page, to make one of them higher; a double click makes them even. Two fingers to the side on a trackpad lead to the next tab, unless what lies under them scrolls that way itself. **Reopen what was closed last** brings one back. A page there that takes the keyboard while you type gives it back at once; only while your mouse rests over a site you work on, and you have pressed no key for a moment, does it keep it, as if you had clicked in it. |
| **Keep web pages open** | **Web page** in the **More** menu of a pane, or a link to a page that the PC serves, opens it beside that pane, and it stays there: each tab shows its own, split panes show theirs together, and a page is as you left it once you come back to its tab. One that an agent begins to use in another tab waits there for you. |
| **See what changed** | **Files → Changes** lists what changed in the pane's git repository (the **Working tree**, what is **Staged**, two **Commits**, or the **Branch** against another one) with each file's diff, **One below the other** or **Side by side**. |
| **Manage sessions** | Start an agent in a folder you type or pick with **Browse**, add a tab (as herdr's prefix+c), rename and reorder workspaces (drag a row; Alt+Up/Down on a focused one). |
| **Start agents again after a restart** | A restart of the PC, herdr or herdr-core ends every agent. Ovis then says how many it stopped, with **Restore all**, **Choose…** and **Not now**. A restore starts the same agent new in its own pane and folder. It never reopens a conversation by itself: pick one with **Earlier sessions…**. |
| **Work in a worktree** | A workspace row's **⋯** menu offers **New worktree**, which checks a branch out as a git worktree and opens it as a workspace, named after its first message until you change the name (one made without a message takes the name of its first agent's conversation, unless you turn off **Settings → Appearance → More settings → Sidebar → Name worktrees after their conversation**), and **Open worktree…**. Where the workspace's folder is in no git repository, both offer the repositories up to two folders below it. **Delete worktree checkout…** deletes the folder but keeps the branch; a checkout with unsaved changes asks a second time. |
| **Go on after a usage limit** | Where a chat ends with a usage limit whose time is known, **Go on when it resets** has the agent told to continue two minutes after that, once. **Settings → Agents → More settings → Usage → Go on after a usage limit** does so at every limit that lasts up to a day, with no page open and nothing to press; it is off until you turn it on. The chat says when, with **Cancel**. Nothing is said where somebody has written since, the agent asks something, or words stand in its line. Known for Claude Code signed in with a plan, Codex, and Pi with a ChatGPT account. |
| **Watch your plan limits** | Beside the Settings gear, how much of each AI subscription signed in on your connected PCs is left, or used. See [Subscription usage](#subscription-usage). |
| **Make it yours** | English, Korean, Japanese or Simplified Chinese. Dark, light or system mode, with separate dark and light themes. Choose a built-in theme or import a [theme file](themes.md). You can also set the density, fonts, sizes, Enter behavior and thinking visibility. |

### Customize the sidebar and chat

- **Settings → Appearance** shows five themes for day, night or the device's own mode. With the
  device's own, one press sets a theme for both. Choose day or night first to set one alone.
  A theme you chose before stays, with a card of its own while you use it.
- What few people change is under **More settings**, in groups. **Chat → Chat Markdown** previews the
  colors used for headings, emphasis, lists and inline code in agent replies. Files, code blocks
  and your messages keep their own styles.
- In browsers that offer local fonts, choose **Browse** beside a font field and allow access to
  search this device's fonts. For the interface, select **Custom** first. Terminal fonts must be monospaced.
- Choose **Sidebar rows → Two lines** to see what each workspace is doing and which workspace an
  agent belongs to. Under **More settings → Sidebar**, turn off **Name tabs from the first message**
  for numbered tabs. Tabs you named yourself keep their names.
- **More settings** also has agent logo colors, the working indicator, folding helpers under their
  agents and grouping workspaces marked `role=background`. The selected workspace and workspaces
  waiting for your response stay in the main list.
- Under **More settings**, **Chat → Collapse work** can leave steps visible, group commands or include
  progress messages after a turn ends. **Files → Web links** chooses where local web pages open.

### Send a follow-up

While an agent works, type a message and press **Send**. By default, Ovis sends ordinary
follow-ups to the agent's own queue when it can verify the target and the input box.
The agent decides when to read them. Claude Code can read a follow-up between tool calls
in the same turn. Once the agent takes a message, manage it in **Terminal**.

Turn off **Settings → Appearance → More settings → Composer → Send queued messages automatically** to hold new follow-ups
in chat until you press **Send** on each one. This choice applies to all devices on this PC.
Answers to questions still go straight to the agent.

Ovis uses the following default terminal shortcuts. For Pi and OmO on a PC that runs Ovis it uses the one
you have set there. If you changed a shortcut in another agent, or in Pi or OmO on a machine that only
herdr-core reaches, check its queue in **Terminal** before you send the same message again.

| Agent | Queue shortcut |
| --- | --- |
| Claude Code, Grok, Antigravity, Gemini CLI | Enter |
| Codex | Tab |
| Devin CLI | Ctrl+Enter |
| Kimi Code | Ctrl+Q |
| Pi, OmO | Alt+Enter, on Windows and in WSL Ctrl+Q, or `app.message.followUp` in its `keybindings.json` |
| Gajae Code | Alt+Enter, on macOS and Windows Alt+Q (Option+Q) |
| Oh My Pi | Ctrl+Q |
| OpenCode 2 with a known session | Ctrl+X then Enter |
| Hermes CLI | Tab or Enter, as indicated by the active prompt |

Muse Code has no queue for later: Enter gives a message to the turn that runs, at its next step.

Ovis keeps commands and other messages that need to wait above the input box.
For example, a new message waits behind an earlier queued request on the same pane.
Codex sessions that report a turn directly to Ovis can also wait for that turn to finish.
Use **Cancel** to take a waiting message back into the input box.
If the terminal asks a question or holds a draft, check it before sending again.

Press **Alt+Enter** to hold one message in Ovis until you press **Send** on it, or **Discard**.
Where Claude Code has not read a follow-up yet, **Read now** under it has the agent read it at once.
With an empty input box, press **Stop** to stop the agent. With a draft, press **Escape**.

See [Control an agent in an Ovis pane](sdk-sessions.md) for the SDK, CLI and MCP commands.

### A web page that you and an agent use

A page that an agent opens stands beside its chat, and you see what it does there. Use the page whenever you like, as in any
browser: press, type, scroll, or write another address. There is nothing to take over first and nothing to give back.

- **You come first.** With your press the page is yours, and the agent stops there. It sees nothing of the page while you use it.
- **The agent goes on by itself** once you leave the page alone: about 10 seconds after your last press, 20 after
  the last letter you typed, and 3 after a scroll. It looks at what you have done before it does anything. A question
  that the page asks you, such as "Delete it?", is yours to answer first.
- **Or say so in the chat.** Send the agent a message, or press Enter in its terminal, and it may go on at once. If a
  page that you opened yourself stands in front, it can see that too from then on. Before that no agent knows of your
  page. To let the agent run something, or to stop it, shows it nothing.
- **Where the agent asks you for something,** as for a sign-in, the page waits for you, however long that takes. Once
  you are signed in, it goes on by itself. For anything else, such as an order to look at, tell it in the chat that
  you are done, or press **Hand it to** with its name.

With a PC that runs an older Ovis, a press still takes the page over, and **Give back** hands it to the agent.

### An agent in your own Chrome or Aside

In the new screens an agent can work in your own Chrome, or on a Mac in [Aside](https://aside.com), with the sites
you are signed in to. What is said of Chrome here is so of Aside too. That Chrome
is on this PC, or on another computer that this PC reaches over SSH without a password. Each of them has to
be a Mac or run Linux.

1. Open **Settings → Browser → My browsers**, press **Connect**, and choose the browser and the computer. Ovis puts nothing on it.
2. The Chrome there shows its store: add **Playwright Extension**, by Microsoft. In Aside an ad for Chrome
   may cover the button **Add to Aside**: dismiss that first. Choose no tab in the window that opens next, and
   press **Allow** in it.
3. Tell an agent to do something "in my Chrome" or "in my Aside", and answer **Yes**. An agent may also ask for it by
   itself, where a task needs your sign-ins. Ovis asks once for each conversation, or
   once for each turn where it cannot tell the agent's conversations apart. After a restart of Ovis it asks
   once more. Answer **Yes, always** and no agent asks for that browser again, also after a restart: turn on
   **Ask me before a chat uses it** under **My browsers** to be asked again.

The agent gets only the tabs that Ovis opened for it, in a window of their own: no cookies and no files. Where your
Chrome is connected by Ovis's own extension, it also hears the titles and addresses of your open tabs, and can work
in a copy of one, as for "fill in the form that I have open". Your own tab stays as it is. It gets to every site
that your Chrome does, also in your company's or your home's network, but not to Ovis itself. What it does there is
done as you: what a site lets you do without asking again, it lets the agent do. You use the page with it
[as any other](#a-web-page-that-you-and-an-agent-use). In the settings, **Take back** ends it for one
conversation while you are asked for each, and the switch beside that browser keeps all agents out of it for as
long as it is off: the browser stays connected, their pages stay open, and you can still use it. **Disconnect**
ends it for good.

An agent runs as you on its PC, so all this is a rule that Ovis keeps, not a lock: a program that runs there as you
could get at that Chrome without Ovis, on the same PC or over the same SSH.

Sign in to a site in that Chrome yourself before an agent works there. A password manager that opens its menu
beside a field makes Chrome let go of the tab, and the page ends in Ovis.

## Subscription usage

The strip beside the **Settings** gear shows the plan limits of the AI tools signed in on the PC the app's server runs on: for each account its provider's logo and one limit, what is left of its 5-hour session by default, or its week, or the share used, as chosen in Settings (red from 80% used). As many accounts show as the row has room for, the rest as `+N`. Tap it for every limit (5-hour session, week, month, per model where a plan has them) and when each starts over. On a local desktop pane, the composer also shows the agent's provider's limit in short. It is off until you turn it on in **Settings → Agents → Plan limits**: turning it on sends the sign-ins on the server's PC to each provider's usage endpoint (Antigravity's own CLI asks for its limits instead).

| Provider | Sign-in it reads |
| --- | --- |
| Claude | Claude Code: the macOS keychain item `Claude Code-credentials`, else `~/.claude/.credentials.json`; the same for each config directory in `CLAUDE_CONFIG_DIR` or `~/.claude-*` (a `~/.claude-*` that is your own link to a folder of yours counts too). The email from its `.claude.json` |
| Codex | `auth.json` in `CODEX_HOME`, `~/.config/codex`, `~/.codex` and each `~/.codex-*` (or your own link to a folder of yours), else the macOS keychain item `Codex Auth`. The email in its token |
| Cursor | The Cursor app's `state.vscdb` and the `cursor-agent` CLI's macOS keychain item, once when both are one account. Its monthly share, and within it Cursor's own models and the rest |
| Copilot | `~/.config/github-copilot/apps.json` or `hosts.json`, then every account the GitHub CLI holds (`gh auth status`): per GitHub login, the first token that finds a plan |
| Grok | Every account in `~/.grok/auth.json` |
| Antigravity | None: its own CLI gives its Gemini and other-model quota (`agy usage --json` on 1.5.22 or later, `agy --print /usage` on earlier versions). Its sign-in is never read, as [Antigravity's terms](https://antigravity.google/docs/faq) let only its own CLI use it. The email the CLI prints for `agy login --status` (1.6.1 or later); an earlier CLI's account is not named |
| OpenCode | OpenCode Go: the `opencode-go` key, else the `opencode` key, and the active console sign-in (`opencode auth login`'s device or browser flow), from `opencode.db` (`~/.local/share/opencode/opencode.db`, or where `XDG_DATA_HOME` and `OPENCODE_DB` put it). An active key takes precedence over the console sign-in; an imported key does not hide it. With no OpenCode 2 store, keys come from `~/.local/share/opencode/auth.json` (`opencode/auth.json` under `XDG_DATA_HOME` when set). If there is no stored key or usable console sign-in, `OPENCODE_API_KEY` can supply the rolling, weekly and monthly limits. A key without Go is left out; a console sign-in without Go is listed without limits |
| Devin | Devin CLI: `credentials.toml` in `~/.local/share/devin` (or under `XDG_DATA_HOME`; `%APPDATA%\devin` on Windows): its daily and weekly quota and what is left of its extra usage. The email of its account |
| Kimi | Kimi Code: `credentials/kimi-code.json` in `~/.kimi-code` (or the directory `KIMI_CODE_HOME` names), or the global region's `kimi-code-env-*.json` beside it. A sign-in the CLI scoped to another API base (`KIMI_CODE_BASE_URL`) is not read. The nickname or email from the account's profile |

Only providers with a sign-in, or with another tool's record of one (below), are shown, each account named by its email (a login for Copilot). Where each sign-in lives and which endpoint states its limits follows [OpenUsage](https://github.com/robinebers/openusage).

- **Read only.** The server never refreshes a token: Claude, Codex, Cursor and Grok rotate refresh tokens, and a refresh the tool did not make would sign it out. An expired or refused sign-in says so; using the tool once may renew it, and otherwise sign in again (**Sign in again** for Claude and Codex).
- **Accounts used through another tool.** Ovis never reads another tool's sign-in. Where **Oh My Pi** keeps its own record of Claude's limits in its `agent.db`, Ovis shows that record.
- **Asked only while someone looks.** Nothing runs in the background, and the server asks a provider at most every five minutes.
- **Yours to arrange.** **Settings → Agents** lists each coding agent on the PC with its version and its sign-in, and beside each the model, the effort and the permission that New workspace starts it with. **Skip every permission**, below them, lets all of them run commands without asking. On herdr-core this also holds for an agent you type yourself (`codex`, `agy`) in a bash or zsh terminal you open in Ovis after that; one with an alias, one started with an option that is not about its model, folder or conversation, and terminals outside Ovis are left as they are, and so are the settings files of the agents. A `.bashrc` that replaces `PROMPT_COMMAND` instead of adding to it keeps this from bash. Turn it off and each asks again. An agent that another agent or a script starts through `ovis sdk` uses the saved permission too. **Plan limits**, on the same page, picks the agents and the limit that the strip shows, and **More settings → Accounts** orders the accounts within each provider and hides any.
- **Add an account.** **Settings → Agents → More settings → Accounts → Add account** signs in to another Claude Code or Codex account: a dialog shows the sign-in page to open (only on the provider's own address) and takes the code Claude's page shows, which Ovis types into the login and keeps nowhere. **Hub**, under it, connects a CLIProxyAPI hub by its URL and server-saved management key. Other agents sign in from their row in **Settings → Agents** or in their own terminal.
- **From one PC or all.** **Read usage from**, under **Settings → Agents → More settings → Usage**, takes all connected PCs together or a single one.
- **Claude's limits from its own status line.** Where Anthropic's usage endpoint is refused (it
  answers 403 from some networks), turn on **Read Claude's limits from its status line** in
  Settings → Agents → More settings → Usage; nothing turns it on for you, though a Claude that Ovis starts keeps
  its limits this way without it. It points `statusLine` in the `settings.json` of Claude's config
  directory (`CLAUDE_CONFIG_DIR`, else `~/.claude`) at a wrapper in `herdr-statusline/` there, which
  runs your own status line command unchanged and keeps the last limits in
  `~/.herdr/statusline-last.json` and each session's context limit under
  `~/.herdr/statusline-context/`, readable only by you. Turning it off puts `settings.json` back as
  it was and deletes the wrapper's files; if you have since changed the status line yourself, it
  changes nothing and says so. Not on Windows.
- On macOS, a server started outside the logged-in desktop session (over SSH, or by a multiplexer started there) reads the keychain item through a one-shot job in that desktop session.

## On your phone

A phone reaches the app on this PC in one of two ways. The **Ovis relay** needs nothing set up on your network: turn it on and scan a QR code, signing in on the PC and the phone first where it asks for that. **Tailscale** keeps everything inside your own network, with an HTTPS address for this PC. Either way the app installs on the phone's home screen and gets push alerts. With the relay on, the iPhone and Android apps also connect straight to this PC on the same Wi-Fi or over Tailscale, and use the relay only when neither answers ([Which way the app connects](#which-way-the-app-connects)).

On an iPhone or iPad the app needs iOS 16.4 or later (Safari 16.4 or later on a Mac).

**The iPhone and Android apps, and `app.ovis.sh`, open on one page.** **Your PCs** lists the PCs this device knows, each with **On** or **Off** once that is known; before there is one, the page is **Connect a PC**. It has one button for each sign-in the account service offers (GitHub, Google, Apple), and **Address · Link** (**Add PC** once there is a PC), which takes a pairing link or a PC's `https://` address, its Tailscale one included; the apps also have **Scan QR** there. The apps also list PCs saved at a direct address, including Tailscale. In a browser, the list includes addresses you previously opened from this page. Choose **Your PCs** in the PC menu to return here. Where that page cannot be loaded, the apps show a page of their own, which takes an address, a QR code or an SSH login (`user@host`; it can also install Ovis on a Linux or macOS host, once you say so) and lists the PCs this phone saved. There is nothing to create first: the first sign-in makes your account ([Through an account](#through-an-account)).

### Android APK without Google Play

Signed Android APKs built from `main` are published on the [android-nightly](https://github.com/ovis-sh/ovis/releases/tag/android-nightly) GitHub prerelease (`Ovis-android-nightly-<YYYYMMDD>-<commit>.apk` with its `.sha256` checksum):

- **Installs beside the store app.** The APK uses package ID `sh.ovis.app.nightly` (**Ovis Nightly**), signed with a dedicated Nightly-only certificate (`SHA-256: 8c785c533cc4fd1593330726d19e9197542363edc9857858400b057a4eb62bdb`), so newer builds install over the previous signed Nightly without losing your paired PCs or app data.
- **Updates itself.** When Ovis Nightly opens, it checks the android-nightly prerelease (at most every half hour), downloads a newer Nightly, checks its SHA-256 and asks whether to install it: **Update** or **Later**. Android asks once to let Ovis Nightly install apps. The store app never updates itself this way.
- **Obtainium.** To track updates in [Obtainium](https://obtainium.imranr.dev/) without depending on GitHub's recent-releases page limit, add the app with:
  - **App Source URL:** `https://github.com/ovis-sh/ovis/releases/expanded_assets/android-nightly`
  - **Override Source:** `HTML`
  - **Custom APK link filter by regular expression:** `Ovis-android-nightly-\d{8}-[0-9a-f]{9}\.apk$`
  - **Version string extraction regular expression:** `Ovis-android-nightly-(\d{8}-[0-9a-f]{9})\.apk$`, with **Match group to use** set to `1`

  The app's version name (`1.0.12-nightly.5540`) does not match the version taken from the APK's name, so Obtainium turns off its version detection after the first install and tracks the version taken from the APK's name.
- **Without Google Play Services.** Connecting over the Ovis relay, Tailscale and Wi-Fi works without Google Play Services. Push alerts don't: the app's alerts go through Firebase Cloud Messaging, which needs Google Play Services.

### Through the Ovis relay

The Ovis relay lets your phone reach this PC from anywhere, with no Tailscale and nothing to set up on your network. It's off until you turn it on. While it's on, the PC and the phone each connect out to a relay that Ovis runs at `relay.ovis.sh`, which passes their traffic between them. Everything they send is end-to-end encrypted between the phone and the PC, so the relay can't read it.

Step by step:

1. On the PC, open **Settings → PCs & devices → Connect**. Under **Connect device**, with **Relay** beside **Route**, press **Turn on**: once the relay is online, the QR code shows by itself, with its six digits under it. It works for ten minutes, **New QR** makes another, **Copy link** copies what it says, and it comes down when the dialog closes. **Tailscale** (or **Address** on a custom HTTPS hostname) beside **Route** shows a QR code of this PC's own address instead, or the steps to get one. Where the relay asks for an Ovis account, the dialog has **Sign in to Ovis**: sign in under **Settings → PCs & devices → Account** and press **Add this PC** there ([Through an account](#through-an-account)). The relay's switch is at the top of that page, under **Relay**, and **Reset relay identity** is under **More**.
2. Scan the QR code with the phone's camera. With an account, sign in to the same account on the phone first, at `app.ovis.sh`; without one (this PC uses no account service), the phone signs in to nothing. Ovis opens in the phone's browser at `app.ovis.sh` and asks whether to connect this device to the PC: tap **Connect**. The QR code of this PC's own address (**Route → Tailscale**, or **Route → Address** on a custom HTTPS hostname, in the same dialog) needs no account either: it opens this PC's own address on the phone.
3. Install it: in Safari, choose **Share → Add to Home Screen**; in Chrome, choose **Install app** or **Add to Home screen** from its menu. Then open the **⋯** menu at the top right and tap **Alerts** to get alerts on this phone. iPhone needs iOS 16.4+ and the home-screen app.

If the relay cannot start, the dialog shows **Couldn't turn it on: …** with the
reason. Fix the cause, then press **Retry**.

The phone pairs once. It makes a key of its own for this PC, which never leaves the phone, and proves itself with it on every connection, so there's no token or password to type. The PC lists the phone under **PCs & devices**, and the bin beside it, **Remove**, takes it off and closes its connections at once. Opened again later, the app connects by itself. Each PC is an app of its own: pair another PC from its own QR code, and `app.ovis.sh` lists every PC the phone is paired with.

**On an iPhone or iPad, add it to the Home Screen to stay paired.** In a Safari tab, the phone's key for a PC can be cleared after a week without a visit, and the phone then has to pair again. The home-screen app keeps it, and the app reminds you of this in Safari.

**What the relay sees.** It sees which PC a phone connects to, from which address, when and for how long, and how much goes each way, down to the timing of the keys you type in a terminal. What you type, what the PC shows and your files stay hidden from it, and it can't change any of them. The app at `app.ovis.sh` is the part you have to trust: it's the code that runs on your phone and holds its key. [The relay's trust model](relay.md#trust-model) has the details.

**Limits.** In a browser, the app's service worker streams files through the relay, so pictures, PDFs and videos load as they arrive and a video can skip ahead. The worker opens each file with its scripts turned off, so a file from one PC can't reach the app or your other PCs. Without that service worker, text, source and Markdown files still show in the file viewer as usual. For other files, only pictures, videos, sounds and PDFs open in the app; any other file, SVG pictures included, downloads instead. Such a file loads whole before it shows, and only up to 64 MiB: for a larger one the file viewer says it's too large to open on the phone, so download it on the PC. Rendered HTML pages open with their scripts running, but their own large videos and sounds don't play ([how files load](relay.md#files)). Up to 8 open apps or tabs can use the relay to one PC at a time.

**It's a best effort.** The maintainer runs `relay.ovis.sh` with no promise that it's always up. A relay update drops every connection for a moment; the PC and the app reconnect by themselves, and nothing you typed is sent again: it waits as a draft, as after any disconnect. When that matters, [run your own relay](#running-your-own-relay).

Good to know:

- Relay controls require drive access and a direct connection to this PC. The hosted app at `app.ovis.sh` offers no relay controls at all: open Ovis on the PC or at its direct address, with the token or a paired device that drives it.
- `OVIS_TAILSCALE_SERVE_ONLY=1` keeps the relay off: that setting says `tailscale serve` is the only way into this PC, and the relay would be another.
- Turning the relay on closes the device gate when no device has paired yet and no token is set. From then on a new browser needs a pairing code or the token ([Access and safety](#access-and-safety)).
- Only a phone paired through the relay gets in through it. The token and device cookies don't work there.
- Turning the relay off closes every connection through it, and the PC then makes no connection to the relay at all.
- **Reset relay identity**, below the switch, gives this PC a new identity on the relay and removes every phone paired through it; each then needs a new QR code. Use it when a QR code or pairing link may have been seen by someone else.
- On a PC with no browser of its own, `pair` in a terminal also prints the relay's QR code while the relay is online ([In a terminal](#in-a-terminal)).

#### Which way the app connects

When the iPhone and Android apps can reach this PC on the same Wi-Fi or over Tailscale, they connect to it directly, which is faster than the relay. This is **Direct connection** under **Settings → PCs & devices → More → Devices and access** (on by default; turn it off to keep every connection on the relay). While it and the relay are on, this PC also takes connections straight from the apps: on its home network addresses and, when Tailscale runs on it, on its Tailscale address. Each time the app opens the PC, it has three ways in:

- **Same Wi-Fi**: the PC's home network address.
- **Tailscale**: the PC's Tailscale address, when the phone has Tailscale on.
- **The relay**, which always works.

The app tries both direct ways at once, opens the relay too when neither answers quickly, and keeps whichever connects first. A firewall that blocks the PC's direct port leaves it on the relay: **Direct connection** then says so, with the one command for the PC's system and **Copy**, to run on the PC. While the relay carries it, the app checks the direct addresses again now and then, such as when the phone joins another network, and moves back to one once nothing is under way. The PC tells the app these addresses inside the encrypted connection, so they follow the PC to another network. A browser, including the home-screen app from `app.ovis.sh`, always uses the relay.

Nothing new is trusted. Only a device paired with this PC can sign in on those addresses, with the same key and the same end-to-end encryption, and a new phone pairs there only with the one-use code of the QR code this PC shows. The one **Direct connection** switch governs both the home network and the Tailscale address; off, this PC listens on neither. On an iPhone the app asks for Local Network access once; declining it keeps the app on the relay. On Windows the PC shows Windows' firewall prompt the first time; declining it leaves the relay as the only way in. [Direct on the same network](relay.md#direct-on-the-same-network) has the details.

**How each device is connected.** **Settings → PCs & devices** says how each paired device reaches this PC while it is connected: **Connected to this PC now** with **Same network**, **Tailscale** or **Relay**, and its round trip in milliseconds once one was measured. A device that is not connected shows when it was last seen. **Check now** measures them all again.

#### Running your own relay

The relay is part of this repository ([`apps/relay/`](../apps/relay/README.md)) and runs anywhere Bun does. From a checkout:

```bash
bun apps/relay/bun.ts --port 8787 --hostname 127.0.0.1
```

It listens on plain HTTP, so put it behind a TLS proxy (Caddy, nginx, `tailscale serve`): the PC and phones connect to it only over `wss://`. Then set `OVIS_RELAY_URL` on the PC to its `wss://` address (see [Configuration](#configuration)) and restart Ovis. Out of the box it takes 120 new connections a minute from one address and 600 in all; behind a proxy every connection comes from the proxy's address, so raise those limits for it ([the relay's limits](relay.md#operations)). The app at `app.ovis.sh` works with it as is, since it connects to whichever relay the QR code names. A phone keeps the relay it paired through, so on a phone paired before the change, choose **Forget** in the **⋯** menu of the PC under **Your PCs** and scan a new QR code, then remove its old entry under **PCs & devices** on the PC. [apps/relay/README.md](../apps/relay/README.md#running-your-own) also covers running the relay as a Cloudflare Worker on your own account.

To stop trusting `app.ovis.sh` too, host the app yourself. `bun run build:shell` builds it into `dist-shell/`. Serve that folder over HTTPS from a host that follows its `_redirects` and `_headers` files, as Cloudflare Pages does (another host needs the same rewrites and headers), and set `OVIS_RELAY_APP_URL` on the PC to its address: the PC's QR codes then open your copy. Build it from the same release as the PC's Ovis.

### Through an account

Signing in links your devices once instead of pairing each phone with each PC. It's optional: a pairing code and the QR code of a PC's own address work with or without an account.

1. Sign in with one of the sign-ins the account service offers (GitHub, Google, Apple): on the first page of the iPhone and Android apps or of `app.ovis.sh`, or on a PC's own page (**Settings → PCs & devices → Account**). There is nothing to create first: your first sign-in makes the account. **Your PCs** lists the PCs of your account and the ones this phone is already paired with.
2. A phone already paired by QR code needs nothing more: the next time it opens each PC, it moves that pairing into the account by itself. Until then removing the phone through the account does not reach that PC: remove it on the PC itself.
3. That's all a new device needs: signing in to the account lets it open every PC of the account, with nothing to approve. A PC on an older Ovis may show a waiting line until it's updated; the app tries again by itself.

**Signing in a PC.** A PC's own page (a browser at the PC's address) and a PC with no screen (`ovis login`, see [In a terminal](#in-a-terminal)) show one code: open `account.ovis.sh/link` on any device (**Open the sign-in page** leads there), check the code, sign in and confirm. The page says which PC asked, its system and roughly where from ("Asked by Desk (Linux), near Seoul, South Korea"): continue only if you started it on your own PC just now. Signing in only lists the PC in your account; a device already in the account then asks **Add this PC to your account?**, and **Add** there adds it.

**Ways to sign in.** **Settings → PCs & devices → Manage account** opens the account's page: its devices and PCs, **Ways to sign in** with **Recent changes**, and last **Sign out every device** and **Delete account**. In the phone apps and at `app.ovis.sh`, **Add Google** (or **Add GitHub**, **Add Apple**) adds a way on purpose, and **Remove** takes one away, except the one this device signed in with.

**One email, one account.** Where the account service has this turned on, when you first sign in with a new method whose verified email already belongs to your Ovis account, Ovis adds the method to that account instead of making a second one. It doesn't for an account that already has that kind of method: that sign-in makes a separate account. Every device of the account is told. **Recent changes** says which way was added by email. A method you remove is never added by email again. If Ovis says it could not check your email, sign in again.

**The account's other PCs.** **Manage account** lists every device and PC of the account. **Remove** on a device (a lost phone or browser) takes it off every PC of the account: a PC that the app reaches closes its connections within seconds, another PC that is on within five minutes, and one that is off when it comes back. A PC that cannot reach the account service just then keeps the device's open connections until it can: where it must not wait, remove the device on that PC too. A pairing made with a code stays until you remove it on that PC. A PC the account has not heard from for 15 minutes (reinstalled, given away, turned off) has **Remove**, which only takes it off the account's list: it revokes nothing, and a PC that is used again is listed again when a device of your account opens it. The account's PCs are in the sidebar ([Adding a PC](account.md#adding-a-pc)). To put another PC in the account, sign in on it with the same account.

In a browser or in a phone app, expand another PC of your account in the sidebar to open its workspaces directly over the relay with your signed-in device's key. Signing out closes those connections.

When you switch apps or browser tabs, Ovis keeps healthy relay connections to those sidebar PCs for 15 seconds. If your phone suspends Ovis, it checks how long you were away when you return. It reopens the PCs you still have expanded or in use. Your terminals keep running on their PCs.

Who gets into a PC is still decided by that PC alone, in **Settings → PCs & devices**, where **Remove** works for every device on the PC's own page; a device of the PC's account removes any other of that account there, one paired with a code only those added after it, and one that may only watch none. The account service at `account.ovis.sh` lists your PCs and carries signed messages between your devices; it can't read your sessions or add a device by itself ([how it works](account.md)). It keeps no email address, name or username: for a GitHub or Google sign-in only a keyed fingerprint of the verified address, so it can add a new sign-in method to the account that already has that email (above). [The privacy policy](https://ovis.sh/privacy/) says what it stores and for how long.

#### A sign-in method that belongs to another account

**Add Google** (or GitHub, or Apple) is refused when that sign-in already has an Ovis account of its own, for example one made by signing in with Google on another device. Neither account changes. If the other account is empty, that Google has the same verified email as this account, and neither account rejected Google with **Not me** or removed it before, you don't need the steps below: sign out, then sign in with that Google, and Ovis folds the empty account into this one. Otherwise, take that sign-in off the other account first:

1. Sign out, then sign in with that Google to open the other account and see what is in it.
2. If that account has another way to sign in, sign out and sign in to it that way, then remove Google under **Settings → PCs & devices → Manage account → Ways to sign in** (the method a device signed in with can't be removed from that device).
3. If Google is that account's only way to sign in, it can't be removed yet. To keep that account, first give it another way in: in a phone app or at `app.ovis.sh`, signed in to it with Google, add a sign-in no account uses yet (another GitHub or Apple), then sign in with that and remove Google as in step 2. If nothing in that account is needed, you can delete it instead (**Delete account**, same place); its PCs keep the devices it added until you revoke them on each PC.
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

**Settings → PCs & devices → Connect** in the app does this step for you as far as it can: one press, or the exact command still to run. Once Tailscale serves this PC, the dialog shows its address as a QR code.

1. Open the address.
2. Install the app: in Safari, choose **Share → Add to Home Screen**; in Chrome, open **Settings → PCs & devices → More → This device** and choose **Install app**; when it shows steps instead of the button, follow them (Chrome's menu has **Install app** or **Add to Home screen**). Each PC installs as an app of its own: set `OVIS_APP_NAME` on each to tell them apart (see [Configuration](#configuration)).
3. Open the **⋯** menu at the top right and tap **Alerts** to turn on alerts for that device. iPhone needs iOS 16.4+ and the home-screen app.

To check alerts later, choose **Settings → Alerts → Send test**. The result tells you
whether the test was sent or failed; a missing subscription offers **Turn alerts on again**.

An Ovis window in use on any device holds back alerts: one in front, with a key, a pointer or a touch in the last two
minutes. They go out about ten seconds after the last such window was left, hidden or no longer used. A question, a
finish or an error goes out after five minutes in any case; that a terminal ended does not, as you were there all along.
A finish is not sent once you opened its pane, or touched a key or the pointer in the window that shows it. An open
window itself says nothing of a terminal that ends after a short turn, unless **Turn finished** is on
**Every turn** under **Settings → Alerts → More settings**. Each pane
keeps one alert: a new one replaces its last.

An agent that another agent gave a task (`ovis sdk`, **tasks**) alerts you of its questions and errors, not of its finish:
the agent that gave the task has the report, goes on with it, and alerts you when it finishes, however short that turn was.
If it rests for five minutes without that, as it did not go on or stopped on an error, the worker's own finish alerts you.
While it waits for another agent it gave a task, those five minutes begin once that one stops or its task ends. A finish
of a turn you typed into, one without a report, and one whose agent was closed before you saw it finish alert you as well.
Turn on **Task for another agent finished** under **Settings → Alerts → More settings** to hear of each. The sidebar shows every finish as
before.

An alert for an approval or a question with two short options (**Allow** / **Deny**, **Yes** /
**No**) carries them as buttons on desktop browsers and Android: a tap answers it without opening
the app, unless the question changed or was answered elsewhere meanwhile. Other questions, and
alerts on iOS, in the relay app and on a device paired to watch only, open the pane.

An alert lies on a locked phone, where others may read it. What looks like a secret in its title or
text shows as `•••`: the keys of well-known services, `Authorization` lines, the values of `--token`,
`password=` and the like, a password in an address, private keys and card numbers. Such an alert has
no buttons, as it does not show all that you would allow: open the pane for that. A secret that looks
like any other word is not found.

### Using the app

On a phone:
- Agent panes open in the chat. In **Settings → Terminal → Keys on the bar**, turn on
  **Keys over the keyboard in Chat** to send Esc, Tab, arrows and Enter directly to the agent's
  terminal while typing. This leaves your draft in the message box.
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
- To read output without the keyboard coming up, turn on **Settings → Terminal → Don't open the
  keyboard when tapping the terminal**. The keyboard button then opens it when you want to type.
- Dragging the terminal scrolls the real herdr pane; a quick flick keeps scrolling. **Wheel scroll speed**
  in Settings → Terminal changes the mouse wheel and trackpad only.
- **Settings → PCs & devices → More → This device → Keep screen on** keeps the screen awake while a terminal or chat
  pane is open. It is off by default and needs HTTPS or localhost.
- A font named in **Settings → Appearance → More settings → Theme and fonts**, as **Terminal font**, **Chat font** or the custom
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

## Remote PCs

The PCs of your Ovis account are in the sidebar of every device signed in to it, open over the relay ([Through an account](#through-an-account)). To add a PC that has its own address, open **Settings → PCs & devices**, press **Add** beside **Other PCs**. The PC's workspaces then join the sidebar, and chat, files, terminal input and alerts all follow the PC you pick.

**Settings → PCs & devices → Connect** has two tabs:

- **Connect device** pairs a phone or another device with this PC: through the Ovis relay, from anywhere, or at this PC's own address, whichever **Route** says, with a QR code and the six digits it carries. When Tailscale is one step from giving the phone an address to this PC, that step is there, each one press: **Get Tailscale**, **Open Tailscale**, or **Open with Tailscale**, which runs `tailscale serve` for this PC. Only when Tailscale refuses the serve (on Linux, a user that is not Tailscale's operator) does it show the command to run once, with `sudo tailscale set --operator=$USER`. The phone needs the Tailscale app on too.
- **Add PC** lists the PCs of your own Tailscale login that are not here yet, each added by one press, and takes another PC's Ovis by its `https://` address, such as the one `tailscale serve` gives it: on that PC, open **Settings → PCs & devices → Connect** and type the six digits under **Code** here. Leave the code empty for a PC that [lets this one in by its Tailscale login](#access-and-safety): both PCs signed in to Tailscale as you, no `OVIS_TOKEN` on that PC, and its full `https://<pc>.<tailnet>.ts.net` address. Any other PC, and one on an older Ovis, asks for its code. **SSH** beside **Route** adds a PC that this one signs in to with SSH, by `user@host`, `host:port` or a name from this PC's SSH config, or by one press from the list of the PCs this one knows. There is no code to type ([Over SSH](#over-ssh)).

A PC added by its address or over SSH runs its own Ovis, and its sessions, files and settings stay there. When a newer release is out for it, its row here offers the update. With Ovis on herdr-core, the machines that core reaches join the sidebar too, with nothing of Ovis installed on them ([Herdr app terminals](#herdr-app-terminals)).

### Over SSH

Ovis signs in with this PC's own `ssh`, as the account the server runs as, with its config, keys and agent. On the other PC it finds your Ovis, starts it if it is installed and not running, and pairs with it. If there is none, it says so, and **Install Ovis there** runs the official installer for your account on that PC. That PC needs no Tailscale, no open port and no relay, only an SSH server. Both PCs run Linux or macOS.

- **It never asks for a password.** Sign-in is by key. Where the other PC takes none of yours, or this PC has not seen its host key yet, **Add PC** shows the command to run once in a terminal on this PC (`ssh-copy-id`, `ssh`), and you check the fingerprint there. Where Tailscale SSH wants a login approved, it shows the link.
- **The other PC lists this one as a paired device** and can revoke it under **Settings → PCs & devices**.
- **The connection is a private socket on this PC,** not a port, so other accounts here cannot use it.
- **It comes back by itself** when the connection drops or Ovis restarts, but does not start an Ovis you stopped there: **Try again** on its row does. After a refused key or an unknown host key it waits ten minutes before it tries again.
- `OVIS_SSH` names another `ssh` than the one on the server's `PATH`.

## Access and safety

Anyone who can reach the server can type into your terminals, so what matters is who gets in. It listens on `127.0.0.1` by default, which means only this computer. With no token set, a browser here opens it with nothing at a local name (`localhost`, a `*.localhost` name, a `127.x` address, `[::1]`); under another name, such as the PC's hostname, it is asked to pair (see below). From anywhere else, a request gets in in one of four ways:

- **It is you, says Tailscale.** `tailscale serve` states the requesting device's Tailscale login in a header it strips from anything incoming. A login that matches this PC's own gets in at this PC's full tailnet name (`<pc>.<tailnet>.ts.net`) or its `100.x` address; under another name (a short MagicDNS name, a domain of your own), that device is asked to pair. Another login is refused, and a tagged device (one with no person's login) needs pairing. With `OVIS_TAILSCALE_SERVE_ONLY=1`, which says `tailscale serve` is the only way in, a serve request that states no login is the owner's too, but only while `tailscale status` on this PC lists one login on every node it sees and no tagged node. Where this PC's own Tailscale node is tagged, it has no login of its own: every device pairs, or you name your login in `OVIS_TAILSCALE_OWNER`.
- **It is a paired device.** **Settings → PCs & devices**, on the PC (or on a device already paired), shows under **Connect** a six-digit code that lives ten minutes and a QR code that carries it; on a headless PC, `ovis pair` prints the same ([In a terminal](#in-a-terminal)). The other device enters it once and keeps its own credential in an HttpOnly cookie; the list shows it, and **Remove** immediately closes its connections and refuses its requests. A script or CLI pairs with `POST /api/devices/pair` and `{"code": "<code>", "label": "<name>"}` (with `X-Herdr-Machine: 1`, `Content-Type: application/json` and `Accept: application/json`), gets its credential back as `{"token": "..."}`, and sends `Authorization: Device <token>` with every request, revocable by itself like any paired device.
- **It holds the token.** `OVIS_TOKEN`, for scripts and proxies, as a cookie after sign-in or as `Authorization: Bearer <token>`. When a token is set, everything else needs it, this computer and your own Tailscale login included: enter it once on each device, and that browser stays signed in for a year. A paired device still gets in without it.
- **It comes through the Ovis relay from a phone paired there.** The relay is off by default ([Through the Ovis relay](#through-the-ovis-relay)). A phone pairs once by scanning the relay's QR code under **Settings → PCs & devices**, which gives it a key of its own for this PC, and proves itself with that key on every connection. Through the relay only that key counts, never the token, a device cookie or a Tailscale login. **Remove** closes its connections at once, as for any paired device.

| How you reach it | What gets you in |
| --- | --- |
| This computer only (default) | Nothing needed. With a token set, the token |
| SSH tunnel (`ssh -L 7317:127.0.0.1:7317 host`) | Nothing needed. With a token set, the token |
| `tailscale serve`, your own devices | Nothing needed: your login. With `OVIS_TAILSCALE_SERVE_ONLY=1` on a one-login tailnet, the owner's phone needs nothing either. With a token set, the token, once per device |
| `tailscale serve` on a tailnet you share with others | Your devices: your login (with a token set, the token once). Theirs: refused unless you pair them |
| Your LAN (`HOST=0.0.0.0` or a LAN address) | Pair each device, or set a token |
| Your LAN over HTTPS (`OVIS_LAN_HTTPS_PORT`, see [On your LAN over HTTPS](#on-your-lan-over-https)) | Pair each device, or the token. Never open, even before the first pairing |
| A public domain or reverse proxy | Set a token, with HTTPS, and set the proxy up as in [Behind a reverse proxy](#behind-a-reverse-proxy). Never `tailscale funnel` it |
| The Ovis relay | Paired devices only: pair each phone once by scanning the relay's QR code. No token needed, see below |

The relay needs no token where a public proxy does, because it has no open address. A proxy puts the app itself on the internet: anyone who finds the address reaches it, and until a device pairs, an install with no token lets them in. Through the relay, a request reaches this PC only inside an encrypted connection that a phone opens with the PC's public key from the QR code, and the PC then admits it only with a valid pairing code or the key of a phone it paired before. Turning the relay on also closes the device gate when it was still open.

Until the first device is paired, and with no token set, a server bound to `0.0.0.0` or a LAN address is open to every other device that reaches it over the network, under whatever name it uses: the server warns on startup. A request from this PC itself over loopback (a browser here that opens a local address, or a reverse proxy running on this PC) gets in without pairing only under a local name (`localhost`, a `*.localhost` name, a `127.x` address, `[::1]`) or this PC's own tailnet name or `100.x` address; under any other name, such as a domain the proxy passes on, it is asked to pair. A browser here that opens this PC's LAN address arrives like any other device on the network. Behind a proxy on this PC while its Tailscale login is known, as with `tailscale serve`, a request that carries no login needs pairing from the start, unless `OVIS_TAILSCALE_SERVE_ONLY=1` applies as above. The first pairing closes access once the browser has its new device cookie (a script that pairs for a JSON token closes it at once); if the cookie is blocked, retry after checking browser and proxy cookie settings. Once closed, the gate stays closed: revoking every device does not reopen it. This also applies behind a proxy with its own authentication. Without a token, this computer itself stays in at a local name whatever happens, so you can never lock yourself out: revoke everything and pair again from `http://localhost:7317`. With a token set, this computer signs in with the token.

A token is a credential on the wire as much as a cookie is: on plain `http://`, anyone on the network path reads it, and then every keystroke after it. Reach this PC over Tailscale, put it behind a TLS-terminating proxy, or keep it on loopback and tunnel in; the server says so on startup when it is bound to another address over http.

The pairing code is a one-time secret: five wrong tries spend it.

### On your LAN over HTTPS

A phone on the same network as the PC can reach Ovis directly over HTTPS, beside the address it uses today (a tunnel, `tailscale serve`, loopback). It is off unless you set `OVIS_LAN_HTTPS_PORT` (for example `7318`) where Ovis starts, as with `HOST` and `PORT` ([Configuration](#configuration)).

- **Where it listens.** On that port of each private IPv4 address the PC has (`10.x`, `172.16-31.x`, `192.168.x`, `169.254.x`), never on every address. `OVIS_LAN_HTTPS_HOST=<address>` binds one address instead (`0.0.0.0` only when you write it). The main listener stays as it is. The addresses are read when Ovis starts: restart it after the PC joins another network.
- **Who gets in.** Only clients on a private IPv4 network, and only with the token or a paired device: never "this computer", a Tailscale login or an open install, even before the first device is paired. Pair a device with a code shown on the PC (Settings → PCs & devices): a code started through the relay is not taken here. A code has five tries of its own here, so wrong tries here never spend it for a phone pairing another way. Twenty wrong codes within ten minutes pause pairing here for ten minutes, and wrong tokens from every address here share one budget.
- **Its certificate.** Unless you give one, Ovis makes a self-signed certificate on first start and keeps it in the state folder (`lan-https/`, the key readable only by you). It names the PC's addresses, and a new one is made when they change or it runs out (after 825 days). Startup prints each address with the certificate's SHA-256 fingerprint.
- **Your own certificate.** Set `OVIS_LAN_HTTPS_CERT` and `OVIS_LAN_HTTPS_KEY` to PEM files, for example from a local CA made with [mkcert](https://github.com/FiloSottile/mkcert) (`mkcert -install`, then `mkcert 192.168.1.20` with the PC's address).

A bad value, a busy port or a certificate that does not load turns only this listener off, with a message at startup.

**Trust the certificate before you sign in through it.** A browser warns about a certificate it does not know, and clicking through that warning without checking it is how someone else on the network would collect your token or pairing code. Either:

- **Compare the fingerprint** the browser shows (the padlock or the warning's details) with the one Ovis printed, and continue only when they match. That is enough for a browser tab, but browsers turn off service workers on such a page, so the installed app and alerts need the next way.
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
        proxy_request_buffering off;
    }
}
```

The `map` block goes in the `http` section. `proxy_read_timeout` keeps an idle terminal connected, `proxy_buffering off` lets the PC list update live, and `proxy_request_buffering off` lets the PC see a file while it is still on its way.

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

**Sign out of this PC** in Settings → PCs & devices → More → Devices and access clears, after asking once, this browser's token and device cookies; terminal sessions and agents keep running. Sign out is not offered when a proxy sends the token in the `Authorization` header (sign out at the proxy), or for automatic local or Tailscale access.

If `devices.json` under `OVIS_STATE_DIR` (default `~/.config/ovis`) is corrupt or unreadable, the server keeps unrecognized external clients out and preserves the file. Local access and the owner's trusted Tailscale login without a configured token, and a valid token, still work. Settings → PCs & devices and the server log explain the error. Restore a valid registry from backup or fix its permissions, then restart; pairing and device changes remain disabled until it is repaired. Phones paired through the relay cannot connect meanwhile; they keep their keys and connect again after the repair.

The same holds when `devices.json` is gone from a PC that has paired devices before: Ovis does not take that PC for a new one. This works once Ovis has noted that the PC keeps a list, which it does when it writes the list or starts with one; a list lost before an update to the first Ovis that keeps this note still reads as a new PC. Put the file back from a backup and restart. If there is no backup, pair a device again at the PC itself, in its own window or with `ovis pair`, or add the PC to your account if it is in none: either starts a new, empty list, and every device paired before has to be paired again. A PC in an account stays in it.

If a device could not be removed because the disk took no write, it is locked out all the same and stays in the list. No device can connect until the removal is saved; press **Remove** again at the PC once the disk has room. For a browser paired without the relay, whose cookie is all it has, this holds until Ovis restarts: it is then back in the list and gets in again, so remove it once more.

Nothing is typed without you:
- Input typed while disconnected waits as a draft for you to send or discard.
- A follow-up already in the agent's queue stays there when you disconnect. Ovis can also deliver a follow-up in its own queue after checking your access and the original session. If a message comes back marked **Not confirmed**, check the terminal before you send it again. Held messages wait for **Send** or **Discard**.
- A typed answer that picks an option of an approval, plan or menu waits for **Confirm**.

Attaches and reconnects wait when another client holds the terminal. **Open here** on the waiting
notice explicitly takes that pane with `--takeover`: the other web bridge waits in turn, while a
standalone `herdr terminal attach` exits. The herdr TUI stays connected.
Observe connections cannot take a pane, and a displaced bridge never takes it back automatically.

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
offers **Use this**, then **Switch and restart**, which saves the choice and restarts Ovis on it. Text left unsent in one
runtime's panes waits in **Recover unsent text**. A start that fails on the chosen runtime goes back
to the previous one. Only a device that drives this PC can switch, and only under Ovis's own
launcher (the one-line install or `bun run start`); when `OVIS_RUNTIME` is set, it decides. On Windows
the automatic choice stays on herdr.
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
  If Ovis created the pane but could not confirm a start or resume, choose **Open terminal**
  to check the program in that pane before trying again.
- **Status and alerts:** Ovis uses the agent's reports and, where available, verified prompts
  and session activity. An agent without a known state stays visible under **Status unknown**
  when grouped by state. Open its terminal to check on it.
- **Pins and read finishes** are shared with the Herdr app, through herdr-core's terminal labels.
- **Terminal:** the terminal takes the size of the viewer that last typed in it, pressed the mouse in
  it or resized it, and the browser keeps the scrollback, 10 MB of it for each terminal unless
  Settings > Terminal > Scrollback says otherwise (2 to 50 MB, for terminals opened after the
  change). Each attach starts with all the history herdr-core keeps for the terminal, up to its last
  10,000 lines; a second device that opens a pane already open elsewhere starts with its newest
  128 KB.
- **Chat:** while a line the terminal wrapped is on screen, a grey suggestion Claude Code or Hermes
  leaves in an empty input box reads as typed text, and a send waits for you to confirm it. pi's
  chat needs the pi extension ([Supported agents](#supported-agents)); agents whose chat needs
  herdr's session report, OpenCode for example, use Terminal.
- **Layout:** on a herdr-core no Herdr app arranges, Ovis keeps the layout itself
  ([its format](herdr-core-layout.md)); where the Herdr app arranges it, Ovis shows the app's
  layout and can add tabs to an existing workspace. Use the Herdr app to split or rearrange tabs.
- **Find in terminal** searches the current screen and the history loaded on this device.
  Use the arrows to go between matches. Swipe to scroll, then long-press and drag the
  selection handles to copy or quote text. Other viewers keep their own position.
  A full-screen program on the alternate screen has only its current screen to search.
- **Plugins:** herdr plugin actions require the herdr TUI runtime.
- **Worktrees:** Ovis can manage worktrees when it owns the local core's layout.
- **Other machines:** each machine the core reaches (`hc machine add vps`, or added in the Herdr
  app) is a PC of its own in the sidebar, reached through this PC's core with nothing of Ovis
  installed on it. You can use its terminals, start the agents it has, and attach pictures and files
  of up to 32 MB, which land on that machine; its worktrees stand under their repository. Its files
  open where Ovis runs on it too, which decides what may be read there. Chat shows the text of an
  agent's terminal, as the conversation is kept on that machine. Earlier sessions, a first message
  for a new agent, new worktrees, changes, file search and editing are not offered for it. Temporary
  machines (`hc machine add --temp`) are not shown.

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
| `OVIS_BROWSER_WINDOW` | unset (off) | Linux: `1` runs the browser that agents use with windows, on a virtual screen that nobody sees, as some sites refuse a headless one. Needs Xvfb (`apt install xvfb`, `dnf install xorg-x11-server-Xvfb` or `pacman -S xorg-server-xvfb`); without it the browser stays headless |
| `OVIS_CSP` | unset (enforced) | `report-only` sends the policy as `Content-Security-Policy-Report-Only`: the browser reports what it would block and the app keeps working |
| `OVIS_FRAME_ANCESTORS` | unset (`'none'`) | Whitespace-separated `https://` origins (no wildcards, paths or credentials) allowed to frame the app, for example an internal dashboard you control. Invalid values are logged and ignored, so the default `'none'` stays. The owner signed in through `tailscale serve` needs no cookie, so a listed origin frames a signed-in app for them: list only origins you trust as much as this PC |
| `OVIS_TAILSCALE_OWNER` | this PC's Tailscale login | The Tailscale login that gets in through `tailscale serve` without pairing, at this PC's full tailnet name, its `100.x` address or a local name. Set it on a PC whose Tailscale node is tagged, which has no login of its own |
| `OVIS_TAILSCALE_SERVE_ONLY` | unset (off) | `1` declares `tailscale serve` the only way anything reaches this port. Then the owner's own device gets in through serve without a code, on a tailnet one login owns with no tagged node. Enable it only when no public reverse proxy, tunnel or other forwarding server exposes this port: a visitor through one would otherwise get the owner's access. It also keeps the [Ovis relay](#through-the-ovis-relay) off |
| `OVIS_TAILSCALE_HTTPS_PORT` | unset (first free of 443, 8443, 7317, 17317) | The HTTPS port the installer publishes the app on with `tailscale serve`, and the one Tailscale setup suggests under **Settings → PCs & devices → Connect → Add PC** (shown when setup is needed and no PCs are found, or via **Tailscale → Set up**). When another service already uses it, the installer stops and says so instead of taking another port |
| `OVIS_RELAY_URL` | `wss://relay.ovis.sh` | The [Ovis relay](#through-the-ovis-relay) this PC connects to while the relay is on: a `wss://` address with no path, such as [your own](#running-your-own-relay). Unset, the PC chooses a [regional relay](relay.md#regional-relays) when one answers much faster, else `relay.ovis.sh`, and fails over to `relay.ovis.sh` if a regional relay becomes unreachable. Read when the server starts; a value that is not such an address keeps the server from starting |
| `OVIS_RELAY_APP_URL` | `https://app.ovis.sh` | The address the relay's QR codes open on a phone: an `https://` address with no path. Set it when you [host the app yourself](#running-your-own-relay). A value that is not such an address keeps the server from starting |
| `OVIS_STATE_DIR` | `~/.config/ovis` | Push keys, device subscriptions, PC registrations, update builds and the relay identity |
| `OVIS_AUTO_UPDATE` | `0` | `1` installs new releases without asking |
| `OVIS_UPDATE_CHANNEL` | unset (`stable`) | `beta` also offers the [beta builds](#beta-builds) made from main; `stable` turns them off whatever the state dir's `update-channel` file says |
| `OVIS_CODEX_APP_SERVER` | unset (off) | Set to `1` on the Ovis host to use a private app server for supported new Codex launches on local herdr-core on Linux and macOS. This lets Chat send turns and answer approvals directly, and finish `$skill`, `/review`, `/rename`, `/goal`, `/status`, `/usage`, `/mcp` and `/skills` without the terminal. Codex's own remote control (`/rc`) is unavailable in these panes. |
| `OVIS_CODEX_THREAD_ID` | unset (on) | Set to `0` before the first local Codex launch to skip [automatic thread ID setup](sdk-sessions.md#identify-a-local-codex-conversation). It leaves an ID already on the status line in place. |
| `OVIS_CODEX_SHELL` | unset (off) | Set to `1` to enable the [Codex integration in new Bash and zsh terminals](sdk-sessions.md#follow-codex-in-an-interactive-shell). This also uses a private server for supported commands. |
| `OVIS_TELEMETRY` | unset (on) | `0` sends no [anonymous usage counts](#anonymous-usage-counts), whatever the switch in Settings says. `DO_NOT_TRACK=1` does the same |
| `OVIS_PUSH_SUBJECT` | this repository's URL | VAPID contact URL or `mailto:` address |
| `OVIS_HERDR_BIN` | `herdr` | herdr executable used for terminal attach |
| `OVIS_RUNTIME` | chosen | `herdr-core` shows the terminals of [herdr-core](https://herdr.dev/core) (`hc`), the core the Herdr desktop app runs on, instead of herdr's TUI server. Set, it wins over Settings: see [Herdr app terminals](#herdr-app-terminals) |
| `OVIS_SSH` | `ssh` | The OpenSSH client that reaches the PCs added over SSH ([Over SSH](#over-ssh)) |
| `OVIS_HC_BIN` | found | The hc executable used with `OVIS_RUNTIME=herdr-core`, and the only one tried when set: one whose `--version` does not say `hc …` stops the server (see [Herdr app terminals](#herdr-app-terminals)). `HC_SESSION` and `HC_SOCKET` pick the core as for any hc command |
| `OVIS_APP_NAME` | unset (`Ovis`) | The name the installed app has on a phone or computer, for example the PC's name, so each PC's app can be told apart. An app already installed takes the new name when the browser next updates it. Keep it short: a home screen cuts a long label |
| `OVIS_PASTE_DIR` | `<pane cwd>/.ovis` | Where pasted and attached files are saved: an absolute path or `~/…`. Set it to keep them out of your projects; an agent may then ask before reading one. It covers the panes of this server's PC; a remote PC keeps the default |
| `OVIS_MEDIA_ROOTS` | unset | Folders besides its own that a rendered HTML page may play a video or sound from, through a symlink beside it or a `../` link: absolute paths separated by `:` (`;` on Windows). Any page can then find out which files exist there. A large video plays from an address made for that render, for 30 minutes, from the device's network address that opened the page; the page's own script can share that address, so anyone behind the same network address can play that file meanwhile. On a Mac, every folder from the one named here down to the file must belong to the user Ovis runs as and be writable by no one else, or nothing in it plays |
| `CODEX_HOME` | `~/.codex` | Where Codex sessions are read |

## Updates

The one-line install on Linux and macOS, and `bun run start`, look for a newer **release** 10 seconds after start and then every 5 minutes. A release is a `vX.Y.Z` tag ([changelog](../CHANGELOG.md)); commits between releases never reach installs. When a new version is out, a note names it, and **What's new** in it opens **Settings → About**: **Full changelog** there says what the release brings, **Update and restart** installs it, and the row shows the install's steps and the full error when one fails. **Check for updates** looks at once. To install releases without asking, set `OVIS_AUTO_UPDATE=1`.

An update is installed beside the running server, which keeps serving meanwhile: on Linux and macOS, the compiled server the one-line installer put in place downloads the new release's server and checks its signature, and a source install builds and typechecks the release in a private checkout. The new server must pass a health check, or the previous one comes back. herdr and your agents keep running, and a page that is still the old version says so, with **Load again**.

On Windows, the one-line install of the compiled server does not update itself: **Settings → About** says to run the installer again (`irm https://ovis.sh/install.ps1 | iex`), which stops the running server, puts the new release in its place and starts it.

After a `git pull` and a build in the checkout the app runs from, reloading the page cannot bring the update in: the server keeps running its old code. Restart Ovis on the PC. On herdr-core, the one-line install restarts with `ovis stop`, then `ovis start`; on herdr, with its actions in herdr:

```sh
herdr plugin action invoke devswha.ovis.stop
herdr plugin action invoke devswha.ovis.start
herdr plugin action invoke devswha.ovis.stop-windows    # on Windows
herdr plugin action invoke devswha.ovis.start-windows
```

From a checkout, stop `bun run start` and run it again.

A source install updates only from a clean checkout: `main`, or the one the installer made. Local changes block an update, and they are never overwritten.

### A PC that is too old to open

When another PC in your list runs an Ovis that is too old for these screens, Ovis there is asked to update as soon as
you open the list, and the PC opens once it is back. The list says **Updating Ovis there…** meanwhile; herdr and the agents
there keep running. This happens only when all of this is so:

- that PC updates itself (see above), and nothing blocks its update, such as local changes in its checkout;
- the release it offers has the new screens, so 0.5.19 or older is not installed for this. A PC takes its releases from its
  own channel: one on `stable` is never given a beta;
- your device may update that PC. One that only watches never does.

A PC that can be opened is not updated this way, even when it is behind. An update that failed is not begun again by itself:
the list says so, and **Update Ovis** tries it once more.

### Beta builds

A PC can also take the beta builds made from `main`: once a day the newest commit whose checks pass
is tagged `beta/vX.Y.Z-beta.N`, where X.Y.Z is the next release. They are off unless you opt in, and a PC that
did not is never offered one. To opt in, write `beta` to the `update-channel` file in the state dir
(`~/.config/ovis/update-channel`, or `OVIS_STATE_DIR`'s), or set `OVIS_UPDATE_CHANNEL=beta`. The
next check, within 5 minutes, offers the newest beta, and it installs like a release. To leave,
remove the file or write `stable`: nothing is downgraded, and the PC waits for the next release.

### Updating herdr

herdr itself is updated from **Settings → About → Update herdr**. herdr refuses `herdr update` typed into one of its panes ("run `herdr update` outside herdr"), and every terminal in the app is a pane, so the server runs it instead, for the herdr on the PC the app runs on:

- It installs the newest herdr and moves the running panes onto it with a live handoff. Panes and agents keep running, and open terminals reconnect.
- If a newer herdr was already installed from a shell, the running server is still the old one: Settings says so, and the button only moves the panes.
- What herdr printed is shown under the button. A herdr installed with Homebrew, mise or Nix is updated with that tool, and herdr's message names the command.

This is for Linux and macOS. On Windows, and for a remote PC, update herdr on that PC.

## Anonymous usage counts

The app tells its maintainer how many installs there are, which versions they run, which countries the messages come from, which settings people change and keep, and how often the app's buttons and features are used, so that what nobody needs can go. It sends one message when it is first installed and one each time it runs a new version, plus a daily active message and, once that day has ended, a counts message and a settings message, all described below. The first time you open Ovis, a small box says so: **What is sent** opens this page, and **Turn off** turns the counts off in one tap. Nothing is sent or kept before that box has been shown, but the random install ID, made on this PC. The first message waits ten minutes after it, so turning the counts off there stops it. An existing choice to turn counts off stays off.

A message holds the event (`install` or `update`), a random ID made on this PC, the app's version and the version an update replaced, the OS and CPU architecture, how the app is started (by herdr, by `bun run start`, or by `bun run server`), the terminal runtime its server serves (`herdr` or `herdr-core`), and `settings`. That is `null`, but on an Ovis updated from 0.5: there it holds what the screens before 0.6 last told of the choices for appearance, terminal and chat behavior, notifications, language, usage-meter display and the file viewer, with flags in place of custom fonts, shortcuts, key-bar layouts, quick replies and accounts. Account identifiers, paths, addresses, credentials, commands, terminal content, conversations and files are not collected.

The daily active message goes out at most once per UTC day on which the app is opened in a browser, dated with that day even when it goes out later, and again the same day only when a new kind of coding agent shows up or, at most once an hour, when the day's usage below changed. It holds the event (`active`), the day, the random ID, the app's version, the OS and CPU architecture, how the app was installed, the terminal runtime, `harnesses`: the kinds of coding agents running in herdr panes, taken from a fixed list (such as `claude` or `codex`), with any other agent counted as `other`, and `usage`:

- the kinds of screen the app was opened on that day (the desktop app, the iOS or Android app, an installed web app or a browser tab, each on a phone or a computer), in `next_surfaces`; `surfaces` has those that still showed the screens before 0.6, such as a phone app that was not updated;
- how those screens reached this PC (from this PC itself, the local network, Tailscale, Funnel, a device paired through the Ovis relay or another proxy; only those words, never an address or a relay ID);
- three counts: prompt answers sent from the app, pane alerts that reached a device, and pane alerts tapped;
- `agents`: for each kind of agent seen that day, the most of its panes seen at one visit, split into the ones this Ovis server started (`ovis`) and the rest (`other`), and the versions its sessions named, as major.minor only and at most four (only Claude Code, Codex and OpenCode, whose session records say it);
- `answers`: how the day's answers to agents' questions and approvals went, each as a range (1: 1-2 times, 2: 3-9, 3: 10-29, 4: 30 or more): `native` (through the agent's own service, hook or extension, with no keys), `record` (keys for a card read from the agent's session record), `screen` (keys for a card read off the screen), and `terminal` (a wait the agent reported ended with no answer from the app).

An answer or alert counted on a day the app is not opened is never sent. Pane names, paths, terminal content, which pane or agent an answer or alert was for, and the time of day are never part of the active message, and a remote PC's panes aren't included.

Once a UTC day on which the app, or a feature of it that needs no page, was used has ended, a counts message goes out once for that day. It holds the event (`counts`), the day, the random ID, the app's version that day, and what was used that day in a window at most 640 pixels wide (`next_narrow`), in a wider one (`next_wide`) and without any (`host`). `narrow` and `wide` are the same for the screens before 0.6, and `null` where no app shows them any more.

- **On the screens**, nearly every button, link, menu entry, field and shortcut has a name, such as `tab_new` or `file_download`. All of them are written in [`packages/wire/counted.ts`](../packages/wire/counted.ts), and the Ovis server takes no other from a page. A press on one is counted. Of a field it is counted that something was written or chosen in it, never what. What only dismisses a box or a window has no name. From a pane's terminal to its chat or back is counted once under the kind of agent in the pane (from the same fixed list as `harnesses`, or `shell` for a pane with none) and once under how it was asked for. A message, a stop, a changed model, a saved file and a change of the tabs, panes, workspaces and worktrees are counted once they are done.
- **Without a page** (`host`), what agents, programs and the server itself did on this PC is counted, also on a day nobody opened the app: calls through `ovis sdk call`, another SDK program or an MCP tool (never the program's name or what it asked), tasks started, handed over and reported between agents, jobs they ran on another PC, pages agents opened and drove in the browser, connections over the home network's HTTPS and those of devices that may only watch, and the messages of yours that waited in Ovis's queue and how each ended (sent, withdrawn, stuck, or never known).

Each count is sent only as a range (1: 1-2 times, 2: 3-9, 3: 10-29, 4: 30 or more), and what was not used is left out. With them goes a list of what stood on the screen that day (`shown`), by the same names, so that what nobody saw can be told from what nobody used. It also has the kinds of things that were opened or drawn, such as a folder, a PDF or a diagram, never which. Only what is pressed while the switch is on is counted, and nothing of another PC's panes, files or list entries, nor on a device that may only watch. What was typed, which pane, workspace, project, program or address it was, what an agent said, and when in the day something was pressed are never part of it. The exact numbers stay on this PC; the message goes once, after the day has ended. It carries no country, and the receiver keeps none with it; the same day's active message, which does carry one, can be matched to it by the random ID and the day.

The settings message says which settings were changed, and whether each was only tried, was given up, is new or was kept. It goes out once for the last UTC day on which the app was used, after that day has ended, and holds the event (`settings`), the day, the random ID, the app's version that day, and one part for phones and tablets (`phone`) and one for computers (`computer`), or `null` for the one Ovis was not opened on in the last 30 days. Each part holds:

- `states`: each setting that was changed on such a device, by its name in the app's code, with one of four words. `tried`: changed, and back at its default before Ovis was looked at with it on 3 days. `gave_up`: looked at with it on 3 days or more, and later back at its default. `new`: different from its default, and looked at with it on fewer than 7 days so far. `kept`: the same on 7 days or more. The day of the change counts. A setting that was never changed is not in the message, and a change undone within a minute isn't one;
- `values`: for a setting whose choices are a fixed set of words or ranges in the app's code (which theme, which language, a larger or a smaller font), the one now chosen, or the last one chosen where the setting went back to its default. A setting that holds text of yours (a font, a command, a shortcut, quick replies, a color, names of agents and tabs) is only ever named as changed, or not mentioned at all;
- `before`: the settings that were already changed when the app began to count them;
- `opened`: on how many days Ovis was looked at on such a device since then: fewer than 3, 3 to 6, or 7 or more;
- `list`: which list of settings that version of the app counts, a number.

The settings counted are listed in [`packages/wire/counted.ts`](../packages/wire/counted.ts) (each device's own) and [`apps/host/services/telemetry-settings.ts`](../apps/host/services/telemetry-settings.ts) (those all devices share). To tell these states apart, the Ovis server keeps a small record on this PC, beside the random ID: for each browser or phone, under a random key that device makes for it, the settings it changed and the number of days they were used. That key, the number of devices and the exact numbers of days are never sent, and neither is the day or time of a change.

The receiver ([`apps/telemetry/`](../apps/telemetry/README.md)) keeps the event fields, the day and the country the message came from (two letters, such as `KR`, worked out by its host from the connection), and never stores your IP address or anything finer than the country. The random install ID can link the messages of an installation; it does not guarantee anonymity.

**Settings → About → Anonymous usage counts** shows the next message exactly as it would be sent under **What is sent**, with today's counts and the settings message so far, and its switch turns the counts off for this PC. Turning them off deletes everything not sent yet, and the record of changed settings with it. Turned on again, nothing captured before is sent. `OVIS_TELEMETRY=0` or `DO_NOT_TRACK=1` in the server's environment turns them off whatever the switch says, and like the switch deletes what was not sent yet, and they are always off in CI. A remote PC's bridge sends nothing.

## Keyboard shortcuts

`Mod` is **⌘** on Apple platforms and **Ctrl** elsewhere. Global app shortcuts add Shift, so the terminal keeps its own Ctrl keys. These are the defaults:

| Shortcut | Action |
| --- | --- |
| `Mod+Shift+K` | **Search Ovis**, atop the sidebar (**Command palette** in Settings → Shortcuts) |
| `Mod+Shift+J` | Switch Chat / Terminal |
| `Mod+Shift+E` | Focus the current pane's message box, terminal input line or terminal |
| `Mod+Shift+PageUp` / `PageDown` | Scroll the current pane up / down, retaining one line |
| `Mod+Shift+B` | Toggle sidebar |
| `Mod+Shift+O` | New workspace (`Mod+Shift+N` too, in the installed app: a Chrome tab keeps `Ctrl+Shift+N` for an incognito window) |
| `Mod+Shift+↑` / `↓` | Previous / next pane |
| `Mod+Shift+[` / `]` | Previous / next tab (on a Mac a browser tab keeps `⌘⇧[` / `]` for its own tabs, and the installed app's page gets them) |
| `Mod+Shift+,` | Settings (`⌘,` too, in the Mac app: a browser tab keeps `⌘,` for its own settings) |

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
(hidden in Settings, or folded) they follow pinned
agents first and then herdr's order. While you keep stepping, a finished agent that turns idle
keeps its place in the tour until you pick another row or change the list's sort or grouping.

**Settings → Shortcuts → Use herdr's prefix keys** (off by default) brings herdr's own prefix
keys to the app: it reads `[keys]` in herdr's `config.toml` on the PC serving the page, and after
herdr's prefix (`ctrl+b` unless the config sets another), a key herdr binds to a tab, split, zoom,
workspace, sidebar, settings or picker action runs the same action here. The Settings row lists
what it read; every other binding stays herdr's, and a key with no action behind it goes to the pane
as typed, so the prefix pressed twice sends it.

On a phone, use the header, the tab's ⋯ and the More menu for app actions. On one with little height, a workspace's only
tab takes no row: More has **New tab** and that tab's menu then. The terminal key bar is configured under
**Settings → Terminal**. Plain PageUp/PageDown scroll the chat transcript, even while its message
box is focused; in the terminal they belong to the running program. For an iPad keyboard without
PageUp/PageDown, assign letters to **Scroll pane up** and **Scroll pane down**.

On a desktop, Enter sends and Shift+Enter adds a line. On a touch screen, Return adds a line and the Send button sends the message, unless you turn off Settings → Appearance → More settings → Composer → Return inserts a new line, which makes Return send. On a desktop, turning off Enter sends switches sending to Mod+Enter. On a touch screen with a hardware keyboard, Mod+Enter sends while Return inserts a new line is on. This choice is saved per device.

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
    R[Their own Ovis + herdr]
  end
  B <-- HTTP / WebSocket --> S
  S <-- socket API and terminal attach --> H
  H --- A
  A -. writes .-> T
  S -. reads .-> T
  S <-- HTTPS / WebSocket, or SSH --> R
```

A React client talks to a Bun HTTP/WebSocket server.

- **Status:** the server reads workspaces and agent status from herdr's Unix socket.
- **Terminal:** it streams the real `herdr terminal attach` output through the Rust PTY host (`crates/pty-sidecar`) on Linux and macOS; where it cannot run, panes are mirrored. Browsers watching one pane share one attach, with a bounded replay and backpressure.
- **Chat:** it reads the agents' own session files, and sending types into the same live pane.
- **Relay (optional):** while it's on, the server also keeps a WebSocket open to the [Ovis relay](relay.md), and a paired phone's requests come in through it, end-to-end encrypted, to the same handlers as a browser's.

herdr owns the processes and the scrollback.

With `OVIS_RUNTIME=herdr-core`, the server answers herdr's socket API itself from herdr-core
(`apps/host/herdr-core/` uses the socket transport in `packages/hc/`), through one `hc connect`, and streams the live terminals over that same
connection.

## FAQ

<details>
<summary><b>Does it replace herdr's own TUI?</b></summary>

No. Both attach to the same terminals at the same time. Use the TUI at your desk and the web app anywhere else. Nothing needs to be stopped or handed over.
</details>

<details>
<summary><b>Do I need Tailscale?</b></summary>

No, but a phone needs two things Tailscale gives at once: a way to reach the PC from outside your network, and HTTPS, which installing the app and push alerts both require. Without it:

- **The Ovis relay**, built in and off by default: turn it on under **Settings → PCs & devices** and scan its QR code, signing in on the PC and the phone first where it asks for that. The phone needs nothing else, and what passes through the relay is end-to-end encrypted ([Through the Ovis relay](#through-the-ovis-relay)).
- **An SSH tunnel from the phone** (Termux, Blink): `ssh -L 7317:127.0.0.1:7317 <pc>`, then open `http://localhost:7317` on the phone. Browsers treat localhost as secure, so installing and alerts should work while the tunnel is up. The phone still has to reach the PC over SSH.
- **A VPN into your home** (WireGuard, ZeroTier, a router VPN): the LAN address works in the browser, but a plain `http://` address can neither install the app nor receive alerts.
- **A reverse proxy with a real certificate** on a domain you own, with a token set and the proxy sending `X-Forwarded-For`: [Behind a reverse proxy](#behind-a-reverse-proxy) has Caddy, nginx and Cloudflare Tunnel examples to copy. This exposes the server to the internet, so read [Access and safety](#access-and-safety) first.
</details>

<details>
<summary><b>Does my code or conversation leave my machine?</b></summary>

Session files stay on the PC running each agent, and their contents are sent to browsers connected to the app. Signing in to the account service is optional (see [Through an account](#through-an-account)), and the relay is off unless you turn it on. The agents' own connections to model providers depend on their configuration.

Optional features can send data off the PC:
- [Subscription usage](#subscription-usage), when enabled, sends each provider's credentials to that provider's usage endpoint.
- Updates fetch releases over the network; the panes of a PC added by its address are reached at that address, and those of one added over SSH through that connection.
- Enabled push alerts go through the browser vendor's push service as encrypted notifications.
- The [Ovis relay](#through-the-ovis-relay), while it's on, carries everything between a paired phone and this PC through `relay.ovis.sh`, end-to-end encrypted: the relay sees connection addresses, timing and sizes, down to the timing of keystrokes, but none of the content. The app on the phone comes from `app.ovis.sh`, which itself sees only requests for the app's files, whose path names the PC. You have to trust whoever serves that app, since it's the code that holds the phone's key and shows you the PC ([trust model](relay.md#trust-model)).

See [Access and safety](#access-and-safety) for who can connect to the app.
</details>

<details>
<summary><b>An agent is missing from the chat, or shows only terminal text.</b></summary>

Full chat history needs the agent's own session file. Check that the agent runs in a herdr pane on this PC (or on an added PC) and has already written its first message. Agents without a native reader always get the terminal-text view, and the Terminal view always works.

You can switch to **Chat** without setting up a Codex status line or entering a session ID.
If Ovis cannot identify the saved conversation, Chat shows the text of the pane's terminal, and a line above it says why.
This view can miss older messages, formatting, and tool output. Choose **See the terminal** in that line to check the active conversation before sending.
Chat switches back to the saved conversation automatically when Ovis can identify it.

Codex chooses its own background server by default. Several panes can share it. **Earlier sessions** keeps the original `codex resume` command.

On Linux and macOS, Chat can preview a reply from the local Codex server while you watch a conversation.
Ovis checks that the thread is already loaded and active. It leaves approvals and remote control with Codex.
If the server can't supply a complete preview, Chat can show the visible reply above the terminal's input box.
The preview can lose formatting or stop growing at 16 KiB. The saved answer replaces it in Chat.
If the selected thread becomes unclear, Ovis stops the server preview.

On Linux and macOS, Ovis adds `thread-id` to the built-in status line the first time you launch or resume local Codex through Ovis. When several panes share a Codex server, Chat uses the configured ID to open the active main thread directly, even if the messages are identical or have scrolled away. While something hides the ID, such as a question or a list in the terminal, Chat stays in the conversation it showed. Once the ID names another thread, Chat leaves that conversation, and shows terminal text until it can verify the new thread. Anyone who can see the terminal can see the ID, including in Codex sessions outside Ovis.

You can remove the ID in `/statusline`. Ovis respects that choice. It also leaves a disabled status line or a custom provider alone. For a shorter marker, you can [choose the Ovis Chat status line](sdk-sessions.md#identify-a-local-codex-conversation).

On Windows, Ovis finds the conversation by the file the pane's own Codex holds open. When panes share Codex's app-server daemon, that one process holds every file, so two panes of one folder need `thread-id` in `/statusline`.

On local herdr-core, you can [enable a private Codex app server](#configuration) for new launches. Restart the Ovis host after changing the setting. Existing panes keep their original backend. A private server gives Chat direct access to turns and approvals but disables Codex's own `/rc` in that pane.
</details>

<details>
<summary><b>The colors look too dark, or the light theme looks dark, in Samsung Internet.</b></summary>

Samsung Internet has a forced dark mode that repaints every page, including one that brings its own light and dark themes, as this app does. A light theme comes out dark, and a dark one is darkened a second time: similar shades run together, and the bars of the plan meters can look empty. Turn off **Force dark mode for web content** in Samsung Internet's settings, or open the app in Chrome.
</details>
