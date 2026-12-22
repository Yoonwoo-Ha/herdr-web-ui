# Ovis for the desktop (Electron)

A desktop app that carries everything Ovis needs: the Ovis server, [herdr-core](https://github.com/herdrdev/herdr-core)
(`hc`, which runs the terminals) and Bun (which runs the server). Nothing else has to be installed:
no herdr, no plugin, no Bun on the PATH. Linux, macOS and Windows (x64).

The app runs its terminals on an hc core and starts the same Ovis server the installer runs, on
`127.0.0.1` with its own state folder (`<user data>/server`). Quitting the app leaves hc, its
terminals and their agents running. The logs are in `<user data>/logs/ovis.log`. A start that fails shows its
cause in one sentence with one button that acts on it (`src/startFailure.ts`), its raw words behind Details and in the log.

A new install uses hc's shared session (`default`), the one hc's command line and the Herdr app use,
so their terminals show in the app too. An install from before keeps the app's own session (`ovis`)
until Settings → Runtime → Shared terminals switches it, after a confirm. A switch stops no core:
the app first asks S3's lock whether another Ovis already serves `default` (`ovis-server core-free`)
and changes nothing if one does; the terminals in `ovis` keep running, and Settings says so and
offers the way back to an install that switched (the session it left is kept beside the choice). The choice is saved only once the app serves `default`,
in `<user data>/core-session` (`src/coreSession.ts`); `HC_SESSION` overrides it. On `default` the
app never updates, restarts or stops the core (it may be the user's own), writes nothing into hc's
settings file by itself, and a second Ovis on that core is refused, as on any core.

`<user data>` is Electron's: `~/.config/Ovis` on Linux, `~/Library/Application Support/Ovis` on macOS,
`%APPDATA%\Ovis` on Windows.

- **Permissions**: only the microphone (never the camera), the clipboard, notifications and full
  screen are granted, and only to the server's own pages.
- **Alerts**: the page shows them with `new Notification()` while the window is not the one in use. Electron
  has no push service, and its service worker's `showNotification` resolves and shows nothing. A click brings back a
  hidden or minimised window through the `ovisWindow` bridge and opens the pane.
- **Browser for links** (Settings → Chat → Files; the system default unless one is chosen): a web link the
  page opens (`kind` link in `apps/web/src/lib/externalLink.ts`, through the `ovisBrowsers` bridge) opens in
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

At each launch the app records the hc session it starts its core on in `<userData>/hc-session`
(`default` or `ovis`, as chosen above, unless `HC_SESSION` names another; `packages/hc/app-session.ts`). Removing the app (.deb or
Windows) stops the herdr-core server of that session, with the terminals and agents in it, only
when all of these hold:

- `hc-session` is there, names a session hc takes, and that session is not `default` (the shared
  session is never the app's to stop);
- hc's config (`config.toml`) is known to name no `socket` (one there means the address no longer
  tells the session): it is not there, or every line before its first table is blank, a comment, or
  `<bare key other than socket> = <scalar>` with the scalar whole on that line (a basic or literal
  string, a number, `true` or `false`, maybe followed by a comment). Any other line (an array, an
  inline table, a multiline string, a quoted or dotted key, a value going on to the next line) or a
  file that cannot be read counts as naming one;
- a server listens on exactly that session's own socket, or its pipe on Windows. A stale socket file
  is not a server, and on Windows a listed pipe whose name differs from it only in case means
  nothing is stopped;
- on Linux, exactly one listener is bound there. Every process holding it must serve the session
  by its own environment (`HC_SESSION`, and `HC_SOCKET` or the socket hc derives from it).

On both platforms the uninstaller opens one connection. It checks that the process serving that
connection belongs to the recorded session and sends the stop request over that connection.
It reports success only when the core confirms the stop. It never starts a core. Ovis's own data stays.

- **.deb**: the package's `prerm` (`linux/before-remove.sh`) runs the checks as the user who removed the
  package with `sudo` or `pkexec`. It reads `~/.config/Ovis`, including the socket address the app
  recorded at launch. A removal by root alone skips the stop. Without `runuser` or Python 3, the
  uninstaller leaves the core running and prints instructions for stopping it by hand.
- **Windows** (Settings > Apps, or `Uninstall Ovis.exe`): does it through `windows/stop-ovis-core.ps1`,
  and removes `%LOCALAPPDATA%\ovis-desktop-updater`. `%APPDATA%\Ovis` stays. A core started from
  another `--user-data-dir` (the try-it setups below) is not looked for.
- **AppImage** and **macOS** run nothing as they go: removing the app leaves its core and terminals
  running.

Stopping a core yourself is a separate, deliberate step: first check which core listens on the
session's socket, then run hc's `server stop` with `HC_SOCKET` set to that socket. Without it,
`server stop` addresses whatever an `HC_SOCKET` in your environment or a `socket` in hc's config
names, and `server status` starts a core when none runs.

On Windows the installer replaces Ovis for Windows (`apps/mobile/windows`) through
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
