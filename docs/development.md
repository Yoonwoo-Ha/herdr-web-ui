# Development

Setup and the checks are in [CONTRIBUTING.md](../CONTRIBUTING.md). This file holds how a release is cut,
the settings made once outside the repository, and the rules for changing a stored format.

## Releasing

On the maintainer's PC, `pr-merge --freeze "X.Y.Z release" <release PR>` holds other merges until the
Release run succeeds (`pr-merge --unfreeze` when the release is put off).

1. Open a release PR that bumps `version` in `package.json` and `herdr-plugin.toml`, runs
   `bun scripts/changelog-fold.ts X.Y.Z [YYYY-MM-DD]`, adds the `by @login` credits, and adds the version
   to [release-summaries.json](../release-summaries.json): the lists `new`, `improved` and `fixed` (an
   empty one left out) in every language of `SUMMARY_LANGUAGES` (`shared/update.ts`), with the same number
   of lines in each, or the tests and the Release run fail. A fragment merged later is moved into the
   version by hand. Do what `scripts/release-guards.ts` asks: raise `REMOTE_BUNDLE_VERSION` in
   `shared/machines.ts`, or deploy the telemetry Worker ([telemetry/README.md](../telemetry/README.md#deploy))
   and commit what `bun scripts/release-guards.ts --worker-deployed` writes. A contract change first runs
   the oldest phone client against it ([The phone app's client](#the-phone-apps-client)).
2. Merge it after CI passes. After a change to the desktop app's macOS packaging, run
   **Actions → Desktop app** from `main` without a tag.
3. If it raised `REMOTE_BUNDLE_VERSION` to N, push the tag `remote-vN` on the merged commit and wait for
   the **Remote PC bundles** workflow to publish it ([remote PCs](remote-pcs.md)).
4. Once main's CI run of the release commit is green, run **Actions → Release → Run workflow** on `main`
   with `X.Y.Z` (`gh workflow run release.yml --ref main -f version=X.Y.Z`). **revalidate** runs the whole
   CI again.

When a job fails:

- Before the tag: run Release again with **revalidate**. A render slowdown that is meant is let through by
  changing the limits in `scripts/render-bench-report.ts`, never by skipping the check.
- After the tag: repair the GitHub release; never move the tag.
- `server-binary-sign`: see [the signing key](#the-server-binarys-signing-key).
- `mac-dmg` or `windows-app`: run **Actions → Mac app** or **Actions → Windows app** for the tag.
- `desktop`: **Re-run failed jobs** on the Release run.
- No Rust PTY host on the release: run **Actions → Attach the Rust PTY host** with its tag.
- The hosted shell was not deployed: see [its deploy](#the-hosted-shells-deploy).

To pause a bad release's desktop rollout, run **Actions → Desktop rollout** with percent `0` (and the
tag, if it is not the latest release yet), then ship the fix as the next patch release. Percent `100`
ends a rollout at once.

Never push a `v*` tag by hand: installed updaters read tags directly. Fix a published version with a new
patch release.

### The server binary's signing key

The secret `OVIS_SERVER_SIGNING_KEY` of the environment `release-signing` (deployment branches: `main`
alone) holds the private key. The public key is `RELEASE_PUBLIC_KEY` in `scripts/server-manifest.ts` and
`install.sh`, and `$releasePublicKey` in `install.ps1`. To set it up again, on Linux or macOS:

1. For a new key only (installs that took a lost key get no further update):
   `bun scripts/build-server.ts keygen <folder>`, then commit the public key it prints in the three places
   above before the next release.
2. Settings → Environments → New environment `release-signing`, deployment branches limited to `main`.
3. `gh secret set OVIS_SERVER_SIGNING_KEY --env release-signing --repo ovis-sh/ovis < <folder>/ovis-server-signing-key.pem`.
4. Keep an offline copy of the key file, then delete it.

### The hosted shell's deploy

The Release run deploys `app.ovis.sh` from the tag. To set it up again:

1. In Cloudflare, create the Pages project `ovis-app` (direct upload, production branch `main`) with the
   custom domain `app.ovis.sh`.
2. Add an API token that may edit Cloudflare Pages, and the account ID, as the secrets
   `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` of the environment `production`, with the maintainer
   as its required reviewer.
3. Keep the account on the Workers Paid plan (the relay needs it), with a billing alert at $20 a month.

Desktop builds are signed once the repository variables `DESKTOP_MAC_SIGN` (with the `MAC_*` secrets) and
`DESKTOP_WIN_SIGN` (with `WIN_CSC_LINK` and `WIN_CSC_KEY_PASSWORD`) are `true`.

## The phone app's client

A store app runs the client of the build it came with, cut from a release tag's `dist-shell.tar.gz`.

- A PC works with every app build at or above `MIN_SUPPORTED_CLIENT_VERSION`
  ([`server/relay/client-floor.ts`](../server/relay/client-floor.ts)); one below shows **Update the app**.
- The HTTP and WebSocket contract changes additively: nothing such a build uses is removed, renamed or
  given another meaning.
- The floor rises, in a PR of its own, only to a client live on both stores for 14 days
  ([`server/relay/store-app-versions.json`](../server/relay/store-app-versions.json) lists them).
- A contract change runs `bun scripts/relay-client-skew-regression.ts [<tag>]` before the release.

## Stored-format changes

A change to the structure of a browser record (an `ovis:` key in `localStorage`) or a state-directory
document (renaming, moving, re-encoding or redefining a field, or adding one to a record an older writer
rewrites whole) keeps these rules:

- **Tabs already open keep their old code**: an old tab's save must not erase the new shape.
- **Migrate passively**: derive the new shape into the reader's own state; never write the reading back.
- **Never write over data too new to read**: keep the bytes and refuse to write that store.
- **Devices fail closed**: a damaged or too-new `devices.json` keeps the gate closed
  ([`server/devices.ts`](../server/devices.ts)).
- **Rollback restores code, not data**: both releases share one state directory, so ship the reading side
  a release before the one that writes the new shape.
