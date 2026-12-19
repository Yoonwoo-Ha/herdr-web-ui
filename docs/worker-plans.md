# Coordinate background workers

Use a worker plan when the person wants background work on specific Ovis hosts and has
approved the methods each assignment can use. For an existing terminal, use
[`tasks.assign`](sdk-sessions.md#reuse-a-worker-with-its-current-permissions). For a single
background turn, use [`tasks.start`](sdk-sessions.md#run-a-tracked-background-review).

A plan lives in the caller's process. It collects the results of multiple local task journals.
Supply a separate, directly authenticated client for each PC. The plan never accepts a URL,
credential or launch command in a step. It never changes the sign-in or privileges of a host.

## Two reviewers and a summary

The following example assumes the selected agent runs in a terminal on the same PC as `client`.
It requests read-only access throughout. The person approves both review methods and the
specific handoff of their summaries to the final worker before execution.

```ts
import { createWorkerPlan, type OvisClient } from "@ovis/sdk"

async function review(client: OvisClient, runId: string) {
    const cwd = process.cwd()
    const own = await client.sessions.self({
        terminalId: process.env.HC_TERMINAL_ID, paneId: process.env.HERDR_PANE_ID, cwd,
    })
    const { host_id: hostId } = await client.fapLink().hello()
    if (!hostId) throw new Error("Check the connected FAP host")
    const here = { client, hostId, cwd, from: own.paneId, terminalId: own.terminalId, workspaceId: own.workspaceId }
    const codex = { agent: "codex", surface: "exec" }
    const claude = { agent: "claude", surface: "print" }
    const agy = { agent: "agy", surface: "default" }
    const plan = createWorkerPlan(runId, [
        { id: "web", pc: "here", choices: [claude, codex], permission: "read-only",
          prompt: "Review the frontend diff. Report regressions with file and line." },
        { id: "host", pc: "here", choices: [codex, claude], permission: "read-only",
          prompt: "Review the server diff. Report regressions with file and line." },
        { id: "summary", pc: "here", choices: [agy], permission: "read-only",
          after: ["web", "host"], reportsFrom: ["web", "host"],
          prompt: "Compare the two reviews. List confirmed findings separately from open questions." },
    ], new Map([["here", here]]))
    const results = await plan.advance({ waitMs: 60_000 })
    return { plan, results }
}
```

Use a fresh UUID for `runId`. Each step uses a stable request key made from that ID and its
step ID. Constructing a plan validates its dependencies without contacting any PC. Calling
`advance` checks candidate methods and starts eligible steps. Call `plan.snapshot()` for a
local view, or `await plan.advance({ waitMs: 60000 })` to continue after answering a question.
Each call uses one shared wait budget plus time for discovery and transport.

For two PCs, add a second entry to the map and use its name in the desired steps. Obtain its
host ID and pane identity from that PC. Use a local delegating pane the person designated
on each host. Ovis rechecks the host ID, terminal, workspace and current directory before
creating a worker. A proxy from `client.machine(id)` cannot submit tracked tasks on another
PC. For a visible remote launch over an existing PC connection, use
[the remote review example](../scripts/remote-reviews.ts).

## Selection, sharing and recovery

- `choices` is ordered. A choice can specify an exact model. Omit it to use the selected
  method's default. Only listed, available, local background methods with the requested
  permission are eligible. The host also enforces its own permission ceiling.
- To enable quota-based selection, supply `activeQuotaKey(choice)` on that destination. Return
  the Ovis usage key only when you can independently identify the subscription used by that
  exact method. Return `undefined` when unsure. The public host reports sign-in kind but does
  not promise account identity. A fresh exhausted plan-wide quota can rule out a candidate
  only for a matching subscription with no reported extra capacity. Missing, stale and model-specific
  observations cannot prove the account is exhausted. A quota report never changes a running assignment.
- `after` waits for a successful report on the original host, thread and turn for every
  prerequisite. Only `reportsFrom` forwards summaries. It must be a subset of `after`.
  Explicit sharing can send data across PCs. Keep secrets out of reports. No file is opened.
- A plan has at most 32 steps and four outstanding workers. A blocked or uncertain worker
  continues to count against that limit. Answer a question in its own thread.
- If a start loses its response, the plan holds that step. Inspect `tasks.list` on the named PC.
  If a known task cannot be read, the next advance reads the same ID. It never launches a
  replacement. A failure holds its dependents. Decide whether to create new work only after
  checking what actually ran.
- Save the task IDs and their PC names for recovery if the caller exits. The journals stay
  with their hosts. Use `tasks.read` and `tasks.wait` on the original clients. Rebuilding a
  plan after its keys expire or pointing it at different hosts can create new assignments.
