# Using the Ovis SDK

Use the installed CLI from a shell. Run `ovis sdk list` to discover tools and
`ovis sdk describe jobs.start` to check the input schema of the installed version.

Inside an Ovis checkout the TypeScript client can combine calls in one Bun script.
Use the preconfigured address and credentials. Never print either token.

```ts
import { createOvisClient } from "@ovis/sdk"

await using client = createOvisClient({
  url: process.env.OVIS_URL!,
  ...(process.env.OVIS_TOKEN ? { token: process.env.OVIS_TOKEN } : { deviceToken: process.env.OVIS_DEVICE_TOKEN }),
})
const me = await client.sessions.self({
  terminalId: process.env.HC_TERMINAL_ID || undefined,
  paneId: process.env.HERDR_PANE_ID || undefined,
  cwd: process.cwd(),
})
console.log(me.paneId, me.workspaceId)
```

For a visible worker, use `client.tasks.start({ from: me.paneId, agent, key, prompt })`.
Use `tasks.assign` with the selected `to` and `target` for an existing tab.
Save the request key before submitting.

```ts
const key = crypto.randomUUID()
const worker = await client.tasks.start({
  from: me.paneId, key, agent: "agy",
  prompt: "Review this diff without editing. Report findings with file and line.",
})
const next = await client.tasks.wait(worker.id, { waitMs: 60000 })
console.log(next.id, next.state, next.waiting, next.report?.outcome)
```

In a program the host ends one `wait` after a minute at most. It answers at once while the task has a prompt or a report, so
deal with that first, and call it again only while the task runs without one. The request itself has no limit: pass a `signal`
if a host that stops answering must not hold your program. In a shell, `ovis sdk follow ID...` does all of that for your tasks.

Read `ovis sdk guide orchestration` for parallel reviews. For two independent scopes,
submit both before waiting and keep each task's ID, key and outcome separate.

For a long program on a named machine, save a fresh request key before starting.
Keep the job ID with that machine ID. The caller can close and reconnect.

```ts
const pc = client.machines.get(machineId)
const job = await pc.spawn({ key, cwd, argv: ["bun", "run", "build"] })
console.log(job.id)
const result = await job.wait({ waitMs: 30000 })
if (result.state === "finished") console.log(result.code, result.truncated)
```

Recover a handle with `pc.jobs.get(jobId)`. Use `result()` for a status and terminal tail,
`status()` for just the status, or `output()` for the text. Read the machines guide before
using more than one PC. The native client in `@ovis/sdk/core` supports these jobs.
