# Development

Setup, the checks and what a change needs are in [CONTRIBUTING.md](../CONTRIBUTING.md). This file holds
what no code or test in the repository shows: how a release is cut, the settings made once outside
the repository (the signing key, the hosted shell's deploy, the growth snapshot's secrets), and the
rules for changing a stored format.

## Releasing

On the maintainer's PC, where every merge goes through `pr-merge`, a release freezes the other
merges once its PR is open: `pr-merge --freeze "X.Y.Z release" <release PR>`. Only the release PR
merges until the Release run succeeds, which ends the freeze by itself (`pr-merge --unfreeze` when
the release is put off).

1. Open a release PR that bumps `version` in `package.json` and `herdr-plugin.toml`,
   runs `bun scripts/changelog-fold.ts X.Y.Z [YYYY-MM-DD]` (it moves the `Unreleased` notes in
   [CHANGELOG.md](../CHANGELOG.md) and the [changelog.d/](../changelog.d/README.md) fragments under
   the new version, dated today in local time by default, links each fragment's PR and deletes the
   fragments; then add the `by @login` credits; a fragment merged later must be moved into the
   version by hand, since the release workflow refuses while one is left), and tells the release
   in [release-summaries.json](../release-summaries.json) the way a game's patch notes do: under
   the version, for each language in `SUMMARY_LANGUAGES` (`shared/update.ts`: `en`, `ko`, `ja` and `zh`), the lists `new`, `improved` and `fixed` (a list with nothing to say is left out), the same number of
   lines in every language. From 0.5.0 the notes are short: at most five lines in a list, each one
   plain sentence of at most 70 characters in English (about as short in the other languages),
   naming the change most people will notice first. A change that does not make the cut stays in
   the changelog section, so no line joins two changes to fit it in. It is what an install shows
   before and after the update, with the changelog section folded under it, so a line names what
   changes for the people who use the app and leaves out PR numbers and internals. The unit suite and the release workflow fail without every language.
   The GitHub release is written from the same files by `scripts/release-notes.ts`: the
   English lists under New features, Improvements and Bug fixes, then the version's whole
   changelog section folded under **Full changelog**.
   When the release guards (below) say so, the same PR raises `REMOTE_BUNDLE_VERSION` in
   `shared/machines.ts`, and after deploying the telemetry Worker
   ([telemetry/README.md](../telemetry/README.md#deploy)) commits `telemetry/deployed.json` written by
   `bun scripts/release-guards.ts --worker-deployed`.
   A release that changes the HTTP or WebSocket contract in `server/` or `shared/` runs the oldest client the
   phone apps carry against it first ([The phone app's client](#the-phone-apps-client)).
2. Merge it after CI passes.
3. If it raised `REMOTE_BUNDLE_VERSION` to N, push the tag `remote-vN` on the merged commit and wait
   for the **Remote PC bundles** workflow to publish it ([remote PCs](remote-pcs.md)); the Release
   run refuses until its manifest and archives can be downloaded, not only tagged.
4. Run **Actions → Release → Run workflow**, select `main`, and enter `X.Y.Z` without `v`.
   The CLI equivalent is `gh workflow run release.yml --ref main -f version=X.Y.Z`.
   Tick **revalidate** (`-f revalidate=true`) to run the whole CI in the Release run even when
   main's own CI run already passed the commit. Run it once main's CI run of the release commit is
   green and validation takes about four minutes (Fast checks alone); run earlier, it waits for that
   run first.

The workflow validates the commit (reusing main's green CI run when it can,
`.github/workflows/release-validate.yml`) and only then creates the tag and the GitHub release; a
failed validation creates neither. When a Release run stops before the tag, run it again with
**revalidate**. The release carries the Rust PTY host binaries, the signed server binaries
(`bun scripts/build-server.ts verify <dir> --expect-version <X.Y.Z>` checks a downloaded set) and the
desktop apps; one without the PTY hosts gets them from **Actions → Attach the Rust PTY host** with its tag.

Release validation reports same-runner demo rendering times for the candidate and the previous published
Ovis release. The render check vetoes tagging only for a measured slowdown of at least 1.5× and more
than 100 ms in a scene's main latency; an unavailable measurement is reported as inconclusive. A slowdown
that is meant (or a false alarm that keeps coming back) is let through by changing the limits in
`scripts/render-bench-report.ts` in a reviewed pull request, not by skipping the check.

### The server binary's signing key

The private key is the secret `OVIS_SERVER_SIGNING_KEY` of the GitHub environment `release-signing`, whose
deployment branches are `main` alone. Only a workflow run for `main` whose job names that environment can read
it, and only `server-binary-sign` does: it is not a repository secret, and `production` (the deploy jobs'
environment) never holds it. Without the environment or its secret, `server-binary-sign` fails with an error naming
the secret, and `publish`, which needs it, does not run: no tag and no release are made, and nothing is published
unsigned. In a fork the job is skipped, and so is `publish`.

The committed key (`RELEASE_PUBLIC_KEY`, `C8+dOD0g…`) is the public half of the key the owner already made: the
secret holds its private half, and nothing below runs again for it. Only a new key pair (a lost or replaced key) runs
these steps, on a Linux or macOS PC the owner trusts (`keygen` refuses to run on Windows, where a file mode does not
keep the key to its owner), and then also commits the printed public key in `scripts/server-manifest.ts`
(`RELEASE_PUBLIC_KEY`), `install.sh` (`RELEASE_PUBLIC_KEY=`) and `install.ps1` (`$releasePublicKey =`), before a
release: `sign` refuses any other key, and installs that took the old key need a release under it to move on:
1. `bun scripts/build-server.ts keygen <folder>` writes `<folder>/ovis-server-signing-key.pem` (readable by them
   alone) and prints only the public key.
2. Create the environment `release-signing` with deployment branches limited to `main` (Settings → Environments →
   New environment; Deployment branches and tags: Selected branches and tags, add `main`).
3. `gh secret set OVIS_SERVER_SIGNING_KEY --env release-signing --repo ovis-sh/ovis < <folder>/ovis-server-signing-key.pem`
   (the key is read from the file, never typed on a command line).
4. Keep an offline copy, delete the file, and keep the public key: installs and updates check against it. It is
   `RELEASE_PUBLIC_KEY` in `scripts/server-manifest.ts` and the key line of `install.sh` and `install.ps1`. Once a
   release pins it in the binary, replacing the key strands the installs that took it, so losing the private key means
   no further verified update reaches them.

A red `mac-dmg` or `windows-app` job leaves the release published: run **Actions → Mac app** or
**Actions → Windows app** for its tag instead of releasing again. A red `desktop` job
([app/electron](../app/electron/README.md)) holds the desktop files back: **Re-run failed jobs** on the
Release run attaches them. Pull requests build the desktop app on Linux x64 and Windows x64 only, so
after a change to its macOS packaging run **Actions → Desktop app** from `main` without a tag before
releasing. The desktop builds are signed only once the repository variables `DESKTOP_MAC_SIGN` (with the
`MAC_*` secrets of Ovis for Mac) and `DESKTOP_WIN_SIGN` (with `WIN_CSC_LINK` and `WIN_CSC_KEY_PASSWORD`)
are `true`.

Installed desktop apps take a release in stages: its update feeds offer it to a quarter of installs
first, and **Desktop rollout** (`.github/workflows/desktop-rollout.yml`, hourly) offers it to every
install once it is a day old. A fresh download from the release page is not staged. When a release
turns out bad, run **Actions → Desktop rollout** with percent `0` (and its tag, if it is not the latest
release yet): no further install takes it, and the ones that did get the fix as the next patch release
(an installed app never moves back a version). Percent `100` ends a rollout at once, and the schedule
leaves a paused release paused. To change a share again, dispatch a new run rather than re-running one.

Do not push release tags by hand: installed updaters read Git tags directly, so a tag is
visible to them even without a GitHub release. Existing tags cannot be reused; fix a
published version with a new patch release. If publishing fails after a tag was created,
verify that tag's commit and repair its GitHub release rather than moving the tag.

The hosted shell is then built and deployed in three jobs, so the Cloudflare token never shares a
job with the build's dependencies. `shell-build` (no environment, no secrets, no Actions cache
restored) checks out the release tag, fails unless the tag points at the commit this
release published, builds the shell (`bun run build:shell`), fails if `dist-shell/` lacks
`index.html` or `build.json`, and uploads `dist-shell.tar.gz` and `dist-shell.tar.gz.sha256`,
passing the tarball's SHA-256 on as a job output. `shell-deploy`, on a GitHub-hosted runner with
read-only repository access, checks nothing out and runs no repository code: it sets up Bun, checks
the downloaded tarball against that SHA-256, refuses it if it holds a link, a special file, a path
outside it, a `_worker.js`, a `functions/` or a `_routes.json` (Pages would run or route those as
server code next to the token), unpacks it, installs wrangler from this commit's
`.github/deploy-tools/package.json` and `bun.lock` with `bun install --frozen-lockfile
--ignore-scripts`, runs that binary as `wrangler pages deploy dist-shell --project-name ovis-app
--branch main --no-bundle` (the token reaches that step alone), and waits until `https://app.ovis.sh/build.json`
answers 2xx with the tag's commit as its `revision`. The `shell-attach` job, the only one that may
write, then attaches the tarball and its SHA-256 to the release, so anyone can compare what app.ovis.sh
serves with what the tag builds; it runs only after a deploy that did not fail. Nothing else deploys
app.ovis.sh: never from a branch or a developer machine. Until the owner setup below is done the
deploy passes with a notice naming the missing secrets, the tarball is still attached, and app.ovis.sh
stays as it was.

To move the deploy to another wrangler, change the version in `.github/deploy-tools/package.json`,
run `bun install` in that directory and commit both files; the deploy jobs refuse a lockfile that
does not match the manifest.

One-time owner setup for the shell deploy:

1. In Cloudflare, create the Pages project `ovis-app` (direct upload, production branch `main`) and
   give it the custom domain `app.ovis.sh`. Keep its production branch `main`: the shell preview
   deploys to the branch `preview` and stays off app.ovis.sh only while `preview` is not the
   production branch.
2. Create an API token that may edit Cloudflare Pages for that account, and add it with the account
   ID as the secrets `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` of the GitHub environment
   `production` (not repository secrets).
3. Give the `production` environment the maintainer as a required reviewer: every deploy waits for
   an approval on the Release run.
4. Keep the account on the Workers Paid plan (the relay needs it) and set a billing alert at
   $20 a month.

To try the relay from a phone before a release, without Tailscale, deploy main to the Pages preview:
**Actions → Shell preview → Run workflow** on `main`, approve the `production` environment, then open
<https://preview.ovis-app.pages.dev>. The workflow (`.github/workflows/shell-preview.yml`, run by hand
only) has the same two-job split as the release: `shell-build` builds the shell from main without
secrets and fails if `dist-shell/` lacks `index.html` or `build.json`; `shell-deploy` checks the
tarball's SHA-256, deploys it with the locked wrangler and `--branch preview` (never `main`, so
app.ovis.sh keeps the release's build) and waits until the preview's `build.json` names main's commit.
Run the PC's Ovis from the same main with `OVIS_RELAY_APP_URL=https://preview.ovis-app.pages.dev`, so its QR codes open the preview
instead of app.ovis.sh. It uses the same secrets and approval as the release deploy.

Remote-PC runtime bundles are published by a `remote-vN` tag, and an app release requires the bundle
that matches its server (step 3). See [remote PCs](remote-pcs.md).

`scripts/release-guards.ts` fails a release PR (CI's Fast checks) and the Release run when the bundle's
inputs changed since the published `remote-vN` without a raised `REMOTE_BUNDLE_VERSION`, when the raised
one is not published yet (Release only), when `telemetry/worker.ts` or `shared/telemetry.ts` changed
since the deploy recorded in `telemetry/deployed.json` ([telemetry/README.md](../telemetry/README.md#deploy)),
or when the step 1 metadata is incomplete. In CI only the change that bumps the version is checked;
PRs merged before the Release run pass, and the Release run checks the whole tree again.

## The merge queue

`main` requires GitHub's merge queue, set in a branch ruleset named "Merge queue" (Settings, Rules)
beside the classic protection that names the five required checks: squash, at most 5 queued PRs built
at once, groups of 1 to 5 PRs with a 5-minute wait for a group to fill, only PRs whose own queue run
passes are merged, and a check that reports nothing within 90 minutes counts as failed. The workflows
behind the required checks run on `merge_group` (`ci.yml`, `hook-kill-tests.yml`, `pr-title.yml`).
`pr-merge` adds a PR to the queue and waits until GitHub reports it merged. To merge directly again,
disable the ruleset.

## The phone app's client

The store apps carry their own copy of the client:
an app on a phone runs the client of the build it was installed from until the store updates it, whatever
release its PCs run. Store builds are cut from a release tag's verified shell (the release's
`dist-shell.tar.gz` and its SHA-256), never from a branch.

- **A PC keeps working with every app build that is not below the floor.** The floor is
  `MIN_SUPPORTED_CLIENT_VERSION` in [`server/relay/client-floor.ts`](../server/relay/client-floor.ts), sent as
  `min_supported_client` in the relay `WELCOME` (through the relay and on the direct carrier alike). The app's own
  copy below it shows **Update the app** for that PC, with its store's page; a hosted page reloads onto the
  newer hosted copy as before.
- **The HTTP and WebSocket contract in `server/` and `shared/` changes additively**: a route, field, frame or
  feature may be added; one an app build at or above the floor uses is not removed, renamed or given another
  meaning.
- **The floor rises only to a client an app build carries that has been live on both stores for at least
  14 days.** [`server/relay/store-app-versions.json`](../server/relay/store-app-versions.json) lists the builds
  live on each store: version, build, the day it went live and the release whose client it carries (`null` for a
  build that loads the hosted shell). Add a line when a build goes live and keep the older ones;
  `server/relay/client-floor.test.ts` fails a floor raised beyond what it allows. Raise the floor in a PR of its
  own, with a changelog line.
- **A release that changes the contract runs the oldest supported client against itself**:
  `bun scripts/relay-client-skew-regression.ts [<tag>]` builds the shell of the tag (by default the oldest client a
  store build carries at or above the floor; while none carries one, the latest release) and opens this checkout's
  PC through the relay in a browser: it pairs, attaches a terminal, types and reads the output. It is the reverse of
  `relay-e2e-regression.ts --skew`, which runs this client against an older PC. The browser lane runs it on every
  change that reaches it; a checkout without the tag fetches it from the public repository.

### Cross-app paste on a signed iPhone

An in-app copy and paste does not test access to another app's clipboard. On a signed build, copy a known
plain-text note from Notes, then a small image from Photos. Paste the text with the terminal input line both
closed and open; paste the image into the open line. Use a test pane, not a live shell. Check the received text
or attachment, not just whether a prompt appeared.

Repeat with **Paste from Other Apps** set to Ask, Allow and Deny when the setting is available. Record whether
iOS prompted, what choice was made, and whether anything reached the pane. A denied or cancelled read must send
nothing. `UIPasteboard` programmatic reads and a
[system paste control](https://developer.apple.com/documentation/uikit/uipastecontrol) do not have the same
permission flow. An empty result on an unsigned simulator does not establish that the source clipboard was empty
or that a signed phone will show the same prompt.

## GitHub's social preview

GitHub's preview of the repository is a setting of its own: in the
[repository settings](https://github.com/ovis-sh/ovis/settings), **Social preview → Edit → Upload an image**,
then pick [`public/social-preview.png`](../public/social-preview.png) (1280 × 640 PNG, under 1 MB;
[GitHub's instructions](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/customizing-your-repository/customizing-your-repositorys-social-media-preview)).
`bun scripts/generate-brand.ts` makes that file, with the web app's icons, from the artwork in `app/assets/` and
`ovis-site/assets/`.

## Growth snapshot

GitHub shows a repository's traffic (views, clones, referring sites, popular pages) for the last 14
days only. `.github/workflows/growth-snapshot.yml` saves it every Monday, with the stars and the day
each was given (never who gave it), through `scripts/growth-snapshot.ts`. Anyone signed in to
GitHub can download the artifacts of a public repository, so the workflow encrypts the snapshot
before it uploads it, and its log shows totals only.

It needs two repository secrets (Settings → Secrets and variables → Actions); without them the run
says so and ends green:

- `GROWTH_METRICS_TOKEN`: a fine-grained personal access token for ovis-sh/ovis only, with
  the repository permissions **Administration: Read-only** (the traffic endpoints need it) and
  **Metadata: Read-only**. Such a token expires within a year: put the expiry date in the token's
  name. An expired or wrong token turns the run red, and GitHub emails the failure.
- `GROWTH_SNAPSHOT_KEY`: the encryption password, for example from `openssl rand -base64 32`.
  Keep a copy outside GitHub: without it the artifacts cannot be read.

Artifacts are kept 90 days. To read one:

```sh
gh run download <run-id> -R ovis-sh/ovis -n growth-snapshot-<run-id>
GROWTH_SNAPSHOT_KEY=… openssl enc -d -aes-256-cbc -pbkdf2 -pass env:GROWTH_SNAPSHOT_KEY -in growth.tar.gz.enc | tar xzf -
```

which gives `growth/snapshot-<day>.json` and `growth/stars-by-day.csv`. The same script runs
locally from the repository root with your own `gh` sign-in:
`bun scripts/growth-snapshot.ts --out <dir>`. Installs and
daily actives by country come from the telemetry database instead:
run `bunx wrangler login` from `telemetry/` once, then
`bun scripts/telemetry-report.ts --out <file.md>` from the repository root
([telemetry/README.md](../telemetry/README.md#reading-the-counts)).

## Agent CLI versions

Ovis reads an agent as data only on the versions it was measured on: its approval hook's
(`supports` of each adapter in [`server/approvals/adapters.ts`](../server/approvals/adapters.ts)),
Codex's own server's (`tested.sdk` in [`shared/agents/codex.json`](../shared/agents/codex.json), which
`supportsCodexServer` in [`server/approvals/codex.ts`](../server/approvals/codex.ts) reads; the server's log names a
version outside it once), and Prime Agent's daemon protocol, which its ACP child
and its pane's chat use (0.10). A release outside them runs without
that link: Ovis reads the agent's terminal without a word, and pi, which asks nothing itself, runs
commands without the approval dialog the hook adds. `bun scripts/harness-drift.ts` reads each
agent's latest version from the npm registry (Prime Agent's from its GitHub releases) and prints a table of the agents whose latest release
is outside its window, or could not be read, and exits 1 when there is one. For a release outside,
measure it, then widen the window in its adapter, in Codex's `tested.sdk`, or for Prime Agent in the script's
`HARNESSES`; an unread one is run again later (GitHub answers 403 once its hourly limit for an unsigned caller is used). A new hooked agent needs its npm package in the script's `RELEASES`.

## Stored-format changes

These rules bind the next PR that changes the structure of a store this app owns: a browser record
(an `ovis:` key in `localStorage`, such as `ovis:settings` or `ovis:themes`) or a bridge document in the
state directory (`preferences.json`, `devices.json` and the others beside them). Renaming, moving,
splitting or re-encoding a field, or changing what a stored value means, is structural. So is adding a field to a record an older
writer rewrites whole: an old tab's next unrelated save writes the record back without the field
it does not know, and erases it. Only an addition an older writer cannot erase, such as a value
kept in its own key or document, is not structural and needs none of this.

Most stores carry no schema version today. What follows is what the format-changing PR has to
bring, not a description of what every store already does. The `revision` in `preferences.json`
orders writes; it is not a schema version and says nothing about whether a reader understands
the document. The layout check in [`server/session-history.ts`](../server/session-history.ts)
validates a native agent transcript the bridge only reads; it is not a bridge-store migration and
no precedent for one.

A change keeps these rules:

- **Tabs already open keep their old code.** An old tab that saves an unrelated setting after the
  new code wrote must not erase the new shape. Already in place for the theme pair: it lives in
  its own key, and the main record keeps the legacy mirrors an old sanitizer reads (`saveSettings`
  in [`src/lib/settings.ts`](../src/lib/settings.ts), old code pinned in
  [`settings.legacy-fixture.ts`](../src/lib/settings.legacy-fixture.ts)).
- **Migrate passively.** A browser that reads an old shared document derives the new shape into
  its own state and advances its baseline to it. It never sends a corrective PUT that writes its
  interpretation back, and a value it cannot read stays the other browsers'. Already in place for
  the theme sides (`takePreferences` in [`src/lib/preferencesSync.ts`](../src/lib/preferencesSync.ts)).
- **Never write over data too new to read.** A reader that finds a structural version it does not
  know keeps the bytes as they are and refuses to write that store. It does not treat the unknown
  version as absent, and does not sanitize the document to defaults and save them over it.
- **Devices fail closed.** A `devices.json` that is damaged or too new keeps the gate closed and
  the registry unwritable. It is never a first installation or an empty registry, and nothing
  reopens pairing. [`server/devices.ts`](../server/devices.ts) already does this for a damaged
  file (`error`, `gated`, `assertWritable`); a too-new version must take the same path.
- **Rollback restores code, not data.** The update supervisor restores the previous release when
  a candidate bridge fails its startup health check
  ([`server/supervisor.ts`](../server/supervisor.ts), [app updates](app-updates.md#boundaries)).
  Both releases share one state directory, so this does not undo a rewrite the candidate already
  made, and a later manual downgrade meets the new shape too. Make old readers safe before the new
  shape is written: ship the reading side or the too-new refusal in a release before the one that
  writes, or keep writing a shape the previous release reads.
