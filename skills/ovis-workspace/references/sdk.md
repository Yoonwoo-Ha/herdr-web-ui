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
Use `tasks.assign` with the selected `to` and `target` for an existing tab. When the person
requests FAP, confirm the harness and surface with `client.agents.harnesses()`, then opt in
on that task. Keep the UUID before submitting the request.

```ts
const key = crypto.randomUUID()
const worker = await client.tasks.start({
  from: me.paneId, key, backend: "fap", agent: "agy-acp", surface: "acp-v1",
  permission: "read-only", prompt: "Review this diff without editing. Report findings with file and line.",
})
const next = await client.tasks.wait(worker.id, { waitMs: 60000 })
console.log(next.id, next.state, next.waiting, next.report?.outcome)
```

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
using more than one PC. The native client in `@ovis/sdk/core` supports these jobs without FAP.
