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

`who` identifies the connection. `client` and `tool` are self-reported labels and grant no access.
`what` names the route or terminal action, and `target` can contain IDs, paths and command names.
Treat the log as private even when commands have been redacted. Check `outcome` and the HTTP
status before concluding that a request succeeded.

See [AuditEntry](../apps/host/services/access/audit-log.ts) for the fields, the
[redaction cases](../apps/host/services/access/audit-log.test.ts) for what survives, and the
[route and frame tests](../apps/host/remote-audit.contract.test.ts) for examples.

## What is not logged

- **You, at this PC's own screen.** That means a browser on this PC, and a program on it that does
  not name itself. Logging the owner's own typing would only bury the remote actions. Every request from anywhere else
  is logged, whether or not it names itself, and a program on this PC that names itself (as `ovis sdk` and `ovis mcp`
  do) is logged too.
- Reads that change nothing, such as screens, lists, conversations and status. Reads of a file's or a change's
  contents (`/api/fs/file`, `/api/fs/text`, `/v1/files`, a diff of a file, `git show`) are logged. The new screens list a
  folder through `/v1/files` too, so that is logged as well, and they read what is open again every few seconds: that
  leaves one line until a pause of a minute. The media a previewed page shows
  (`/api/fs/page-media/<id>`, each image or video of a page it renders) is not: the page's own read is.
- The client's own bookkeeping: telemetry, connection diagnostics, marking something seen, usage synced between your
  PCs, and scrolling a pane's view.
- A request refused before it reaches its route (no sign-in, a watch device's write, the wrong origin). The per-request
  log `http-requests.jsonl` has those.
- Frames sent through this PC to another PC's terminal from today's screens. That PC logs them, with the device this PC
  is paired there as, and this PC logs the connection. From the new screens both PCs log them.

## Where it hooks

[HTTP dispatch](../apps/host/routes/dispatch.ts), [terminal frames](../apps/host/core/socket.ts)
and [the current API](../apps/host/routes/next-routes.ts) share the recorder.
