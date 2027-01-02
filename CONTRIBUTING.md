# Contributing

Thanks for helping. Questions and chat go to the [Ovis Discord](https://ovis.sh/discord). Bugs and
ideas go in an [issue](https://github.com/ovis-sh/ovis/issues); security problems never do: see
[SECURITY.md](SECURITY.md). Releases and the settings made once outside the repository are in the
[development guide](docs/development.md).

Contributions are under the repository's [MIT license](LICENSE): opening a PR licenses your changes
under it, and there is nothing else to sign. Say in the PR when code is adapted from another
project, with its license.

## Set up

- Linux (x64, arm64), macOS or Windows x64. Windows uses the screen mirror and needs no terminal addon; Alpine and 32-bit ARM have no addon build.
- Bun 1.5.0 (the `packageManager` in package.json; a PC that only runs Ovis needs no newer one than its `engines.bun`), Node.js 22 or newer for TypeScript-native TLA-ts formal checks (`verify:tla`), and herdr 0.9.3 or newer for the integration tests.
- Rust's `cargo` ([rustup](https://rustup.rs)) to build the Rust PTY host that terminals in a checkout run on.
- CI's versions are pinned in [.github/actions/setup-ci/action.yml](.github/actions/setup-ci/action.yml).

```bash
git clone https://github.com/ovis-sh/ovis.git
cd ovis
```

Then install the dependencies and start the server and the web app:

```bash from-zero
bun install
```

Build the Rust PTY host, and build it again after a change to `crates/pty-sidecar` (on a release tag,
`bun scripts/pty-sidecar.ts install` fetches the release's instead):

```bash from-zero
cargo build --release --manifest-path crates/pty-sidecar/Cargo.toml
```

```bash
bun run server   # API + WebSocket on :7317
bun run dev      # Vite on :5173, proxies /api and /ws; run it in a second terminal
```

Neither command updates itself; only `bun run start` and an installed Ovis run the updater.

## Branches and pull requests

Open one focused PR against `main`. If changes depend on one another, order their commits accordingly.
Use a [squash title](scripts/pr-title-check.mjs) such as `fix(chat): preserve the last turn after Send`.
The merge queue retests against the latest main. A fork may need a maintainer to start CI.

## Checks

`bun run check fast` runs the **Fast checks** CI job, and `bun run check full` adds the
**Integration and browser** job, on a herdr of its own apart from the one you work in. To run one
step of **Fast checks** alone:

```bash from-zero
bun run generate:types --check
bun run typecheck
bun run lint
bun run verify:tla --fast
bun run build
bun run test:unit
```

**Integration and browser** needs Chrome (`CHROME_PATH`, default `/opt/google/chrome/chrome`):

```bash
bun run test:integration
bash scripts/ci-browser.sh
```

For the full CI run before merging, use `gh workflow run ci.yml --ref <branch>`.
[CI](.github/workflows/ci.yml) selects the jobs for a PR and its merge queue entry.

The **herdr-core live contract** job runs once against the hc Ovis ships. To run a live test
locally, set `OVIS_TEST_HC_BIN` to that release's `herdr-core` executable. On a version bump,
replace the version and Linux checksum in [CI](.github/workflows/ci.yml) and the
[runner image](scripts/self-hosted-runner/Dockerfile) alongside the installer and desktop pins.
Refresh the schema with `OVIS_HC_BIN=/path/to/herdr-core bun run generate:types --refresh-hc`
and check the fake's default version and features against the new core. The minimum supported
release lives in [hc-version.ts](packages/protocol/hc-version.ts). Raise it with the two installers
when dropping support for an older core.

Blocks tagged `from-zero` run in order, as written, on a fresh runner every night
([.github/workflows/from-zero.yml](.github/workflows/from-zero.yml)): keep them working from a clean clone.

`bun run test` runs the unit and integration suites together, each file apart from what the others leave behind
(`--isolate`). A test may take 60 s there, as in CI's unit tests; CI gives an integration test 15 s. Give a `bun test`
of several files `--isolate` too: without it some tests of the screens fail or never end after certain others. Changes
to how Chat sends to a terminal agent also have `bun run test:send`: it sends generated messages through Chat to the
real Claude Code, Codex, Pi and OpenCode CLIs in the `ovis-test` session, against a local model stub, so it needs
those four CLIs installed but no login. Its options are at the top of
[scripts/send-conformance.ts](scripts/send-conformance.ts). Native Windows pane-fit QA has its steps at the top of
[scripts/windows-pane-fit-qa.ts](scripts/windows-pane-fit-qa.ts).

## What a change needs

- Give each bug you fix a property: a `*.property.test.ts` beside the code that the screens use, written with
  [fast-check](packages/protocol/property.test-helpers.ts). It states the rule that the bug broke, for every input of its
  kind, holds the bug itself as an example, and names the pull request: `(#4533)`. It stays for good. When you write code
  anew, write its properties for the new code too: [this check](scripts/ratchets/properties.ts) refuses a change that
  drops one, or leaves it on code that no screen loads. Where a bug is only in what is drawn, or in who has the keyboard,
  a walk through the built screens ([apps/web/ways](apps/web/ways/ways.ts)) holds it in the same way, with the number in its name.
- Cover HTTP and WebSocket changes on both sides of the [protocol](packages/protocol/protocol.ts).
  Use [contract tests](apps/host/api.contract.test.ts) for live endpoints.
- Plan [stored-format changes](docs/development.md#stored-format-changes) so a rollback works.
- Check [theme contrast](apps/web/client/themes.test.ts) before adding a built-in palette.
- Give a new button, menu entry, field or shortcut a name in [counted.ts](packages/wire/counted.ts), and a new setting
  its line there: by them the anonymous counts say whether anybody needs it.
  [This check](scripts/counted-controls.test.ts) refuses one without.
- For a change users will notice, add a [changelog fragment](changelog.d/README.md). Leave
  version bumps and changelog assembly for [release](docs/development.md#releasing).
