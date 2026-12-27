# Agent input-row screens

Agent screens recorded in an isolated herdr session, each agent in a scratch folder with its update
checks off and no account where it could run without one.

- `<agent>/<command>-<state>-<cols>.ansi`: one screen as `herdr pane read --format ansi` gave it
  (SGR only, one line per row). States: `idle` before the send, `open` with the command's screen
  up, `closed` after Escape (`closed-q` after `q`), and `typed-autocomplete`.
- `<agent>/<name>.frames.jsonl`: herdr observe frames (`terminal.frame`) decoded to text, one per
  line as `{cols, rows, data}`. Each frame is one synchronized-update block, as the attach stream
  draws it.
- `<agent>/draft-*`: an agent's own input box for the chat send's draft check (`packages/protocol/input-row.ts`
  `typedDraft`): `draft-empty` at rest, `draft-typed` with `leftover draft` typed, `draft-slash` with
  `/mo` typed and the command list open, and for some agents `draft-lines` or `draft-multiline`.
  `kilo/draft-session-*` and `opencode/draft-session-*` are the box under the first answer. `pi/powerline-*-200.ansi` keep only
  the last 20 rows (the pi-powerline-footer status bar and the editor).
  `opencode/draft-session-typed-120.ansi` keeps the five editor rows of OpenCode 2.2.2 with a
  local model stub. Its typed text uses RGB 238, 238, 238. The 119-column recording uses white.

Redaction keeps every value at its original width so the layout is unchanged: account emails read
`user@example.test`, account plans `(plan 00)` / `(Demo plan    )`, user and host names `tester0` and
`host000`, and session, request and agent ids are zeroed. In observe frames an email or id drawn in
pieces is mapped piece by piece and each frame replayed to check that none is left. Screens that list
the account's own sessions, usage, MCP servers or status are not recorded.

Readers:
- The command screens and frames: `apps/web/src/lib/inputRow.test.ts`, for the terminal peek's automatic
  return (`apps/web/src/lib/inputRow.ts`, `apps/web/src/lib/terminalPeek.ts`).
- The `draft-*` screens: `apps/web/src/lib/inputRow.test.ts` and `apps/host/core/agent-input-send.test.ts`.
  omp 18.14 draws its status line without the frame omp 18.8.7 drew, so the peek's omp recognizer
  reads `omp/draft-*` as `gone`; only the draft check reads them.

## `codex-0.167.0/`: Codex's own screens, as the bridge reads them

For the rule that no chat message is typed into one of Codex's own screens
(`apps/host/dialogs/codex.ts` `codexOwnScreenOpen`), read by `apps/host/dialogs/codex-own-screen.test.ts`,
`apps/host/core/codex-own-screen-send.test.ts` and, for the Ultra composer, `apps/web/src/lib/inputRow.test.ts`.
Codex 0.167.0 ran with a scratch `CODEX_HOME` and a loopback stand-in for its provider, with no
`[tui]` setting.

- `<screen>-<cols>.txt`: the screen as `pane.read` with `source: "detection"`, `format: "text"`
  gave it, at 100 columns by 30 rows and at 40 by 15, trailing spaces cut. `<screen>-<cols>.ansi`:
  the same screen in ANSI (the Ultra composer only), for the recognizer that reads cells.
- Screens: `/model` (`model-list`, `model-effort`, `model-effort-last-row`, `model-advanced`),
  `/permissions`, `/review`, `/theme`, `/resume`, `/statusline`, `/experimental`, `/rename`,
  `/agents` and its `?` help, `/keymap`, `/diff`, Find (F3), the search through earlier prompts
  (Ctrl+R), and the folder question (`trust`). The composer: `composer-empty`, `composer-draft`,
  `composer-shortcuts`, `slash-popup`, and `composer-ultra-*` at Ultra reasoning effort.
- With the lists' cancel key remapped in `/keymap` (`tui.keymap.list.cancel`): `*-cancel-ctrl-*`
  (Ctrl+Q, drawn `^q`) and `*-cancel-alt-*` (Alt+X, drawn `alt+x`); `keymap-edit` and
  `keymap-capture`.

## `codex-0.179.0/`: the composer's other hints

Codex 0.175 and later writes `esc to interrupt` in place of `? for shortcuts` while an answer streams, and drops
`? for shortcuts` in a narrow row. Codex 0.179.0 ran in an isolated herdr 0.9.5 with a scratch `CODEX_HOME` and a
loopback stand-in for its provider; `pane.read` with `source: "visible"`, `format: "ansi"`, carriage returns cut.
`composer-streaming-120` (an answer half written), `composer-empty-53` (at rest), `model-list-120` (`/model` open). Read by
`apps/web/src/lib/inputRow.test.ts`, `apps/web/src/lib/usePeekReturn.hook.test.ts` and `apps/host/core/pending-turn-gate.test.ts`.

## `grok-1.0.77/`: Grok's prompt queue, as the chat's Send now reads it

For the chat's Send now to a working Grok (`apps/host/core/grok-queue.ts`), read by
`apps/host/core/grok-queue.test.ts`. Grok 1.0.77 ran with a scratch `GROK_HOME` whose one model was a
loopback stand-in. Every screen is `pane.read` with `source: "detection"`, `format: "text"`,
trailing spaces cut.

- Fullscreen: `idle`, `working`; queued rows drawn as `#N <text>` above the turn's status row
  (`queued-1-hint` with Grok's one-time hint, `queued-1`, `queued-3`, `queued-long`,
  `queued-multiline`); `after-send-now` (the top row went as a new turn, two stay);
  `queue-pane-focused`, `scrollback-focused`; `permission`; `draft-lines`, `draft-second-line`.
- Minimal mode (`/minimal`): `minimal-working`, `minimal-queued-1`, `minimal-queued-2`, with the
  queue only as `N queued · /queue` on the info row.
