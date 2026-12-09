# Contributing

Thanks for helping. Questions and chat go to the [Ovis Discord](https://ovis.sh/discord). Bugs and
ideas go in an [issue](https://github.com/ovis-sh/ovis/issues/new/choose); security problems never
do: see [SECURITY.md](SECURITY.md). For a larger change, open an issue first so
the approach can be agreed before you build it. Small fixes can go straight to a PR.

**Features (outside contributors).** Open a [feature request](https://github.com/ovis-sh/ovis/issues/new?template=feature_request.yml)
and wait for a maintainer's yes before you write code; a feature PR without one may be closed, however
well it is built.

Everything a PR is checked against is in this repository: this file, the
[review rules](.github/REVIEW.md), the [development guide](docs/development.md),
[DESIGN.md](DESIGN.md) and [AGENTS.md](AGENTS.md), which holds how work is done on the maintainer's PC.
Contributions are accepted under the repository's [MIT license](LICENSE): opening a PR licenses
your changes under it, and there is nothing else to sign. Say in the PR when code is adapted from
another project, with its license.

## Set up

- Linux (x64, arm64), macOS or Windows x64. Windows uses the screen mirror and needs no terminal addon; Alpine and 32-bit ARM have no addon build.
- Bun 1.4 or newer, and herdr 0.9.0 or newer for the integration tests. Terminals in a checkout run on
  the Rust PTY host: `cargo build --release --manifest-path crates/pty-sidecar/Cargo.toml`, or
  `bun scripts/pty-sidecar.ts install` on a release tag. CI's versions are pinned in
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
- `main` merges through a merge queue, which runs the required checks again on top of `main` before
  it merges, so a PR need not be up to date with `main`.
- CI on a fork's PR waits until a maintainer approves the run. That approval is not a review.

## Checks

`bun run check fast` runs the **Fast checks** CI job, and `bun run check full` adds the
**Integration and browser** job, on a herdr of its own apart from the one you work in. To run one
step of **Fast checks** alone:

```bash
bun run generate:types --check
bun run generate:themes --check
bun run typecheck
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

`bun test` runs the unit and integration suites together. Remote-PC changes also have
`bun run test:ssh`. Native Windows pane-fit QA has its steps at the top of
[scripts/windows-pane-fit-qa.ts](scripts/windows-pane-fit-qa.ts).

## Terminology

herdr, the browser and the agents use some of the same words. This index lists the five that matter
for Ovis's code, with a link to the place that defines each one.

| Term | What it is | Defined in |
| --- | --- | --- |
| **Pane** | A herdr terminal and the process in it. herdr owns its pty, scrollback and agent state; Ovis attaches to it, or mirrors it where there is no attach. | [How it works](docs/guide.md#how-it-works) |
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
- **UI languages:** the app keeps English, Korean, Japanese and Simplified Chinese and does not take
  new ones. Every language has to translate each later string, so a PR that adds a language is
  closed.
- **Themes:** besides the app's own Amber, Charcoal, Codex, Catppuccin and Black, a theme is added only when
  herdr ships it as a built-in; a PR with any other theme is closed. Any other theme is a
  [theme file](docs/themes.md) its users import, published from its author's own repository. To add
  a built-in theme, start from `bun scripts/herdr-theme-proposal.ts`, write its block in
  `src/styles.css` by hand, record each role that differs from herdr's mapping in
  `scripts/herdr-theme-overrides.ts`, then run `bun run generate:themes`.
- **Changelog:** a change users notice gets a small file in [changelog.d/](changelog.d/README.md)
  with its `### Added`, `### Changed` or `### Fixed` lines; do not edit CHANGELOG.md, and do not
  bump versions. The link to your PR and your name are added at release, so you can leave them out.

Releases are for maintainers: see [development](docs/development.md#releasing).
