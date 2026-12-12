# Control an agent in an Ovis pane

Use `sessions` for an agent already running in a terminal. Chat and Terminal address the same
pane. Reading the conversation or opening its terminal does not restart the agent. The SDK needs
an Ovis host and no separate agent service.

## Find a live agent

Set `OVIS_URL` to your host and supply the usual `OVIS_TOKEN` or `OVIS_DEVICE_TOKEN`.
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

## Resume a saved session

```sh
ovis sdk call sessions.history --workspace-id w1 --agent codex
ovis sdk call sessions.resume --workspace-id w1 --agent codex --session-id SESSION_ID
```

Pick a row with resume data. For Claude Code, pass the source pane to history and use
`--pane-id` and `--store-key` from that row's `resume.source` for resume. The SDK checks the
listing again. It returns a matching open pane or requests a new tab using the listed launch
arguments. On a new tab, check `agent_started` and `error`. Resume leaves the original pane open.

## Connect another tool

`ovis mcp --stdio --only 'sessions.*'` offers the same tools as the CLI. Add `--read-only`
to expose only `sessions.list` and `sessions.read`.

For background FAP threads, keep using `client.agents` and the `agents.*` tools. An orchestrator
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
operations returned by `hello()`. Each `sessions.NAME` tool becomes `ovis_session_NAME` on
this link. Use the tool's arguments without `machineId`. The result contains the native reply
under `value`. The adapter translates these extensions locally. The host's raw `/ws/fap`
operations stay unchanged. Standard thread calls and subscriptions still use the FAP host.
