# Review priorities

Report concrete failing scenarios and regressions before style suggestions. A passing
AI review is advisory; CI and maintainer review determine whether a PR can merge.

- This app bridges herdr-owned PTYs. Never rebuild an attached terminal's output from viewport
  snapshots (only a mirrored pane, `server/mirror.ts`, is drawn that way).
- `--takeover` is never automatic: an attach, a retry or a reconnect waits for the holder.
  Only a user's explicit request for that pane, from an interact connection, may take it.
- Observe connections cannot input, send keys or resize. Enforce this on the server.
- Never queue terminal input across disconnections. Only control frames replay.
- Concurrent attaches share pending creation; detach/close during creation must cancel
  that client's claim. Release the sidecar after its last client leaves.
- Pass the socket the RPCs use to terminal attach through `HERDR_SOCKET_PATH`.
- Tests mutate only panes they create and use temporary app state. UI/media captures
  use isolated test/demo sessions. Preserve the user's running terminals and push keys.
- Check changes to HTTP/WS contracts on both client and server and cover them with contract tests.
- A malformed VAPID file must fail without rotating the key. The service worker must
  show a notification for every push, including while the app is visible.
- Preserve IME and native clipboard input.
- Flag a PR that adds an allowlist entry to a `conventions.test.ts` (DEMO_404, DEMO_IGNORES,
  UNIX_CONNECT_ALLOWED, NET_CONNECT_ALLOWED, IN_A_CONTAINER) without a reason that holds.
- Installed updaters discover Git tags immediately. Release only the exact commit
  that passed CI; never create the release tag as a prerequisite for validation.
- External contributors' PRs get the same priority and the same bar as maintainers'
  own: review them when they arrive and consider them for the next release. Approve
  their CI runs only after reading everything CI executes: workflows, scripts, tests,
  `package.json` scripts and dependency changes. Workflows must keep read-only PR
  permissions and never add a `pull_request_target` trigger. Never approve the run of a fork PR
  that changes `runs-on`, adds self-hosted labels, or edits `.github/actions/` or
  `scripts/ci-runner-route.sh`: a self-hosted runner executes an approved fork workflow only if a
  workflow routes it there.

[CONTRIBUTING.md](../CONTRIBUTING.md) is the process contributors follow. A PR is held only to
rules committed in this repository.
