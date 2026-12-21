# Control an agent in an Ovis pane

Use `sessions` for an agent already running in a terminal. Chat and Terminal address the same
pane. Reading the conversation or opening its terminal does not restart the agent. The SDK needs
an Ovis host and no separate agent service.

## Find a live agent

In a terminal of the desktop app, `ovis sdk` reaches that app, on whatever port it picked; elsewhere
it asks the address `ovis status` reports, and sends the environment's `OVIS_TOKEN` or
`OVIS_DEVICE_TOKEN` there only after that address answers as an Ovis (`host_unverified` otherwise).
For any other host (for example an Ovis whose port is set only in its own service environment), set
`OVIS_URL`, with the usual `OVIS_TOKEN` or `OVIS_DEVICE_TOKEN`, or pass `--url`. `OVIS_URL` and
`--url` always win. A `--url` on another origin than `OVIS_URL` takes no token from the environment:
name it with `--token-env OVIS_TOKEN` or `--device-token-env OVIS_DEVICE_TOKEN`.
Use the pane ID from the list in subsequent commands. Add `--machine-id` to target a connected PC.

```sh
ovis sdk call sessions.list
ovis sdk call sessions.read --pane-id w1:p1 --prompts 3
ovis sdk call sessions.commands --pane-id w1:p1
ovis sdk call sessions.model --pane-id w1:p1
```

The list uses the sidebar's agent selection rules and a passive roster read. An ordinary shell
stays in `terminals.list`. A pane ID always addresses its current occupant, even after a session
switch. A saved conversation has its own ID.

Each row keeps the host's original `status` and provides `displayStatus` for the
[pane badge](agent-status.md). A failed turn can report `idle`, and a turn with background
work left can report `done`. Their badges are `failed` and `waiting`. A status alone cannot
identify the conversation or authorize a send.

Use the SDK in a Bun script in this workspace to read both views of one pane.

```ts
import { createNativeClient } from "@ovis/sdk/core"

const pc = createNativeClient({ url: process.env.OVIS_URL!, token: process.env.OVIS_TOKEN })
const live = pc.sessions.get("w1:p1")
console.log(await live.read({ prompts: 3 }))
console.log((await live.terminal.read()).text)
```

Pass a machine ID as the second argument to `createNativeClient` for another PC. The full
`createOvisClient` also exposes `client.sessions` and `client.machine(id).sessions`.
Close each stream you open with `pc.events()` when you finish reading.

## Send a message or change a setting

Use `live.commands()` to find the [commands and skills](agent-commands.md) the agent offers.
Send the agent's own syntax with `live.send(message)`. Some commands need interaction in
Terminal. Model and effort changes use the pane's existing Chat controls.

```sh
ovis sdk call sessions.send --pane-id w1:p1 --message 'Review the last commit'
ovis sdk call sessions.set_model --pane-id w1:p1 --model MODEL_ID
ovis sdk call sessions.set_reasoning --pane-id w1:p1 --effort EFFORT_ID
```

Choose IDs from `sessions.model`. Check `applied` on the reply. A host without model control
for that pane asks you to use Terminal. A send requires the host's agent-only submit feature.
The host refuses the message if the agent has left the pane for a shell. The receipt confirms
submission. Read the conversation for the answer. If you get `outcome_unknown`, inspect the
pane before trying again.

## Keep a selection across a delay

If a person chooses a pane before a send, pass the selected row's `target`. The SDK checks
the machine and pane. The host checks the runtime, terminal and verified conversation again
after waiting for input. For an agent it cannot verify itself, that is the conversation the
runtime reported. A target is a check against a stale selection. It grants no access.

```ts
const row = (await pc.sessions.list()).find(item => item.paneId === "w1:p1")
if (!row?.target) throw new Error("No confirmed conversation for this pane")
const selected = pc.sessions.get(row.paneId)
await selected.send("Review the last commit", { target: row.target })
```

A missing runtime identity or an unconfirmed session gives `target: null`. This includes
terminals where the runtime only knows the last conversation it saw. When the host knows why
it can offer no target, the row's `targetRefusal` gives a `code` and a `message`; otherwise
it is `null`. Show the message to the person choosing, and use Terminal for that pane. A targeted send requires
the `session-target` feature and a driver that can address the selected conversation directly.
Examples include a Codex turn on a verified thread and commands bound to a specific session.

