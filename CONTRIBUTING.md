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

- Fork, branch from `main` (`feat/…`, `fix/…`, `chore/…`, `docs/…`) and open the PR against `main`.
  There is no `develop` branch; releases are `vX.Y.Z` tags on `main`.
- One change per PR, from `main`. Changes that cannot stand apart, because one needs another's
  code, may share a PR as separate commits in dependency order.
- PRs are squash merged, so the title becomes the commit: `type(scope): summary`, for example
  `fix(chat): keep the finished turn finished after Send`.
- `main` merges through a merge queue, which runs the required checks again on top of `main` before
  it merges, so a PR need not be up to date with `main`.
- CI on a fork's PR waits until a maintainer approves the run. That approval is not a review.

## Checks

`bun run check fast` runs the **Fast checks** CI job, and `bun run check full` adds the
**Integration and browser** job, on a herdr of its own apart from the one you work in. To run one
step of **Fast checks** alone:

```bash from-zero
bun run generate:types --check
bun run generate:themes --check
bun run typecheck
bun run lint
bun run verify:tla --fast
bun run build
bun run test:unit
```

**Integration and browser** needs Chrome (`CHROME_PATH`, default `/opt/google/chrome/chrome`):

```bash
bun run test:integration
bun run test:ui                 # then: herdr --session ovis-test server stop
bun scripts/browser-checks.ts
bun scripts/verify-ui.ts
```

The browser lanes and `test:ui` run the earlier UI with `OVIS_NEW_FIRST=0`. Set it also when running
one of those scripts directly against a full build. `scripts/new-screens-regression.ts` checks both
that override and the installation default, including the way back to the earlier UI.

In CI, a PR's own run leaves out the integration tests, and takes the UI suites and the browser scripts that
relate to its change ([scripts/ci-browser-select.ts](scripts/ci-browser-select.ts)). The merge queue runs the
integration tests and every script before it merges. A change to `next/` alone leaves both to the
[daily run](.github/workflows/full-ci.yml) on `main`, and there and on its PR also the unit tests that read
nothing of `next/` ([scripts/ci-next-tests.ts](scripts/ci-next-tests.ts)) and the jobs and models that cannot.
To run them all on a branch first: `gh workflow run ci.yml --ref <branch>`.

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

`bun test` runs the unit and integration suites together. Changes to how Chat sends to a terminal agent
also have `bun run test:send`: it sends generated messages through Chat to the real Claude Code, Codex,
Pi and OpenCode CLIs in the `ovis-test` session, against a local model stub, so it needs those four CLIs installed but no login. Its options are at
the top of [scripts/send-conformance.ts](scripts/send-conformance.ts). Native Windows pane-fit QA has its steps at the top of
[scripts/windows-pane-fit-qa.ts](scripts/windows-pane-fit-qa.ts).

## Terminology

herdr, the browser and the agents use some of the same words. This index lists the five that matter
for Ovis's code, with a link to the place that defines each one.

| Term | What it is | Defined in |
| --- | --- | --- |
| **Pane** | A herdr terminal and the process in it. herdr owns its pty, scrollback and agent state; Ovis attaches to it, or mirrors it where there is no attach. | [How it works](docs/guide.md#how-it-works) |
| **Tab** | A herdr tab: one or more panes split inside one workspace, as herdr's prefix+c makes. Not a browser tab. | [Quick start](docs/guide.md#quick-start), [Features](docs/guide.md#features) |
| **Workspace** | A herdr workspace: a project's group of tabs and their panes, one sidebar row each. | [Quick start](docs/guide.md#quick-start) |
| **PC** | This computer or another one, reached through the relay, at its address or through herdr-core. The sidebar groups PC → workspace → pane, and drafts, held messages, recent panes and notifications name the PC together with the pane. | [Remote PCs](docs/guide.md#remote-pcs) |
| **Agent session** | An agent's own conversation: its ID and history in that agent's store. A resumable session-history row can reopen it; not every row carries resume data. Not a pane, a workspace or a herdr session. | `SessionHistoryRow` in [packages/protocol/session-history.ts](packages/protocol/session-history.ts), [How it works](docs/guide.md#how-it-works) |

A **browser tab** is the browser tab showing Ovis; it shows herdr tabs but is not one. A
**herdr session** is a running herdr server, picked by its socket
([`HERDR_SOCKET`](docs/guide.md#configuration)), whose workspaces Ovis shows; it is not an agent
session. The code and the docs call both a herdr session (the server's herdr instance) and an
agent session (a coding agent's conversation history) a session, so say which one you mean when
the context does not make it clear. The dialog that makes a workspace is
**New workspace**.

## What a change needs

- **HTTP or WebSocket contract:** change both sides through `packages/protocol/protocol.ts` and cover it with a
  contract test (`apps/host/api.contract.test.ts` for endpoints). A test that needs a live herdr is named
  `*.contract.test.ts`.
- **Stored formats:** a change to the structure of a stored browser record or state-directory
  file follows the [stored-format rules](docs/development.md#stored-format-changes).
- **A built-in theme herdr ships:** start from `bun scripts/herdr-theme-proposal.ts`, write its block in
  `apps/web/src/styles.css` by hand, record each role that differs from herdr's mapping in
  `scripts/herdr-theme-overrides.ts`, then run `bun run generate:themes`. A theme can also be a
  [theme file](docs/themes.md) its users import.
- **Changelog:** a change users notice gets a small file in [changelog.d/](changelog.d/README.md)
  with its `### Added`, `### Changed` or `### Fixed` lines; do not edit CHANGELOG.md, and do not
  bump versions. The link to your PR and your name are added at release, so you can leave them out.

Releasing is in [development](docs/development.md#releasing).
