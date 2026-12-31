# The desktop app

A window, a sign in the tray and alerts for the one Ovis of a PC, and the way Ovis comes to a PC without a terminal.
What its user has of it is in [the guide](../../docs/guide.md#the-desktop-app).

Ovis never runs inside the app. The app finds the one that is installed (`apps/cli/setup/places.ts`), by whichever way it
came, starts it where it does not run, and shows its page. Where there is none it sets one up: the app carries the files of
a release, and that release's own server puts them where `install.sh` and `install.ps1` do, with the same service that starts
it at sign-in (`apps/cli/setup`, `ovis-server setup install`). A file `by-app` beside the release says that the app put it
there: only such an Ovis is brought up to the app's version, and taken off with it (`setup remove`).

| | |
| --- | --- |
| `src/start.ts` | what is shown first: the Ovis of this PC, or what only its owner can answer |
| `src/ovis.ts` | finds, starts and sets up Ovis |
| `src/main.ts` | the windows, the menus and what a page may ask of the app |
| `src/tray.ts` | the sign, and the small window under it, whose page is the client's `tray-window.tsx` |
| `src/preload.ts` | hands a page of Ovis `ovisApp` ([what it is](../../packages/wire/desktop-app.ts)), by which it shows alerts and signs in |
| `renderer/`, `src/start-page.ts` | the app's own page, before there is one of Ovis |

- **Only pages of Ovis** get anything of the app: those of this PC's Ovis and of `app.ovis.sh`, by the origin of their
  frame and not by their address. The microphone (never the camera), the clipboard, alerts and a full screen are all that
  they are allowed. Every other address opens in the system's browser.
- **The small window is there from the start**, hidden. It is what counts the agents that wait and brings the alerts, also
  while the large one is closed. An Ovis from before 0.6 has no page for it, and the app does without.
- **Signing in** opens the system's browser, as a provider may refuse a page inside an app, and comes back to
  `http://127.0.0.1:<port>/callback` (`src/sign-in.ts`).
- **What the app of 0.5 left** (`server/` in the app's folder) is handed on as the state of this PC's Ovis, where it stands
  (`apps/cli/setup/former.ts`).

The app keeps its own few things in Electron's folder for it: `~/.config/Ovis`, `~/Library/Application Support/Ovis` or
`%APPDATA%\Ovis`, with its log in `logs/app.log`.

## Build and try

On a machine of the system it is for, from this folder:

```sh
bun scripts/build.ts dist      # the installers, in dist/
bun scripts/build.ts stage     # once, for a run from the sources: an Ovis of this checkout to carry
bun run start                  # a run from the sources
```

A build of your own carries an Ovis of this checkout, signed by a key that is made for it, and looks for no updates. **It
finds, opens and sets up Ovis for whoever runs it.** To leave your own alone, run it with another `HOME`, a
`--user-data-dir` in that home (a Mac goes by the user and not by `HOME`) and `PORT=<free port>` in its `.config/ovis/env`:
in a borrowed home nothing is told to systemd or launchd, whose service has one name for each user.

`scripts/e2e.ts` tries a built app as its user does, on a machine that is made for that:
[desktop-check.yml](../../.github/workflows/desktop-check.yml) runs it on each system for a pull request that changes the
app, and [desktop.yml](../../.github/workflows/desktop.yml) for every release before that is published (`scripts/trial.sh`).

## Updates and signing

A release's build gets `OVIS_UPDATE_FEED`, where the app then looks for a newer one of itself, and the files of the release
(`OVIS_RELEASE_FILES`). Nothing in the app but Electron is a program, so nothing else needs a signature of its own: the
Ovis that it carries is held to the release's signature as it is set up. A Mac build is signed and notarized
(`scripts/notarize-dmg.mjs`), or the release fails; Windows: [code signing](../../docs/code-signing.md).

Installed apps take a release in stages (`scripts/feed.ts`, [desktop-rollout.yml](../../.github/workflows/desktop-rollout.yml)).
`OVIS_UPDATES=0` turns the look for updates off, and `OVIS_UPDATE_URL=https://…` has the app look there instead of where it
was built to: so a release is tried before it is out. The trials of CI do that with every build: the app of 0.5 and then this one
find it by themselves and are replaced by it (`scripts/e2e.ts moves` and `updates`). A Mac puts only what the same hand has
signed in the place of an app, so where a build is signed by nobody the trial signs both by a hand of its own.
