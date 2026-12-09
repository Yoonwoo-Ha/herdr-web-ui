# Ovis for the desktop (Electron)

A desktop app that carries everything Ovis needs: the Ovis server, [herdr-core](https://github.com/herdrdev/herdr-core)
(`hc`, which runs the terminals) and Bun (which runs the server). Nothing else has to be installed:
no herdr, no plugin, no Bun on the PATH. Linux, macOS and Windows (x64).

The app runs its own hc core (`HC_SESSION=ovis`) and starts the same Ovis server the installer runs,
on `127.0.0.1` with its own state folder (`<user data>/server`). Quitting the app leaves hc, its
terminals and their agents running. The logs are in `<user data>/logs/ovis.log`.

`<user data>` is Electron's: `~/.config/Ovis` on Linux, `~/Library/Application Support/Ovis` on macOS,
`%APPDATA%\Ovis` on Windows.

- **Permissions**: only the microphone (never the camera), the clipboard, notifications and full
  screen are granted, and only to the server's own pages.
- **Browser for links** (Settings → Chat → Files; the system default unless one is chosen): a web link the
  page opens (`kind` link in `src/lib/externalLink.ts`, through the `ovisBrowsers` bridge) opens in
  the browser chosen there; sign-ins, Ovis pages and mailto stay with the default browser.
  `src/browsers.ts` lists the browsers: Linux's `.desktop` files that take https, Windows'
  `StartMenuInternet` clients, the apps a Mac's LaunchServices opens https with, and agent-browser
  when its program is on the PC (headed, in a session `ovis-links` of its own). A page names one by
  its id, and only the server's own page (its main frame, by its real origin) may ask; the program
  runs without a shell, the address as one argument. A registration that names a shell or another
  interpreter, or puts the address inside a larger or quoted argument, is not offered. When the chosen browser
  is gone or fails at once, the default browser opens the link and a notification says so. The
  choice is kept in `<user data>/link-browser.json`.
- **Links to a pane**: another program on the PC shows a pane in the window with an `ovis://open`
  link: `ws` (the workspace's id or slug), `pane`, and optionally `view` (`terminal` or `chat`) and
  `machine` (another PC). A link starts the app when it is not running. It never sends the window to
  another address, a file, a dialog or Settings.

  ```sh
  open "ovis://open?ws=3&pane=t3&view=terminal"                      # macOS
  xdg-open "ovis://open?ws=3&pane=t3&view=terminal"                  # Linux (.deb; an AppImage: ./Ovis-linux-x64.AppImage "ovis://open?…")
  start "" "ovis://open?ws=3&pane=t3&view=terminal"                  # Windows (cmd)
  ```

  On Windows the app registers the scheme for the user when it starts, so a link works only after
  the app has started once. An install whose folder was deleted without its uninstaller can leave
  its registration behind, which the app does not take over: delete `HKCU\Software\Classes\ovis`
  and start the app again.

## Removing the app

Removing the app stops its core (`herdr-core server stop` for the `ovis` session), with the
terminals and agents in it. Ovis's own data stays.

- **.deb**: the package's `prerm` (`linux/before-remove.sh`) stops it for the user who removed the
  package with `sudo` or `pkexec`. A removal by root alone (no `SUDO_UID` or `PKEXEC_UID`) or an app
  that ran with its data outside `~/.config/Ovis` leaves it running.
- **AppImage** and **macOS** run nothing as they go. Stop the core first:

  ```sh
  HC_SESSION=ovis ~/.config/Ovis/bin/herdr-core server stop                                # Linux
  HC_SESSION=ovis ~/Library/Application\ Support/Ovis/bin/herdr-core server stop          # macOS
  ```

- **Windows** (Settings > Apps, or `Uninstall Ovis.exe`): stops the core and removes
  `%LOCALAPPDATA%\ovis-desktop-updater`. `%APPDATA%\Ovis` stays. A core started under another
  `HC_SESSION` or from another `--user-data-dir` (the try-it setups below) is not found: stop it by
  hand.

On Windows the installer replaces Ovis for Windows (`app/windows`) through
`windows/replace-old-setup.ps1`. It never runs that app's own Remove, and herdr, the Ovis server it
installed and their state stay.

## Updates

electron-updater, from a generic feed (a folder of files over https). A build updates itself only
when it has a feed:

| Setting | When | Effect |
| --- | --- | --- |
| `OVIS_UPDATE_FEED=https://…` | build | electron-builder writes the feed into the app (`app-update.yml`) and `latest*.yml` beside the installers, to upload there |
| `OVIS_UPDATE_URL=https://…` | run | checks that feed instead of the built-in one (a build without a feed stays off) |
| `OVIS_UPDATES=0` | run | no checks |

An AppImage in a folder the user cannot write (under `/opt`, say) does not update itself. A .deb
install installs the new .deb with `apt-get install --no-remove` behind the system's password
prompt (pkexec, or sudo), only from **Restart to Update**. On macOS an update needs a signed app.

## Build

On the OS and CPU the app is for (no cross builds), from this folder:

```sh
bun install
bun test                     # unit tests (no Electron needed)
bun run typecheck
bun run dist                 # stage, bundle, then dist/Ovis-<version>-<arch>.AppImage, or .dmg and .zip,
                             # or dist/Ovis-win-x64.exe (NSIS, per user, unsigned;
                             # installs to %LOCALAPPDATA%\Programs\ovis-desktop)
```

`bun scripts/build.ts stage` downloads herdr-core and Bun for this machine (`scripts/runtimes.ts`
pins their SHA-256; a mismatch stops the build), builds the client and copies the server with its
production packages into `stage/`. `bun run start` then runs the app from `stage/` without
packaging it. Nothing downloaded is committed.

On macOS, run `OVIS_BUILD_STAGING=1 bun run dist` for a staging preview. If you stage and package
separately, set `OVIS_BUILD_STAGING=1` on the `package` step. The packaged app opens the staging
account service and relay. Its default home is `~/.ost` and its profile is `~/.ost/app`.

To try it without touching your own hc core or Ovis state, give it a fresh user data folder and hc
session:

```sh
d=$(mktemp -d)
HC_SESSION=ovis-try XDG_RUNTIME_DIR=$d/run XDG_STATE_HOME=$d/state XDG_CONFIG_HOME=$d/config \
  ./dist/Ovis-*.AppImage --user-data-dir="$d/app"
# afterwards
HC_SESSION=ovis-try XDG_RUNTIME_DIR=$d/run XDG_STATE_HOME=$d/state XDG_CONFIG_HOME=$d/config stage/bin/herdr-core server stop
```

On macOS, `open -n dist/mac-arm64/Ovis.app --args --user-data-dir="$d/app"` with the same `HC_SESSION`.
On Windows (PowerShell), after `dist\Ovis-win-x64.exe` installed it to `%LOCALAPPDATA%\Programs\ovis-desktop`:

```powershell
$d = Join-Path $env:TEMP "ovis-try-$(Get-Random)"
$env:HC_SESSION = 'ovis-try'
& "$env:LOCALAPPDATA\Programs\ovis-desktop\Ovis.exe" --user-data-dir="$d\app"
# afterwards
& "$d\app\bin\herdr-core.exe" server stop
```

## End-to-end checks

`scripts/e2e.ts` checks a built app the way a new user meets it, in a temporary HOME with its own
PATH, hc session and user data folder (on Linux on an Xvfb display of its own; install `xvfb`), so
the PC's own herdr, hc core and Ovis state are never touched:

```sh
bun scripts/e2e.ts dist/Ovis-*.AppImage       # Linux
bun scripts/e2e.ts dist/mac-arm64/Ovis.app    # macOS, from a logged-in desktop session
bun scripts/e2e.ts --update                   # Linux: packages 0.0.1 and 0.0.2 from stage/ and out/,
                                              # then updates the first from a local https feed
bun scripts/e2e.ts --update --from-tray       # the same, restarting from the tray with the line closed
```

Screenshots, the app's output and `results.json` go to `--out` (by default a new temporary folder,
kept); the exit code is 0 when every check passed. A check that fails for a filed bug prints `KNOWN`
with the issue and does not fail the run.

## Licenses

The app ships Ovis's own `LICENSE` and `THIRD_PARTY_NOTICES.md` in `resources/ovis/`,
herdr-core's and Bun's license files in `resources/ovis/licenses/`, Electron's and
Chromium's as electron-builder adds them, and the bundled npm packages' in
`out/THIRD_PARTY_LICENSES.txt`. [THIRD_PARTY_NOTICES.md](../../THIRD_PARTY_NOTICES.md#ovis-for-the-desktop)
lists them.