For Claude Code, Pi and Antigravity, the host decides the target itself. For Claude Code, it checks the
foreground process against its current session record. For Pi, the running extension must
confirm the selected branch of a saved session file. For Antigravity the host checks the
foreground owner and the current conversation visit before the paste and Enter. A hook report or a file path alone is
not enough, so an older host gives these agents no target. Neither does a pane on a
herdr-core machine bridge, a machine this PC's core reaches (`hc machine add`): its
processes run there, where this host cannot look. The row's `session` still
shows only what the runtime reported, and it can be empty beside a target. Treat the binding
as opaque. The host checks the selection again before the paste and before Enter. A switch
the host sees invalidates the old target, even after a return to the same conversation in
the same terminal and process. The terminal applies the bytes to the pane, so a switch in
the moment between that last check and the write is not seen. Read the conversation to
confirm where a message landed. If Enter was withheld, inspect Terminal for an unsent draft
before doing anything else.

If the host or driver cannot enforce the target, the SDK returns `session_target_unsupported`
without typing into the pane. Do not automatically retry without the target. If the target
has changed, list sessions again and ask the user to pick. A send without a target addresses
the current agent.

For a model picker, pass the `binding` returned by `model()` with the chosen model or effort.
The CLI and MCP tools take the same optional `target` and `binding` fields. In the CLI,
`--target` takes the complete JSON target from `sessions.list` and `--binding` takes the string
from `sessions.model`. Keep each with the selection that produced it.

```ts
const choices = await selected.model()
const next = choices.models.find(choice => choice.id !== choices.current.model)
if (next && choices.binding) {
	const result = await selected.setModel(next.id, { binding: choices.binding })
	console.log(result.applied)
}
```

A stale pick fails with HTTP 409. Refresh the choices before trying again. Older clients
can still submit a model or effort without a binding.

## Identify a local Codex conversation

On Linux and macOS, the first local Codex launch or resume through Ovis adds
`thread-id` to the built-in status line in `$CODEX_HOME/config.toml`. The default
folder is `~/.codex`. Ovis keeps your other items and skips an empty list or a
custom provider. Anyone who sees that terminal can see the ID, including outside Ovis.

To skip automatic setup, start the Ovis host with `OVIS_CODEX_THREAD_ID=0`.
To change the footer yourself, run `/statusline` in Codex. Ovis records the first
setup in `$CODEX_HOME/.ovis-thread-id-v1` so it won't undo your choice.
If you save `config.toml` at the instant Ovis replaces it, Ovis keeps the displaced
file as `$CODEX_HOME/.ovis-config-<uuid>.bak`. Compare it with `config.toml` to
recover any settings you changed.

On Windows, Ovis cannot confirm which conversation a local Codex terminal shows, so
`sessions.list()` gives it no target. Its row has `targetRefusal.code` `platform_unsupported`.
Run `/statusline` in local Codex and enable `thread-id` to show the ID.
When two panes show the same answer, Chat can use the visible ID to find the matching
conversation. With `/side` open, Chat checks which editor has focus. A new thread
may have no saved history until the first message.

If the full ID takes up too much space, Codex 0.178.0 supports a custom MCP status line.
On the machine running Codex, register the optional provider once with

```sh
codex mcp add ovis_footer -- ovis mcp --codex-statusline
```

Start a new local Codex session. Run `/statusline`, open **Choose a status line
provider**, select **Ovis Chat** and press Esc to leave the menu. This replaces the built-in footer with a short
`ov#` marker that changes every few seconds. To switch back, select **Default status
line** in the same menu. To remove the registration, run `codex mcp remove ovis_footer`.

Codex sends its status snapshot to the local provider over standard input. The provider
uses only the thread ID and time to generate the marker. It stores no snapshots, opens
no Ovis connection and exposes no SDK actions. The marker expires within six seconds
of generation if updates stop.

