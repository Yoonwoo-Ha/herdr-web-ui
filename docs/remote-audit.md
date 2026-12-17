# Remote action log

Each PC running Ovis keeps a log of what other parties do on it. It covers a phone, a browser on another machine, a
relay viewer, another PC's Ovis, and an MCP or SDK client, including an agent that drives Ovis through `ovis sdk` or
`ovis mcp` for someone else. The log is always on, stays on the PC, is readable by its owner alone and is never sent
anywhere.

- **Where:** `remote-actions.jsonl` in the PC's state folder, created `0600` (the folder is `0700`). At 1 MiB the file
  is rotated to `remote-actions.jsonl.1` and then `.2`. The oldest is dropped, so the log never takes more than 3 MiB.
- **Read it:** `ovis audit` tells where the log is, how big it is, when it was last written and its last write error.
  `ovis audit --tail 50` prints the last 50 lines and `ovis audit --json` prints the status as one object.
  **Settings → PCs & devices → Devices and access → Remote action log** shows the path in this PC's own window.
  Another device is told to run `ovis audit` on the PC. A machine profile refuses `GET /api/audit`; `ovis audit` reads
  its files there too.
- **A failed write** never changes an answer or stops an action. The server warns once each time the log starts
  failing. Its error code and time are kept in `remote-actions.error.json` beside the log (never written through a
  symlink) until a write succeeds again. `ovis audit` reports it, and the Settings row says **Not writing** with the
  error. The next action tries again.
- **Nothing waits for it:** a line is written after the answer. A request body is read for the line's target fields
  alone, from a copy read alongside the route: at most 64 KiB of it, and nothing more once the route has answered
  without reading it.

## A line

```json
{"at":"2026-12-17T12:00:00.000Z","who":{"via":"relay","device":"0123456789abcdef","label":"Phone"},"what":"POST /api/pane/split","target":{"pane":"w1:p2"},"outcome":"ok","status":200}
```

- `who`: how the party came in, with what names it.
  - `relay` or `device`: the paired device's id and label. A relay row this PC vouched for as one of your PCs adds
    `"pc": true`.
  - `tailscale`: the login and its tailnet node.
  - `portal`: the Portal user.
  - `token` and `open`: the address.
  - `bridge`: the connection server of another PC that manages this one. That PC logs which of its devices asked.
  - `local`: a program on this PC that named itself.
- `client` and `tool`: the name a program gave itself, such as `mcp:claude-code` (`ovis mcp` with the MCP client's
  name), `ovis-sdk` (`ovis sdk call`) or what an SDK caller set (`createOvisClient({ client })`), and the tool it was
  running. These are labels a program states about itself: they grant nothing, and only a plain name of up to 64
  characters is kept. A connection's lines (`ws` frames, `fap` ops) name no tool: one connection serves every tool of
  its client, so the one it was opened under says nothing of a later frame.
- `what`: the action.
  - `<METHOD> <route>`: an HTTP request, by its route. A path no route knows is kept as it was asked.
  - `ws <frame>`: a terminal connection's frame: `input`, `keys` and `insert` when typing starts, then once more after
    each pause of a minute, plus `submit`, `secret`, `take-over` and `pending-action`.
  - `fap <op>`: an agent link op that changes something, such as `thread_create`, `thread_send`,
    `request_answer` or `thread_config_set`, which names its `config` and a `value`: a flag, or one of the known
    options for sandbox, approval and permission modes and reasoning effort (such as `auto_approve` `true` or
    `sandbox_mode` `danger-full-access`). Any other value is `[redacted]`, since it may be free text. Only the reads (`thread_list`,
    `thread_read`, `thread_config_get`, `sessions`, `harnesses`, `models`, `fleet`, `devices`) are left out, so an
    op added later is logged. A call that fails is logged as `failed`.
  - `GET /ws` and `GET /ws/fap`: a connection opened.
- `target`: the ids and paths the action named (`pane`, `to_pane`, `tab`, `workspace`, `path`, `cwd`, `pc`, `browser`,
  `thread`, `plugin`, `action`, and `option`: the option an approval chose, by index or id, never text typed with it).
  `command` keeps only the program of a command or an agent's kind (`claude`, `/model`): its name without its folder,
  past a leading `env` (with its options) and any `NAME=value` assignments, quoted ones whole. A command with a quote
  left open keeps none. A word shaped like a secret (a known token prefix such as `ghp_` or `sk-`, an `=`, or a long
  mix of letters and digits that is no path) is kept as `[redacted]`, and so is an approval's option id shaped like one.
  A slash command sent in the chat keeps its name only when more follows it (`/model opus` is `/model`); one sent
  alone is `[slash command]`, since a word that is all that was sent may be text typed by mistake.
- `outcome`: `ok`, `refused` (a 4xx answer) or `failed` (a 5xx answer, or a link call that failed), with the HTTP
  `status`. A frame is `refused` when its connection could only watch as it came, `failed` when its handler failed,
  and otherwise `handled`: the frame's own result (sent to the connection by id) may still be a refusal, such as a pane
  not attached.

The log never holds the text typed, pasted or sent to an agent, a secret, a file's or a page's contents, environment
variables, tokens, or any request field outside the target list above.

## What is not logged

- **You, at this PC's own screen.** That means its desktop window, a browser on this PC, and a program on it that does
  not name itself. Logging the owner's own typing would only bury the remote actions. Every request from anywhere else
  is logged, whether or not it names itself, and a program on this PC that names itself (as `ovis sdk` and `ovis mcp`
  do) is logged too.
- Reads that change nothing, such as screens, lists, conversations and status. Reads of a file's or a change's
  contents (`/api/fs/file`, `/api/fs/text`, a diff of a file, `git show`) are logged. The media a previewed page shows
  (`/api/fs/page-media/<id>`, each image or video of a page it renders) is not: the page's own read is.
- The client's own bookkeeping: telemetry, connection diagnostics, marking something seen, usage synced between your
  PCs, and scrolling a pane's view.
- A request refused before it reaches its route (no sign-in, a watch device's write, the wrong origin). The per-request
  log `http-requests.jsonl` has those.
- Frames sent through this PC to another PC's terminal. That PC logs them with `who: bridge`, and this PC logs the
  connection.

## Where it hooks

- **HTTP**, for relay, direct, LAN, Tailscale and loopback requests alike: `admitRequest`
  (`apps/host/routes/request-admission.ts`) resolves who the request is once (`auditActor`), and `handleRequest`
  (`apps/host/routes/dispatch.ts`) writes one line after the route answers. Approvals, files, browser control, new
  terminals, tabs and splits, and sends to agents are routes, so they pass here.
- **Terminal connections:** the upgrade (`apps/host/routes/machine-routes.ts`) hands the connection its recorder, and
  the frame dispatcher (`apps/host/core/socket.ts`) calls it after each frame's handler.
- **Agent link:** `/ws/fap` (`apps/host/routes/fap-routes.ts`) wraps its link so each write op is logged.
- **MCP and SDK:** `createHttpTransport({ client })` sends `x-ovis-client` and `x-ovis-tool`. `ovis mcp` sets them from
  the MCP client's `initialize` and each `tools/call`.
