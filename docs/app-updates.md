# App updates

How the server finds and installs its own updates. For using them, see [update usage](guide.md#updates).

## Boundaries

Which process owns an update, by how Ovis was started:

- **Rust launcher** (`crates/ovis-launcher`): plugin `start` runs it first where a verified
  `bin/ovis-launcher` is installed. It asks `apps/host/launch-plan.ts` for the release, state folders and
  environment, starts and health-checks the bridge, restarts it after a crash, and rolls an update
  back when it fails to start. The updater then runs inside the bridge (`apps/host/services/updates/launcher-updates.ts`),
  and the two talk over `apps/host/platform/launcher-channel.ts`. With `OVIS_NATIVE_LAUNCHER=0`, when the
  launcher is missing, or when it exits before the bridge answers its health check, the TypeScript
  launcher below runs instead. A launcher that stays up without the bridge answering in time is a
  failed start, with no fallback.
- **TypeScript launcher** (`bun run start`, and the Rust launcher's fallback): `apps/host/managed.ts`
  runs `apps/host/supervisor.ts`, which owns the bridge process and health-checked rollback.
  `apps/host/services/updates/updater.ts` owns the Git and build commands, source guards, release selection and
  persistence. Only the supervisor runs discovery timers. `bun run server` is unmanaged.
- **Compiled server** that `install.sh` put in place, on Linux and macOS: `apps/host/services/updates/binary-updates.ts`
  downloads a signed release beside the running one and hands it to the launcher. Windows keeps the
  installer, and the herdr plugin's compiled server keeps `herdr plugin update`.
- **Desktop app**: electron-updater (`apps/desktop/src/updates.ts`), not the supervisor.

`apps/host/services/updates/update-api.ts` serves `/api/updates*`, `packages/protocol/update.ts` defines the status contract,
`apps/host/services/updates/release-notes.ts` reads a release's notes, and `apps/web/src/lib/updates.ts` with `UpdateControls.tsx`
draws them in the client.

Invariants:

- The browser cannot choose an executable, directory, remote or revision: an install names the
  offered release, and the bridge refuses any other.
- `/api/updates*` uses the token gate; its POSTs require a custom header and reject cross-site
  browser requests.
- An update never rewrites the source checkout: it builds in a separate folder. A source checkout
  updates only when it is clean and on `main` (or is herdr's plugin checkout), and the target must
  descend from it.
- A failed check or build keeps the serving bridge running, and a candidate that fails its startup
  health check is replaced by the previous build.
  When both the candidate and the previous build fail to start (herdr unavailable, for example), the
  failure stays in the supervisor log and needs normal service recovery.
- Every admitted device reads why an update failed (`UpdateStatus.error`), a watch-only one included. It holds
  only sentences written for it (`apps/host/platform/shown-failure.ts`, `SHOWN_REFUSALS` in
  `apps/host/platform/start-refusal.ts`), which name no path, address or other server. Any other error stays
  in full on the PC's console, and the app says which step failed and where to look.
- Only the launcher (`apps/host/managed.ts`) runs from the source checkout, so a launcher change needs a
  restart from an updated checkout (plugin reinstall or `git pull`).

`apps/host/services/updates/updater.test.ts` and `apps/host/api.contract.test.ts` hold these. `bun scripts/update-browser-qa.ts`
runs a real update in a browser against a private Git remote.