Both options help Chat read the conversation. They provide no target for sending
messages or answering approvals. If the footer disappears or a switch is in progress,
check Terminal. You can also [read a loaded conversation by ID](guide.md#faq).

## Follow Codex in an interactive shell

Set `OVIS_CODEX_SHELL=1` in the environment of the Ovis host to try direct Codex launches.
Open a new local Bash or zsh terminal on herdr-core and run `codex`. Existing shells keep their
original setup. Ovis leaves the user's startup files, aliases, and shell functions alone.
An unsupported Codex version, an unrecognized argument, a redirected command, or a shell
that replaces the startup hook can still run Codex without this integration.

For a supported launch, the terminal runs a private Codex app server and a local helper.
The helper observes which conversation the terminal actually selects, including after
`/new` and `/resume`. It keeps the current thread ID and a selection token in the launch's
private temporary directory. It stores no prompts or replies there. The launcher removes
that directory when the terminal program exits.

To reconnect after a restart, keep the same Ovis state directory and leave
`OVIS_CODEX_SHELL=1` enabled. Ovis keeps its shell identity in `shell/codex-host` so that
an older release can rewrite the shell hook without changing that identity. Ovis checks
the running terminal and the helper's selection again before it reconnects.

Fetch a new `target` from `sessions.list()` after each reconnect or conversation switch,
even when the thread ID stays the same. Discard old choices, fetch the current prompt, and
confirm the intended recipient before sending again. If the host cannot confirm the
selection, use Terminal. A visible transcript alone cannot authorize a targeted send.

## Answer a question in Chat

Run `ovis sdk call sessions.prompt --pane-id w1:p1` to read the current card.
Show the question and its options to the person making the choice. When they choose
an option, pass its zero-based index and the ID of the card they saw.

```ts
async function choose(promptId: string, optionIndex: number) {
    await live.answer({ prompt_id: promptId, option_index: optionIndex })
}
```

The CLI and MCP take the same fields inside `answer`. For example, this call sends
the second option. Replace `CARD_ID` with the ID from `prompt.id`.

```sh
ovis sdk call sessions.answer --pane-id w1:p1 --answer '{"prompt_id":"CARD_ID","option_index":1}'
```

On `prompt_changed`, fetch the new card and ask for a fresh choice. On
`outcome_unknown`, inspect the pane before taking any further action. Both prompt tools
require a driving client. Use Terminal when the agent displays an unsupported menu.

## Watch one pane

`live.events()` observes the selected PC and pane. It starts with a snapshot. A missing
pane appears as `null`. When the host supports detached watches, the stream also receives
conversation and prompt changes without attaching a terminal. After a `missed` event,
use the next snapshot and read the conversation again. A move refreshes the original
address. Select the new pane ID to follow the move. If the socket closes during recovery,
the stream raises `resync_failed`. A close before the first snapshot raises
`snapshot_failed`. A buffered status with no reliable order relative to a snapshot
counts as missed. The stream also reports a gap when a known terminal, runtime or
conversation changes while frames are buffered. It ignores malformed status frames
and lower finish counters within the same finish epoch. If the host ends the prompt watch, the stream raises
`prompt_watch_ended`. Reselect the session, reopen its stream and read the current prompt.

```ts
await using events = live.events({ signal: AbortSignal.timeout(30_000) })
for await (const event of events) {
	if (event.kind === "snapshot" && !event.pane) break
	if (event.kind === "frame" && event.frame.type === "conversation-changed") {
		console.log(await live.read({ prompts: 1 }))
	}
}
```

Closing a machine handle stops its own event streams. Closing the full client also stops
the streams on child handles.

## Resume a saved session

```sh
ovis sdk call sessions.history --workspace-id w1 --agent codex
ovis sdk call sessions.resume --workspace-id w1 --agent codex --session-id SESSION_ID
```

Pick a row with resume data. For Claude Code, pass the source pane to history and use
`--pane-id` and `--store-key` from that row's `resume.source` for resume. The SDK checks the
listing again. It returns a matching open pane or requests a new tab using the listed launch
arguments. On a new tab, check `agent_started` and `error`. Resume leaves the original pane open.

## Open and drive a web page

`browser.open` shows any http(s) address as a browser panel, beside the agent's pane by default. `place` puts it
beside a new pane split off that pane (`"split"`), in a new tab of its workspace (`"tab"`), or beside a pane or the
focused pane of a tab it names (`{ "paneId" }`, `{ "tabId" }`). The answer names the panel and the tab and pane it
stands beside, in that pane's own panel. A page on a PC's `localhost` is framed by each window that shows it; any
other site opens on this PC and is drawn by the agent browser while an agent drives it.

`browser.control` starts driving the page for an agent in a pane of this PC, from this PC itself; the panel shows
what the agent does, and the person's input there pauses it. The agent browser keeps one profile in Ovis's state
folder, so sign-ins last from one control to the next; `fresh` gives a control an empty profile of its own.

```sh
ovis sdk call browser.open --input '{"paneId":"w1:p1","url":"https://example.com/","place":"split"}'
ovis sdk call browser.control --input '{"panelId":"bp_...","paneId":"w1:p1"}'
ovis sdk call browser.read --input '{"panelId":"bp_...","controlKey":"..."}'
```

The `browser.control` answer's `cdp` is the same page's Chrome DevTools Protocol, a WebSocket on this PC's loopback
that takes the control's key in the `x-ovis-browser-key` header, for Playwright's
`chromium.connectOverCDP(url, { headers })` and other tools that speak it (`driver.cdp` in the SDK, with the header
filled in). The tool sees one browser that holds that one page: its cookie reads are refused and the cookies requests
carry are left out of the network events it hears (a script it runs in the page still sees what `document.cookie`
shows), it sends no file, opens no other page and keeps the page's 1280x800 view, and while the person holds the page
its input, navigations and scripts fail with `browser_control_paused`. The connection closes when the control ends.

The [ovis-workspace skill](../skills/ovis-workspace/SKILL.md#drive-a-page) walks an agent through it, refusals included.
Ovis installs that skill for the agents on its PC and keeps it current with the running version
([Keeping the skill at hand](agent-setup.md#keeping-the-skill-at-hand), `ovis skill status`).

## Start a worker in a visible tab

For an agent that runs inside Ovis, `sessions.self` matches its terminal or pane ID and
the current folder on the local PC. It refuses an ambiguous match or a different folder.
Run this from the original folder on the same host as the calling agent.

```ts
const own = await pc.sessions.self({
    terminalId: process.env.HC_TERMINAL_ID,
    paneId: process.env.HERDR_PANE_ID,
    cwd: process.cwd(),
})
const key = crypto.randomUUID()
const task = await pc.tasks.start({
    from: own.paneId, agent: "codex", label: "Review", key,
    prompt: "Review the current diff. Do not edit. Report the checks you ran.",
})
const latest = await pc.tasks.wait(task.id, { waitMs: 60000 })
console.log(latest.state, latest.report)
```

Keep the key before starting. If the reply is lost, submit the identical request with the same
key to the same host using the same identity. A different request with that key is refused.
`tasks.list()` and `tasks.read(id)` recover past tasks. Both the caller and the new tab run on
this PC. For a worker already open, use [tasks.assign](#reuse-a-worker-with-its-current-permissions).

By default, `tasks.start` accepts `codex`, `claude`, `agy` and `pi`. It opens one ordinary tab in the
source workspace using the harness defaults. It does not copy another tab's launch choices
or read a browser's saved permission selection. Once the host can
confirm the target conversation, it sends the prompt through the normal delegation path.
A short instruction appended to the prompt tells the worker to report the result.
If the host cannot confirm the conversation, the task ends in `needs_terminal`. Inspect
the tab in Terminal. The host never retries by sending to an unbound occupant.

Each wait returns on a question, report or end state, or after at most 60 seconds. A timeout
returns the latest state. Use `taskNeedsAttention` from `@ovis/sdk/core` to decide when to stop
waiting. A question needs the person. A task released with `tasks.cancel(id, { by: own.paneId })`
can still be running. Cancellation never closes a tab.

The worker can submit one result using its own pane ID.

```sh
ovis sdk call tasks.report --input '{"id":"TASK_ID","by":"WORKER_PANE","outcome":"completed","summary":"Ran 12 tests","artifacts":["reports/check.txt"]}'
```

The report can say `completed`, `blocked` or `failed`. It accompanies the turn state, even
when the agent cannot prove the turn ended. It is a claim to verify. Ovis checks the
worker's conversation again and treats `by` as a cooperative caller identifier. It never
opens or uploads reported paths. Review files with the existing workspace-scoped file tools.

The host keeps up to 256 native task records and 256 background task records in separate files.
Finished tasks expire from lookups 24 hours after their last update. After a restart, a background
turn with a confirmed host, thread and turn ID keeps its reservation until Ovis can confirm the
outcome. Read the task to refresh its state. A full background journal leaves native capacity available.
The private journal in the host state folder stores request digests, pane IDs, state and
worker reports. Keep credentials out of reports. After a host restart, unfinished native work
is `unknown`. Check Terminal before taking another action. Recovery does not start workers.

### Reuse a worker with its current permissions

Open an ordinary Antigravity tab in the same workspace. If you want the agent to run commands
without asking, choose **Run without asking** when launching that tab. Use this only in a
workspace you trust. Auto can still request approval for commands such as `tasks.report`.
Project trust is a separate decision. Select the same running tab for subsequent reviews.
It keeps its conversation, model and permissions. Changing launch settings later leaves the
running process alone.

For each new assignment, verify the same terminal and conversation again. Antigravity can
move from its empty start screen to a saved conversation during the first turn. Use the
selected pane ID and the complete current target from the same `sessions.list` row.

```ts
const worker = (await pc.sessions.list()).find(row => row.paneId === selectedPaneId)
if (worker?.agent !== "agy" || worker.workspaceId !== own.workspaceId || !worker.target
    || !["idle", "done"].includes(worker.displayStatus ?? worker.status)) throw new Error("Check the selected tab in Terminal")
const key = crypto.randomUUID()
const task = await pc.tasks.assign({
    from: own.paneId, to: worker.paneId, agent: worker.agent, target: worker.target, key,
    prompt: "Review the diff without editing.",
})
const next = await pc.tasks.wait(task.id, { waitMs: 60000 })
```

`tasks.assign` checks the existing selection without launching an agent or sending approval keys.
It returns a task ID just like `tasks.start`. Check the task for `needs_terminal` if the worker
is busy or has changed. A background wait or an unresolved failure also prevents reuse.
Reuse the same key and exact request after a lost response. For a plain
reply without a worker report, use [sessions.delegate](#hand-a-task-to-another-agent).

If a new Agy launch ends with `task_folder_trust`, Ovis has sent no task. Once you decide to
trust the folder, check the tab again and select it with `tasks.assign` and a new key. An
approval during a delivered task is different. Respond in the worker tab and follow the original ID.

On an owner-operated host using the [local SDK](fap-drivers.md#use-the-local-sdk), add
`borrow: "full-access"` to the same `tasks.assign` request only when you choose FAP tracking
for the existing tab. This applies to Claude Code, Codex and Antigravity. It explicitly
accepts the running agent's own permissions. The tab stays in place. A single native task
ID tracks the assignment and its report. Use `tasks.cancel(id, { by: own.paneId })` to
return control. The terminal may continue work that was already delivered.

### Run a tracked background review

Choose FAP explicitly for a new background thread. A running terminal keeps its own backend and
permissions. Open the [driver guide](fap-drivers.md) to check the local installation. A tracked
background task requires a direct owner connection to the Ovis host running your pane. A watch-only
device, a Portal or open LAN visit, and a connection through another PC cannot start one.

Run `ovis sdk call agents.harnesses` on that PC. Check `available` on the chosen harness and
surface and find `read-only` in the surface's `capabilities.presets` before requesting a review.
Examples of driver and surface pairs include `claude` with `print`, `codex` with `exec`,
`agy` with `default` and `agy-acp` with `acp-v1`. The host checks its own permission ceiling
and the selected surface again. A refusal leaves the backend and permissions unchanged.

```ts
const key = crypto.randomUUID()
const task = await pc.tasks.start({
    from: own.paneId, key, agent: "agy-acp", backend: "fap", surface: "acp-v1",
    permission: "read-only", prompt: "Review the current diff without editing. Give file and line for each finding.",
})
const result = await pc.tasks.wait(task.id, { waitMs: 60000 })
console.log(result.state, result.threadId, result.turnId, result.report?.summary)
```

The CLI and MCP use a separate tool for this opt-in. The full `createOvisClient` accepts
`fapMode: "operate"` for writes. An explicit `fapMode: "read"` blocks background writes.

```sh
ovis sdk call tasks.background --input '{"from":"YOUR_PANE","agent":"agy-acp","surface":"acp-v1","permission":"read-only","key":"UUID","prompt":"Review the diff without editing."}'
ovis sdk call tasks.wait --input '{"id":"TASK_ID","waitMs":60000}'
ovis sdk call tasks.read --input '{"id":"TASK_ID"}'
```

Ovis uses the caller's working folder. Explicit `full-access` on ordinary background workers
uses `requests: "preset"` for automatic tool decisions. Other presets and interactive terminals
use `requests: "wait"`. A driver that relays
permission questions lets a person respond from the thread view. Native folder trust and
terminal-only prompts still require a person in the relevant terminal. Keep a conversation
under one writer, especially with Antigravity. Its ACP and terminal processes can overwrite
one another's turns if both have the same conversation open.

`tasks.list` shows the journal. Use `tasks.read` or `tasks.wait` to refresh the recorded
`hostId`, `threadId` and `turnId` after reconnecting. A successful turn supplies a bounded
summary in `report`. Native workers continue to use `tasks.report` for explicit reports and
uploads. When the original turn cannot be confirmed, inspect its thread before proceeding.
An `unknown` state can mean that the host lost the receipt after dispatch.

To stop the selected background turn, use
`pc.tasks.cancel(task.id, { by: own.paneId, backend: "fap" })` or
`ovis sdk call tasks.interrupt --input '{"id":"TASK_ID","by":"YOUR_PANE"}'`. Check the
returned state. The operation leaves the thread open.

If the recorded host or turn is permanently unavailable, an owner can stop tracking an
`unknown` task with `pc.tasks.release(task.id, { by: own.paneId })` or
`ovis sdk call tasks.release --input '{"id":"TASK_ID","by":"YOUR_PANE"}'`.
This never contacts the worker. Its process may still be running. The local record and retry key
expire 24 hours after release. Check the worker independently before repeating its assignment.

For ordered alternatives, quota-aware selection, dependencies, and explicitly shared summaries
on one or more directly connected PCs, see [worker plans](worker-plans.md).

### Run two independent reviews

The [parallel reviews example](../scripts/parallel-reviews.ts) plans two independent assignments
for the same agent kind, one for `apps/host` and one for `apps/web/src`. From the root of an
Ovis checkout, preview either plan without contacting a host or spending account usage.

```sh
bun scripts/parallel-reviews.ts codex
bun scripts/parallel-reviews.ts agy --fap
```

Choose `codex`, `claude` or `agy`. Each worker starts its own conversation. To run a plan,
set `OVIS_URL` to this terminal's loopback Ovis origin and append `--live RUN_ID` to the same
command using the preview's `runId`. Live runs can consume account usage. Native workers keep
their own permission settings. The FAP example requests the `read-only` preset.

The script prints each task ID, waits once per worker in parallel and returns both results.
It exits nonzero if either report is missing or incomplete. Use the returned IDs to continue
waiting or handle questions. If a start loses its response, check `tasks.list` first and
reuse the exact request and run ID on the same host within the journal retention window.
Review each finding against the diff before integrating changes.

For a larger task tree, pass an existing Ovis task UUID as `parentId` when starting or
assigning a worker in the same workspace. The caller must have initiated the parent or be
its assigned worker. The link groups tasks in the UI. Schedule dependencies explicitly and
cancel each task separately. Only one worker should edit a given file at a time.

### Publish a small result

A worker may opt in to uploading bytes for the paths it reports. The host never opens a path
from the report. Include each upload in the original report. The combined limit is 512 KiB
before base64 encoding. Only publish files the person intends to share.

```ts
await pc.tasks.report(taskId, {
    by: workerPaneId, outcome: "completed", summary: "All checks passed",
    artifacts: ["result.txt"], uploads: [{ path: "result.txt", base64: "b2sK" }],
})
const file = await pc.tasks.artifact(taskId, "result.txt")
```

Drivers on the same PC can open **View worker report** from the Chat card. The report
contains paths, byte counts and SHA-256 digests. The bytes stay in private storage alongside
the journal until the host prunes the expired task. Retrieve a snapshot from another PC with
`client.machine(id).tasks.artifact(taskId, path)`. The operation requires owner access at the
entry PC. It returns only an explicitly published upload with a matching digest.

## Open a worker on another PC

Select the destination PC and a workspace from that PC. The launch endpoint opens a new tab
using native defaults. It accepts neither a prompt nor an existing pane as a destination.
The SDK sends an optional prompt on the caller's authorized connection after verifying the
returned selection. This keeps the original access checks on the input path.

```ts
const destination = client.machine(machineId)
const worker = await destination.sessions.spawn({
    workspaceId, agent: "codex", label: "Review", prompt: "Review the current diff",
})
if (worker.receipt?.ok) {
    const live = destination.sessions.get(worker.paneId)
    console.log(await live.read({ prompts: 2 }))
}
```

A receipt confirms submission. If `reason` is present, inspect Terminal on that PC.
Never retry a lost launch automatically. The tab may already exist. Use `sessions.list` to
check for changes before following that pane. A remote launch returns a live session.
For persistent task tracking, use `tasks.start` from a pane on the destination PC.

### Coordinate reviews on two PCs

Use [remote-reviews.ts](../scripts/remote-reviews.ts) for two independent native reviews.
Choose both machine IDs from `machines.list`, then look up each workspace on its own PC with
`workspaces.list`. Check that both working copies have the revision and diff you want reviewed.
The script sends instructions only. It does not copy source files or sign-in information between machines.

Preview the two requests offline from an Ovis checkout. Replace the four IDs below with the
selected destinations. The first reviewer checks `apps/host` and the second checks `apps/web/src`.

```sh
bun scripts/remote-reviews.ts codex HOST_PC HOST_WORKSPACE WEB_PC WEB_WORKSPACE
```

To launch, set `OVIS_URL` to the local controlling Ovis origin and append `--live RUN_ID` using
the preview's `runId`. Choose `codex`, `claude` or `agy`. This starts up to two visible tabs
and can consume account usage. Each PC gets one `sessions.spawn` call. A `submitted` result
confirms the send and leaves the tab open. For a lost response, inspect that PC's tabs.

To inspect both conversations later, use the same command and replace `--live` with `--read`.
The reader checks the machine, workspace, pane, terminal and conversation before and after
reading and matches the original review prompt. It returns a reply when the session is at rest
and the request matches. Check the worker's tab when it needs attention or the target changed.
Each call takes one sample. A reply still needs verification.

The example reserves the run ID before dispatch and saves local receipts under
`~/.local/state/ovis/remote-reviews/RUN_ID/`. Keep that private directory while recovering
the run. A second launch using that ID stops at the reservation, including after a disconnect.
Use a fresh ID only for a new assignment. These sessions do not create Ovis task records.

## Run a command on a connected PC

`machines.exec` runs a short command via herdr-core. Name the specific PC, an absolute folder
on it, and the program and arguments separately. It starts no interactive session. It requires
owner access at the entry PC and a connection that can drive the destination. It runs with the
core user's permissions. Only give this tool to a trusted agent. MCP requires the exact name
`machines.exec` in `--only`, even when `machines.*` is present.

```sh
ovis sdk call machines.exec --input '{"machineId":"builder","cwd":"/work/repo","argv":["git","status","--short"],"timeoutSeconds":15}'
```

The full client can bound concurrency across a list of selected machines.

```ts
const results = await client.machines.fanout(["builder", "test-pc"], (machine, _id, signal) =>
    machine.exec({ cwd: "/work/repo", argv: ["bun", "run", "test"], timeoutSeconds: 60, signal }),
    { concurrency: 2 })
```

Inspect `code`, `signal`, `timedOut`, `truncated`, `stdout` and `stderr` for each completed call.
Output is UTF-8. A nonzero program exit is still a fulfilled call. The default timeout is 30
seconds and the maximum is 60. An interrupted connection may leave a command running.
For `outcome_unknown`, inspect the machine before retrying.

## Keep a command running after the caller leaves

`jobs.start` runs a program in a separate herdr-core terminal on the selected PC. The core
owns the process. Disconnecting, cancelling a wait and closing the SDK leave the program
running. Keep a fresh key for each launch and use the same key with identical arguments to
recover a lost reply. Reusing the key for a different request fails.

```ts
const builder = client.machine(machineId)
const job = await builder.spawn({ key, argv: ["bun", "run", "build"], cwd })
console.log(job.id)
const result = await job.wait({ waitMs: 60000 })
console.log(result.state, result.code, result.signal, result.truncated)
```

```sh
ovis sdk call jobs.list --input '{"machineId":"builder"}'
ovis sdk call jobs.read --input '{"machineId":"builder","id":"JOB_ID"}'
ovis sdk call jobs.wait --input '{"machineId":"builder","id":"JOB_ID","waitMs":60000}'
ovis sdk call jobs.cancel --input '{"machineId":"builder","id":"JOB_ID"}'
```

Use `await builder.jobs.waitAll([buildId, testId], { waitMs: 5000, signal })` to check up to
eight jobs on the same PC in parallel. Duplicate IDs share a wait. Results stay in input order,
and a job can still be running at the deadline. A failed request rejects the batch. You can
check the same IDs again without spawning new jobs. Cancelling a wait leaves the jobs running.
On a PC without job support, `exec_unsupported` leaves the terminal untouched.

`jobs.list` shows the most recently observed states. After reconnecting, use
`builder.jobs.get(jobId)` to read status, output, wait or cancel. Each wait lasts up to 60
seconds. A finished job reports the program's exit status. The output combines both streams
in a terminal snapshot, limited to 500 history lines and 16,384 characters. Keep secrets out
of command arguments and output. The private journal records a command digest and the final
output tail on observation. A host restart marks unfinished jobs unknown until the next
read can confirm their core and terminal identity. Ovis never relaunches them automatically.

The journal holds up to 128 jobs. Finished results expire from lookups after 24 hours.
Use `jobs.read` to refresh running entries or retry a missing final output. If a terminal has
disappeared or its identity changed, check Terminal before acting. When the original core
confirms a terminal is missing, its row can be reclaimed at capacity. A private marker
reserves the old key so a late retry cannot run the job again. Cancellation ends only a matching job process.
The underlying terminal history follows herdr-core's own retention policy.

### Agent guides and verification

`ovis sdk guide` lists the six guides built into the CLI. Use `ovis sdk guide machines` for
command examples and `ovis sdk guide recovery` for a lost response. MCP grants for
`sessions.spawn`, `tasks.assign`, `tasks.background`, `tasks.interrupt`, `tasks.release`, `tasks.artifact`,
and each `jobs.*` tool require the exact tool names in
`--only`. A wildcard alone will not enable them.

[The live matrix](live-agent-matrix.md) supports a single ordered pair or the complete set.
`bun scripts/native-agents-live.ts` reports local prerequisites without launching agents.
On a disposable test PC with signed-in Claude Code, Codex and Antigravity, set
`OVIS_MATRIX_URL` to a dedicated loopback Ovis origin with no terminals or tasks.
Configure its own CLI and skills to use that host. Set `OVIS_MATRIX_TOKEN` only for a host
that requires it. Running with `--live` uses the accounts and creates a workspace for each
of nine ordered pairs unless a single pair was selected. A failure stops the run. The caller must ask the worker to read a fresh challenge and collect
its report. A case passes only when the report and the caller's output file both match.
The script leaves its temporary workspaces and logs for inspection. Dispose of the test host
afterward. A missing login or an unconfirmed conversation can require human attention.

## Hand a task to another agent

An agent in an Ovis pane can give a task to the agent in another open pane. Pass your own pane as `from`, the
target pane as `to`, and a key of your own. The host both panes run on makes the task whole: it pins the target's
conversation, sends the task once as a Chat send bound to that conversation, and answers once that send ended. A
`target` from `sessions.list` is optional: with one, a pane that shows another conversation by now is refused
(`pending_target_changed`). For a new agent, open its tab first (`tabs.create`) and delegate once
`sessions.list` confirms its target.

```ts
const task = await pc.sessions.delegate({ from: "w1:p1", to: "w1:p2", message: "Add a test for parse()", key: crypto.randomUUID() })
const [now] = await pc.sessions.delegations({ id: task.id, since: task.updated_at, waitMs: 60_000 })
await pc.sessions.cancelDelegation(task.id, { by: "w1:p1", takeBack: true })
```

The host knows panes by their terminals, which herdr keeps when it moves a pane. The same key with the same request,
from the same delegating terminal, answers that task and never sends again, also after a lost answer, a
conversation switch or a move of either pane since. It remembers a key for 24 hours after its task ended (at most
4096 keys, the oldest going first); another request under it is refused (`delegation_key_reused`). A task back to
its delegator, directly or through other panes, is refused by terminal too (`delegation_loop`).

The task's `state` follows that send's own task receipt: `sent`, `accepted`, `working`, then `done`, `failed`,
`cancelled`, `released` or `unknown`. Codex names its turn, so its task ends as the turn does. Claude Code, Pi and Antigravity
name none: their task follows the pane's status, and ends `unknown` when that turn is over. Read the target's
conversation for the result. `waiting` means the target asks its person something. A task left without a change
ends `unknown` after ten minutes (two hours while it runs); a target pane that closes or exits ends its tasks.

Only Codex, Claude Code, Antigravity and Pi take a task: their plain Chat text can be bound to one conversation. Any other pane
(OpenCode or a shell), or one with no confirmed conversation, is refused before anything is sent
(`delegation_target_required`): use its Terminal.

The send carries the asker's own access: a device revoked, or no longer allowed to drive, before the paste or Enter
types nothing. A delegator that closes before its task was typed takes the task along (`cancelled`).

A cancel never touches the target. A task not typed yet is stopped where it is (`cancelled`: nothing was typed).
A task already typed is `released`: the delegator stops waiting on it, while the target goes on; its person, or the
target agent itself, ends that turn in its terminal. A cancel that lands between the paste and Enter may leave the
text in the target's input box: the task then ends `unknown`.

A delegated task restricts no input to either pane: a person, another agent or a script may still type, answer or
send there. Only the delegator's pane (`by`) or a person's page may cancel a task (`delegation_not_delegator`); the
SDK names itself to the host with the `x-ovis-client` header, and `from` and `by` are panes the caller names
itself, so this check keeps honest agents apart and proves nothing. Both panes' Chat show the task as a card with
Cancel until it is over. A task is made and cancelled only on the PC both panes run on: a machine-scoped client
(`createNativeClient(..., machineId)`) reads another PC's tasks, and its delegate and cancel are refused
(`delegation_remote_unsupported`), also when another PC passes them on. Right before a task is recorded or cancelled
the host checks the caller's access again (a device revoked or made watch only meanwhile changes nothing:
`delegation_access`) and that the delegating pane is still open (`delegation_closed`). The host keeps tasks in memory,
and runs nothing while there is none.

## Connect another tool

`ovis mcp --stdio --only 'sessions.*'` exposes session tools except the two prompt tools.
Add `--read-only` to expose only `sessions.self`, `sessions.list` and `sessions.read`.
MCP requires each prompt tool by its exact name in `--only`, even when a wildcard
matches. To let a client show questions and send a person's chosen answer, run

```sh
ovis mcp --stdio --only 'sessions.list,sessions.read,sessions.prompt,sessions.answer'
```

Grant `sessions.answer` only to clients you trust to submit approvals. A prompt ID
identifies the displayed card. It cannot tell the host who made the choice.

For a [tracked background task](#run-a-tracked-background-review), use `pc.tasks.start`
with `backend: "fap"`. For direct thread operations use `client.agents` and the `agents.*` tools. An orchestrator
that uses the FAP Link interface can opt into the SDK's Ovis extensions on a host with FAP enabled.

```ts
import { createOvisLink } from "@ovis/sdk/fap"

const link = createOvisLink({ url: process.env.OVIS_URL!, token: process.env.OVIS_TOKEN })
try {
	console.log(await link.hello())
	console.log(await link.call("thread_list", {}))
	console.log(await link.call("ovis_session_list", {}))
} finally {
	await link.close()
}
```

The adapter defaults to read access. Request `fapMode: "operate"` for writes. Check the
operations returned by `hello()`. Supported `sessions.NAME` tools appear as `ovis_session_NAME`.
Prompt cards and pane events are available through the native SDK. Use the link's tools
without `machineId`. The result contains the native reply under `value`. The adapter translates
these extensions locally. The host's raw `/ws/fap` operations stay unchanged. Standard thread
calls and subscriptions still use the FAP host.
