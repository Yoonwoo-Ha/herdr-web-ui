# Installing Ovis (guide for coding agents)

Follow these steps in order to install Ovis for a user. Run each command and check its output
before moving on. Every step says what success looks like. Stop and ask the user whenever a step says
**Ask**.

Ovis is a browser and phone client for [herdr](https://github.com/herdrdev/herdr). It adds a
web server on port `7317` and never replaces herdr, its sessions or the user's own terminal.

## Rules

- Bind to `127.0.0.1` (the default) unless the user asks for remote access. Anyone who can reach an
  ungated server can type into the user's terminals. Never bind to `0.0.0.0` or a LAN address, or
  put it behind a proxy other people can reach, without a token (`OVIS_TOKEN`). A `tailscale
  serve` address may go without one only when the user confirms every device in their tailnet is
  their own.
- Never print, log or commit the token. Write it only to the config file named below and tell the
  user where it is.
- Do not install herdr or Bun yourself unless the user agrees. Say which one is missing and how to
  install it. Ovis does not use Node, so never install it for Ovis.
- Do not stop or restart the user's herdr server (`herdr server stop`). Restarting Ovis is fine.

## 1. Check prerequisites

```bash
herdr --version      # 0.9.3 or newer, where herdr is installed
herdr status server  # whether the herdr server runs
hc --version         # 0.1.23 or newer, where herdr-core is installed
```

- Supported platforms: Linux x64 and arm64, macOS, Windows x64. Windows uses the [screen mirror](docs/remote-pcs.md#windows-pcs) and has no Rust PTY host. Other platforms (Alpine, 32-bit ARM) have no build.
- herdr missing: on Linux or macOS with no herdr and no earlier Ovis plugin, the installer in step 2
  sets up herdr-core instead and needs no herdr (with the Herdr app, its herdr-core where it answers; the
  Herdr app with no answering herdr-core takes herdr and never makes it download herdr-core). Otherwise, and on Windows unless herdr-core is
  installed and herdr is not, it installs herdr for the user. herdr not running: the installer starts
  it, or the user starts `herdr` in a terminal first. Say which when you **Ask** in step 2.
  herdr: <https://herdr.dev>.
- Bun, Node, a compiler and Python are not needed. Windows needs Git for Windows.

## 2. Install

<a id="2-choose-the-install-method"></a>**Ask** the user first. On Linux or macOS:

```bash
curl -fsSL https://ovis.sh/install.sh | sh
```

Where herdr or an earlier Ovis plugin is on the PC, or the Herdr app is with no herdr-core answering, it installs
herdr where it is missing, for the user only (no sudo), and the release's signed,
compiled server into `~/.local/share/ovis`, with no Bun or Node (a source install, below, installs
Bun). It links that server into herdr (a small plugin folder, `~/.local/share/ovis/plugin`, under the
id `devswha.ovis`), so Ovis starts with herdr, and starts it now when herdr runs. When Tailscale runs
on the PC, it serves the app to the tailnet (`tailscale serve`) and prints the address as a QR code.
That changes the user's Tailscale configuration, so it needs the same **Ask** as step 5.

Where herdr is not running, the installer starts herdr's server headless, and the app with it, and sets up what
starts herdr again: on a Linux PC used without a desktop, the user service `ovis-herdr`
(`systemctl --user`), only where lingering is on or can be turned on without a password; on a Mac, the
`sh.ovis.herdr-server` LaunchAgent. Elsewhere it starts herdr once. That is a service and possibly
lingering for the user's account: say so when you **Ask**, and pass `--no-service`
(`OVIS_NO_SERVICE=1`) if the user does not want them. A herdr that runs is left as it is, and nothing
it sets up stops herdr. It ends by saying what runs and what starts it again, `ovis status` to see it
and `ovis stop` to stop it.

On a first install it may ask at a terminal about a GitHub star: do not answer the question, and do
not star the repository for the user. `sh -s -- --help` lists the options; `OVIS_REF`,
`OVIS_FROM_SOURCE=1` and `OVIS_RELEASES_URL` change what it installs ([one rule](#binary-or-source)).

On a Linux or macOS PC with no trace of herdr (no herdr file, config or socket) and no earlier Ovis
plugin, the installer installs no herdr and links nothing into it. It takes the herdr-core (`hc`, the
core the Herdr desktop app runs on) already there, or, with no Herdr app, installs herdr-core 0.1.23 into
`~/.local/bin` (checked against a pinned SHA-256, no sudo): Ovis runs on herdr-core, started at login by
a user service (`ovis.service` with `systemctl --user` on Linux, the `sh.ovis.server` LaunchAgent on
macOS), or started once and no service with `--no-service`. The installer starts Ovis once itself before
it sets up that service; on supported releases (0.5.17 and later) that start has the server save
herdr-core as **Settings → Runtime**'s choice (`runtime-<port>.json` in its own state folder, for the port
it serves on), which Settings changes. It writes no `OVIS_RUNTIME` there and leaves one an earlier install
wrote as it is (that one decides, and Settings cannot change it while it is there). With an earlier
release it writes `OVIS_RUNTIME=herdr-core`, as before. The traces are the fresh-install rule: a PC an
earlier install set up on herdr-core stays on it when herdr shows up later. `OVIS_RUNTIME=herdr` or
`OVIS_RUNTIME=herdr-core` before `sh` picks the runtime for this install instead.
Where herdr already runs Ovis, it adds no second one and says how to switch that one to herdr-core.

On Windows x64, use `irm https://ovis.sh/install.ps1 | iex` in PowerShell. It requires Git for
Windows, installs a missing herdr for the user (no Node or WSL, and Bun only for a source install),
installs the compiled server into `%LOCALAPPDATA%\ovis` and links it into herdr, which starts it when
herdr runs. Phone access stays optional: use the **Phone setup** action. Where herdr is installed, it
links Ovis into herdr, even where herdr-core is installed; **Settings → Runtime** then switches to the
Herdr app's terminals. On a PC with herdr-core and no herdr, or with `OVIS_RUNTIME=herdr-core`, it
installs no herdr and links nothing into it, and Ovis starts at every sign-in on herdr-core. To update a
Windows install, run the installer again.

Where herdr is not running, the Windows installer starts herdr's server with no window, and the app
with it, in the user's signed-in desktop, and sets herdr to start at the user's sign-in (shown in Task
Manager's Startup apps). It installs no Windows service, leaves no task behind and asks for no
administrator. Signing out of Windows ends that herdr with every terminal in it (lock the PC instead).
Run over SSH with nobody of the account signed in at the PC, it starts nothing unless given
`-Headless` (`OVIS_HEADLESS=1`): herdr then runs without a desktop until the PC restarts, where
programs in its terminals cannot use the desktop and some Codex commands fail, so ask the user first.
`-NoService` (`OVIS_NO_SERVICE=1`) starts herdr once and sets up no sign-in start: say so when you
**Ask**, and pass `-NoService` if the user does not want one. `irm | iex` passes no arguments: give
them as `& ([scriptblock]::Create((irm https://ovis.sh/install.ps1))) -NoService`, or as the variables.
`-Help` lists the options.

<a id="binary-or-source"></a>**Binary or source.** Ovis builds from source instead (`bun install`, `bun run build`,
and `apps/cli/plugin.ts` run by Bun) with `OVIS_FROM_SOURCE=1`, for a release with no `ovis-server.json`
(up to v0.5.3), and for a checkout whose host, CLI or shared sources do not match the trees the signed manifest
names (a branch, or `main` between releases). A manifest that fails its signature, version, size or
SHA-256 check fails the install, and so do a server error and a network failure. When `install.sh`'s
manifest probe gets an HTTP error, it reads the release as one from before the compiled server: it
builds that tag from source, or, where a compiled server is already installed, leaves Ovis as it is and
exits 0.

### Start, stop and settings

- Success: the installer exits 0 and ends by saying what runs and what starts it again. `ovis status`
  (`~/.local/bin/ovis`; Windows `& "$env:LOCALAPPDATA\ovis\cmd\ovis.cmd" status`) says `running`, and
  on herdr, `herdr plugin list` shows `devswha.ovis`. Check it with step 4.
- herdr starts Ovis with itself. To start or stop it now:

  ```bash
  herdr plugin action invoke devswha.ovis.start
  herdr plugin action invoke devswha.ovis.stop
  ```

  On Windows, the IDs are `devswha.ovis.start-windows` and `devswha.ovis.stop-windows`. The menu titles
  are the same on every platform. The command only queues the action and prints herdr's JSON
  acknowledgement; the action's own output (`Ovis listening at http://127.0.0.1:7317`, and possibly
  `no token set: ...`, expected for a local-only install) goes to herdr's plugin log
  (`herdr plugin log list`).
- Settings do **not** come from the user's shell. They go in an `env` file (no dot) of `KEY=value`
  lines, in the folder `herdr plugin config-dir devswha.ovis` prints (on herdr-core,
  `~/.config/ovis/env`). A `.env` there is read too, and wins where both set a key. `ovis status`
  names the files it read. After editing, stop and start Ovis.

### Add the PC to an account

To add the PC to the user's Ovis account in the same run, with no terminal, pass the account's id
(the user reads it from `ovis status` on a PC already in the account, or **Settings → PCs & devices → Manage account**).
Never guess the id, and do not sign in for the user. The run waits up to 10 minutes for the user, and
the sign-in address and code it prints are needed while it waits, so start it in the background with
its output in a file:

```bash
nohup sh -c 'curl -fsSL https://ovis.sh/install.sh | sh -s -- --add --account <id>; echo "install-exit=$?"' >"$HOME/ovis-install.log" 2>&1 </dev/null &
```

```powershell
$env:OVIS_ADD_ACCOUNT = '<id>'
Start-Process powershell -WindowStyle Hidden -RedirectStandardOutput "$HOME\ovis-install.log" -RedirectStandardError "$HOME\ovis-install.err" -ArgumentList '-NoProfile -Command try { irm https://ovis.sh/install.ps1 | iex; Write-Output install-exit=0 } catch { Write-Output $_; Write-Output install-exit=1 }'
```

(One string for `-ArgumentList`, with no double quotes in it: Windows PowerShell joins a list unquoted, and the
command line would lose them.)

Then follow step 3 of the [ovis-setup skill](skills/ovis-setup/SKILL.md#steps): give the user the
sign-in address and code as soon as the log shows them, read it until it ends with `install-exit=<n>`,
and check the PC with `ovis status --json`.

## 3. From a source checkout (developers)

A checkout is for developing Ovis, not for a user's install. It needs Bun 1.5 or newer and git.

```bash
git clone https://github.com/ovis-sh/ovis.git
cd ovis
bun install
bun run start
```

`bun run start` runs in the foreground. Start it in a separate herdr pane, or under the user's
service manager, so it keeps running. Settings are environment variables on that command.
`bun run server` and `bun run dev` are development commands and do not update themselves.

A checkout has no Rust PTY host until one is put in `bin/`: on a release tag,
`bun scripts/pty-sidecar.ts install` fetches that release's, checked; on any branch,
`cargo build --release --manifest-path crates/pty-sidecar/Cargo.toml` builds one. Without one,
terminals are mirrored.

On Linux and macOS, a service manager may start with a smaller `PATH` than an interactive shell.
Use the existing launcher so Bun, Node and agents installed in `~/.local/bin` are discoverable.
For example, a systemd unit's `[Service]` section can use:

```ini
WorkingDirectory=/absolute/path/to/ovis
ExecStart=/bin/sh /absolute/path/to/ovis/scripts/with-bun.sh run start
```

Run the service as the user who installed the agents, with that user's `HOME`.
If an installed agent such as Grok is missing from the new-session picker, check the service's
`PATH`: the picker hides agents the server cannot find. Restart the web UI after changing the
service configuration.

## 4. Verify

```bash
curl -s http://127.0.0.1:7317/api/health
```

Look for `"ok":true` and the running server's `herdr` object, for example
`{"ok":true,"herdr":{"version":"0.9.3","protocol":22},"auth":{"required":false,...},...}`.

Check `herdr.version` before reporting success. When `herdr.runtime` is `"herdr-core"`, require
herdr-core 0.1.23 or newer. Otherwise require herdr 0.9.3 or newer. The command on disk may be
newer than the running server. If the server is older, leave it running and ask the user to
update the runtime and restart it when their sessions can be interrupted. Then check again.

- Connection refused: the server is not running. Run `ovis status`. What herdr's actions said is
  listed by `herdr plugin log list`; the server's own log is `server.log` in the state directory herdr
  gives Ovis. Port `7317` in use: set `PORT` (see the [user guide](docs/guide.md#configuration)) and restart.
- An error mentioning the herdr socket: herdr is not running, or it uses a named session. For a
  named session, set `HERDR_SOCKET=~/.config/herdr/sessions/<name>/herdr.sock`. Ovis started by
  herdr follows herdr's session automatically (herdr passes it `HERDR_SOCKET_PATH`); a `HERDR_SOCKET`
  in its settings file overrides that.

Tell the user to open <http://127.0.0.1:7317>.

## 5. Optional: phone or remote access

**Ask** the user first. This exposes their terminals over the network. Then serve it over HTTPS.
Without HTTPS, a phone can view the app but cannot install it or receive alerts. With Tailscale:

```bash
tailscale serve --bg --https=443 http://127.0.0.1:7317
```

Or run the installer again, which installs nothing when the app is there, or `ovis phone`
(`bun apps/cli/plugin.ts phone` in a source checkout): it runs that command on the first
free HTTPS port (only on `OVIS_TAILSCALE_HTTPS_PORT` when the user set one, for a user who
keeps 443 for something else) when Tailscale runs and does not serve the app yet, says how to undo it, and prints the
address as a QR code. **Settings → PCs & devices** in the app shows this step's state: the address that already works as a QR
code, or the exact command still to run. Who gets in:

- The user's own Tailscale devices get in as the user: `tailscale serve` states the login, and the
  server compares it with this PC's. Nothing to configure. Other people's logins are refused, and
  tagged devices (no person's login) need pairing. If the user's own phone is asked to pair anyway,
  `OVIS_TAILSCALE_SERVE_ONLY=1` lets it in without a code on a tailnet one login owns
  ([Access and safety](docs/guide.md#access-and-safety)).
- Any other device (someone else's, or a LAN or public address) is paired: **Settings → PCs & devices**
  on the PC shows a six-digit code and a QR code; the device enters it once. On a headless PC with
  no browser, run `ovis pair` (`bun apps/cli/plugin.ts pair` in a source checkout). This prints the
  code in the terminal. Do this with the user present; never read a code aloud into
  a log.
- A token (`OVIS_TOKEN`) is for scripts and proxies. Only when the user asks for one, create it
  without printing it. For the install from step 2 on herdr (on herdr-core, the file is
  `~/.config/ovis/env`):

   ```bash
   CONFIG_ENV="$(herdr plugin config-dir devswha.ovis)/env"
   touch "$CONFIG_ENV" && chmod 600 "$CONFIG_ENV"
   printf 'OVIS_TOKEN=%s\n' "$(openssl rand -hex 32)" >> "$CONFIG_ENV"
   ```

   For a source install, write the same line to a file only the user can read (for example
   `~/.config/ovis/token.env`, mode `600`) and start with
   `env $(cat ~/.config/ovis/token.env) bun run start`. Restart Ovis either way.

Tell the user the HTTPS address. Until a device is paired, and with no token set, a LAN or proxied
address is open to anyone who reaches it; the server warns on startup. A token sent over
plain `http://` is readable by anyone on the network path: prefer HTTPS (Tailscale or a
TLS-terminating proxy) for any address others can reach.

Other PCs over SSH are added in Ovis (Settings → PCs & devices → **Add a connection**), not by an install step here.

The other settings (`HOST`, `PORT`, `HERDR_SOCKET`, `OVIS_STATE_DIR` and the rest) are in the
[user guide](docs/guide.md#configuration). Keep `OVIS_STATE_DIR` (`~/.config/ovis`) across reinstalls:
it holds push keys, device subscriptions and saved PCs.

## Update

- Settings → **About** → **Update and restart** when a new release (`vX.Y.Z`) is out. It works for
  the Linux or macOS install from step 2 and for a source checkout. The new
  version is built separately and the app restarts only if the build and health check pass.
  An install of the compiled server on Linux or macOS downloads the new release's checked binary
  instead of building it. A new version that keeps stopping in its first minutes is replaced by the
  previous one by itself, and Settings says so.
- Windows install of the compiled server: run the installer again (`irm https://ovis.sh/install.ps1 | iex`).
- Source checkout: `git pull` on `main`, then restart `bun run start`. The in-app updater only
  offers published releases (`vX.Y.Z` tags); `main` can be ahead of the latest release.

## Uninstall

Stop Ovis, take it out of herdr, and remove the compiled server:

```bash
# an install from before the rename runs, or is registered, under its old id until the installer moves it
ovis stop || herdr plugin action invoke devswha.ovis.stop || herdr plugin action invoke devswha.herdr-web-ui.stop
herdr plugin uninstall devswha.ovis || herdr plugin uninstall devswha.herdr-web-ui
rm -rf ~/.local/share/ovis/bin ~/.local/share/ovis/releases ~/.local/share/ovis/plugin   # Linux and macOS
```

Where the installer started herdr, also remove its service, without stopping herdr (it may
hold the user's agents), and turn lingering off only where the installer turned it on:

```bash
systemctl --user disable ovis-herdr; rm -f "${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user/ovis-herdr.service"; systemctl --user daemon-reload   # Linux
launchctl disable gui/$(id -u)/sh.ovis.herdr-server; rm -f ~/Library/LaunchAgents/sh.ovis.herdr-server.plist   # macOS
if [ -f ~/.local/share/ovis/lingering ]; then loginctl disable-linger && rm ~/.local/share/ovis/lingering; fi
```

A herdr the service started ends at the user's next logout once lingering is off. Ask before turning
lingering off: something else on the PC may rely on it. `launchctl disable` leaves the label listed as
disabled in launchd's per-user overrides, which is harmless.

An install on herdr-core (no herdr) is not in herdr: stop it and remove its service and checkout.

```bash
ovis stop
systemctl --user disable --now ovis && rm ~/.config/systemd/user/ovis.service   # Linux
launchctl bootout gui/$(id -u)/sh.ovis.server; rm ~/Library/LaunchAgents/sh.ovis.server.plist   # macOS
rm -rf ~/.local/share/ovis/app
```

On Windows the stop action is `devswha.ovis.stop-windows`, the uninstall the same, and the compiled
server is in `%LOCALAPPDATA%\ovis` (`bin`, `releases` and `plugin`). Where the installer set herdr to
start at sign-in, remove that too, and only that (the Ovis app's **Remove**
removes its own); herdr keeps running:

```powershell
$run = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
if ("$((Get-ItemProperty $run -Name Ovis -ErrorAction SilentlyContinue).Ovis)" -like '*\ovis\start-herdr.ps1"') { Remove-ItemProperty $run -Name Ovis }
Remove-Item "$env:LOCALAPPDATA\ovis\start-herdr.ps1" -ErrorAction SilentlyContinue
```

On herdr-core (no herdr), stop Ovis with its own settings and state, and remove its sign-in start (only
the installer's) and its files; `~\.config\ovis` stays (on an install from before the rename, where only
`~\.config\herdr-web-ui` exists, use the `herdr-web-ui` folders below). Where `herdr plugin list` still shows
`devswha.ovis`, the install on herdr shares `%LOCALAPPDATA%\ovis`: remove only `start-ovis.ps1` and `runtime`
there, not the folder.

```powershell
$env:HERDR_PLUGIN_CONFIG_DIR = "$HOME\.config\ovis"; $env:HERDR_PLUGIN_STATE_DIR = "$HOME\.local\state\ovis"
& "$env:LOCALAPPDATA\ovis\bin\ovis-server.exe" plugin stop
$run = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
if ("$((Get-ItemProperty $run -Name 'Ovis on herdr-core' -ErrorAction SilentlyContinue).'Ovis on herdr-core')" -like '*\ovis\start-ovis.ps1"') { Remove-ItemProperty $run -Name 'Ovis on herdr-core' }
Remove-Item -Recurse "$env:LOCALAPPDATA\ovis"
```

None of it touches `~/.config/ovis` (push subscriptions, saved PCs, update builds). Check whether
the settings folder `herdr plugin config-dir devswha.ovis` printed (it holds the token) is still there.
Delete either one only if the user asks.
