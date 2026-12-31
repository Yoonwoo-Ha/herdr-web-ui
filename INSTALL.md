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

- Supported platforms: Linux x64 and arm64, macOS, Windows x64. Windows uses the screen mirror and has no Rust PTY host. Other platforms (Alpine, 32-bit ARM) have no build.
- The standard install needs no build tools. Windows needs Git for Windows.
- Check which runtime and startup settings the user wants. The installer can start a missing
  runtime and arrange automatic startup. See the [runtime selection tests](scripts/install-runtime-default.test.ts)
  for existing installations.

## 2. Install

<a id="2-choose-the-install-method"></a>**Ask** before changing the runtime, login or boot settings,
or Tailscale configuration. On Linux and macOS the installer can enable lingering for the user
and run `tailscale serve` on a connected PC. If the user declines a change, check the installer's
options before proceeding. Never answer a GitHub star prompt for the user.

On Linux or macOS, run as the user who owns the sessions.

```bash
curl -fsSL https://ovis.sh/install.sh | sh
```

Use `sh -s -- --help` after the pipe to see options. Pass `--no-service` to skip automatic startup.
`OVIS_RUNTIME=herdr` or `OVIS_RUNTIME=herdr-core` selects a runtime explicitly.
Leave a running herdr server alone.

On Windows x64, use PowerShell.

```powershell
irm https://ovis.sh/install.ps1 | iex
```

For a noninteractive agent, keep the installer in the background and record its exit:

```powershell
Start-Process powershell -WindowStyle Hidden -RedirectStandardOutput "$HOME\ovis-install.log" -RedirectStandardError "$HOME\ovis-install.err" -ArgumentList '-NoProfile -Command try { irm https://ovis.sh/install.ps1 | iex; Write-Output install-exit=0 } catch { Write-Output $_; Write-Output install-exit=1 }'
```

For options use `& ([scriptblock]::Create((irm https://ovis.sh/install.ps1))) -Help`.
Use `-NoService` to skip startup at sign-in. Signing out can end the terminals, so lock the PC
to leave them running. If nobody is signed in, ask before using `-Headless`. Programs without
a desktop can fail, including some Codex commands.

<a id="binary-or-source"></a>**Binary or source.** The normal installation uses a signed server.
`OVIS_FROM_SOURCE=1`, older releases and development checkouts can require Bun and a source build.
If verification fails, stop and report the error. See [installer coverage](scripts/install-binary.test.ts)
and verify the running version even if the installer exited successfully.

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

Use the [setup skill](skills/ovis-setup/SKILL.md) with the account ID the user supplied.
The user signs in and confirms **Add**. If another account is present, stop and ask before changing it.

## 3. From a source checkout (developers)

Follow [the development setup](CONTRIBUTING.md#set-up) to install dependencies and build the PTY host.
`bun run start` runs in the foreground. Use a separate pane or the user's service manager.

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

Other PCs are added in Ovis (Settings → PCs & devices → **Connect**), not by an install step here.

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

Where `~/.local/share/ovis/by-app` stands, the desktop app set Ovis up, and Ovis takes itself off with
`~/.local/share/ovis/bin/ovis-server setup remove`; on Windows it goes with the app (**Settings > Apps**).
Otherwise stop Ovis, take it out of herdr, and remove the compiled server:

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
