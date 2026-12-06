# Contributing

Thanks for helping. Questions and chat go to the [Ovis Discord](https://ovis.sh/discord). Bugs and
ideas go in an [issue](https://github.com/ovis-sh/ovis/issues/new/choose); security problems never
do: see [SECURITY.md](SECURITY.md). For a larger change, open an issue first so
the approach can be agreed before you build it. Small fixes can go straight to a PR.

**Features (outside contributors).** Open a [feature request](https://github.com/ovis-sh/ovis/issues/new?template=feature_request.yml)
and wait for a maintainer's yes before you write code; a feature PR without one may be closed, however
well it is built. The app is a bridge to herdr, so a feature should either mirror something herdr's
own TUI does, or meet a need that widely used coding-agent apps already meet (the Codex and Claude
apps, Paseo, T3 Code and the like). A convenience none of them offers, or one that adds a new setting
or UI concept for a narrow case, is likely to be declined: every one stays for good, to be maintained
and tested on every release.

Everything a PR is checked against is in this repository: this file, the
[review rules](.github/REVIEW.md), the [development guide](docs/development.md),
[DESIGN.md](DESIGN.md) and [AGENTS.md](AGENTS.md), which holds how work is done on the maintainer's PC.
Contributions are accepted under the repository's [MIT license](LICENSE): opening a PR licenses
your changes under it, and there is nothing else to sign. Say in the PR when code is adapted from
another project, with its license.

## Set up

- Linux (x64, arm64), macOS or Windows x64. Windows uses the screen mirror and needs no terminal addon; Alpine and 32-bit ARM have no addon build.
- Bun 1.4 or newer, and herdr 0.9.0 or newer for the integration tests. Terminals in a checkout run on
  the Rust PTY host (`cargo build --release --manifest-path crates/pty-sidecar/Cargo.toml`, or
  `bun scripts/pty-sidecar.ts install` on a release tag), and the tests need it: `test:unit` and
  `test:integration` install the release's for an unchanged crate when none runs, else stop and say how
  to build one. CI builds it and
  runs Bun 1.4.4, Node 22 (some test fixtures are Node programs) and herdr 0.9.3, all pinned in
  [.github/actions/setup-ci/action.yml](.github/actions/setup-ci/action.yml).

```bash
git clone https://github.com/ovis-sh/ovis.git
cd ovis
bun install
bun run server   # API + WebSocket on :7317
bun run dev      # Vite on :5173, proxies /api and /ws; run it in a second terminal
```

Neither command updates itself; only `bun run start` and the plugin run the updater.

## Branches and pull requests

- Fork, branch from `main` (`feat/…`, `fix/…`, `chore/…`, `docs/…`) and open the PR against `main`.
  There is no `develop` branch; releases are `vX.Y.Z` tags on `main`.
- One change per PR, from `main`. Changes that cannot stand apart, because one needs another's
  code, may share a PR as separate commits in dependency order.
- PRs are squash merged, so the title becomes the commit: `type(scope): summary`, for example
  `fix(chat): keep the finished turn finished after Send`.
- `main` merges through a merge queue: a PR whose checks pass joins it, and the queue runs the
  required checks again on top of `main` and the PRs ahead of it before it merges. A PR need not be
  up to date with `main`. In the queue's run alone, a test file that fails and then passes when run
  again alone, or a browser script that passes on its second run, does not fail its job: it is
  recorded on the "Flaky tests seen in the merge queue" issue so that it gets fixed. A PR's own run
  stays strict.
- CI on a fork's PR waits until a maintainer approves the run. That approval is not a review.

## Checks

`bun run check fast` runs the **Fast checks** CI job, and `bun run check full` adds the
**Integration and browser** job, on a herdr of its own apart from the one you work in.

**Fast checks** is these, one by one except `typecheck`, which runs beside `build` and
`test:unit`; none needs herdr:

```bash
bun run generate:types --check   # herdr's and hc's generated types match scripts/*-schema.json
bun run generate:themes --check  # theme copies match the theme blocks of src/styles.css
bun run typecheck
bun run build
bun run test:unit
```

**Integration and browser** needs herdr on `PATH` (or `OVIS_HERDR_BIN`) and Chrome
(`CHROME_PATH`, default `/opt/google/chrome/chrome`):

```bash
bun run test:integration   # runs the files 4 at a time on `ovis-test-1` to `-4`, which it
                           # stops itself; HERDR_TEST_SHARDS=1 runs them one by one on `-1`
bun run test:ui            # builds, then browser regression on `ovis-test`; stop it with
                           # herdr --session ovis-test server stop
bun scripts/browser-checks.ts   # lists the CI browser scripts covering your changed files
                                # (`--surfaces` lists every feature surface; `--run` runs them)
bun scripts/verify-ui.ts        # probes desktop/phone x dark/light on the disposable demo
```

`bun test` runs the unit and integration suites together. Remote-PC changes also have
`bun run test:ssh`. Native Windows pane-fit QA has its steps at the top of
[scripts/windows-pane-fit-qa.ts](scripts/windows-pane-fit-qa.ts).

## Terminology

herdr, the browser and the agents use some of the same words. This index lists the five that matter
for Ovis's code, with a link to the place that defines each one.

| Term | What it is | Defined in |
| --- | --- | --- |
| **Pane** | A herdr terminal and the process in it. herdr owns its pty, scrollback and agent state; Ovis attaches to it, or mirrors it where there is no attach. | [AGENTS.md](AGENTS.md), [How it works](docs/guide.md#how-it-works) |
| **Tab** | A herdr tab: one or more panes split inside one workspace, as herdr's prefix+c makes. Not a browser tab. | [Quick start](docs/guide.md#quick-start), [Features](docs/guide.md#features) |
| **Workspace** | A herdr workspace: a project's group of tabs and their panes, one sidebar row each. | [Quick start](docs/guide.md#quick-start) |
| **PC** | This computer or a remote one reached over SSH, each through its own herdr socket. The sidebar groups PC → workspace → pane, and drafts, held messages, recent panes and notifications name the PC together with the pane. | [Remote PCs](docs/remote-pcs.md), [Disconnects and updates](docs/remote-pcs.md#disconnects-and-updates) |
| **Agent session** | An agent's own conversation: its ID and history in that agent's store. A resumable session-history row can reopen it; not every row carries resume data. Not a pane, a workspace or a herdr session. | `SessionHistoryRow` in [shared/session-history.ts](shared/session-history.ts), [How it works](docs/guide.md#how-it-works) |

A **browser tab** is the browser tab showing Ovis; it shows herdr tabs but is not one. A
**herdr session** is a running herdr server, picked by its socket
([`HERDR_SOCKET`](docs/guide.md#configuration)), whose workspaces Ovis shows; it is not an agent
session. The code and the docs call both a herdr session (the server's herdr instance) and an
agent session (a coding agent's conversation history) a session, so say which one you mean when
the context does not make it clear. The dialog that makes a workspace is
**New workspace**.

## What a change needs

- **HTTP or WebSocket contract:** change both sides through `shared/protocol.ts` and cover it with a
  contract test (`server/api.contract.test.ts` for endpoints). A test that needs a live herdr is named
  `*.contract.test.ts`.
- **Stored formats:** a change to the structure of a stored browser record or state-directory
  file follows the [stored-format rules](docs/development.md#stored-format-changes).
- **Generated files:** herdr's and hc's wire types come from `bun run generate:types`, theme copies
  from the theme blocks of `src/styles.css` through `bun run generate:themes`; the `--check` runs
  catch a hand edit.
- **UI text:** every new `t("…")` string needs a Korean, Japanese and Simplified Chinese entry with
  the same placeholders; `bun run test:unit` says which file it belongs in.
- **UI languages:** the app keeps English, Korean, Japanese and Simplified Chinese and does not take
  new ones. Every language has to translate each later string, so a PR that adds a language is
  closed.
- **Themes:** besides the app's own Amber, Charcoal, Codex, Catppuccin and Black, a theme is added only when
  herdr ships it as a built-in; a PR with any other theme is closed. Any other theme is a
  [theme file](docs/themes.md) its users import, published from its author's own repository. Each
  built-in theme is a complete block
  in `src/styles.css`, the one place its colors are written. Start from
  `bun scripts/herdr-theme-proposal.ts`, write the block by hand, and record every role whose value
  differs from the raw herdr mapping (`mapTheme`) in `scripts/herdr-theme-overrides.ts` with its dE
  and a reason, including repairs the proposal tool already applied. Every
  entry has to pass the AA contrast test on the committed hex. Then run `bun run generate:themes`.
- **Changelog:** a change users notice gets a small file in [changelog.d/](changelog.d/README.md)
  with its `### Added`, `### Changed` or `### Fixed` lines; do not edit CHANGELOG.md, and do not
  bump versions. The link to your PR and your name are added at release, so you can leave them out.

Releases are for maintainers: see [development](docs/development.md#releasing).
