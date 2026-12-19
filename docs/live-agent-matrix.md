# Verify a handoff with real accounts

Run the native matrix on a disposable test PC. The live command spends account usage
and leaves its new workspaces, agents and temporary files on that PC. Never use a
personal server or change a harness's permissions to get a passing result.

## Preflight

```sh
bun scripts/native-agents-live.ts
bun scripts/native-agents-live.ts --caller codex --worker agy
bun scripts/native-agents-live.ts --reuse-agy
```

The default plan lists all nine ordered pairs of Claude Code (`claude`), Codex (`codex`)
and Antigravity (`agy`), including same-harness handoffs. Supply both selectors for
one pair. Preflight only looks up those executables and checks the spelling of the host
address. It sends no requests, verifies no sign-in and starts no agent.

With `--reuse-agy`, each agy worker starts in a separate ordinary tab in the caller's new
workspace before the caller receives its request. The caller must use `tasks.assign` on
that exact tab. Other workers still use `tasks.start`. A single-pair selection with this
flag must name agy as the worker. The runner itself passes no permission flags. An operator
testing an explicit permission choice should record the launch choice and any approvals.

## Live run

Sign in to each selected harness on the test PC, install the current Ovis workspace
skill, and configure the agents' Ovis tools to use the dedicated host. Its terminal
roster and task journal must both start empty. Use the literal host `127.0.0.1` over HTTP or HTTPS
with an explicit non-default port. The runner rejects `localhost` and other aliases. Supply `OVIS_MATRIX_TOKEN` in the environment only
when the host requires it. Keep credentials out of the URL.

```sh
export OVIS_MATRIX_URL=http://127.0.0.1:7419
bun scripts/native-agents-live.ts --caller codex --worker agy --live
```

Inspect the single case before using `bun scripts/native-agents-live.ts --live` on a
fresh test host for all nine. To exercise selected agy tabs throughout the same run, use
`bun scripts/native-agents-live.ts --reuse-agy --live`. Only a single run with all nine
reports and matching caller files counts as a complete pass. The runner honors the developer machine's test restriction.
One case gets up to three minutes. The caller must delegate to one visible native worker,
collect its report and write the returned value to `received.txt`. The report and file
must match the fresh challenge in that workspace. A pending approval, unverified pane
or failed launch stops the run. Inspect the workspace in Terminal before deciding
what to do. The runner never answers a question or retries a write.

Preflight always prints JSON. Once live setup begins the runner also prints each attempted
pair and a summary with counts of passed, failed and skipped pairs. A failed preflight for a requested live
run starts zero pairs. Exit 0 means preflight completed or all selected live pairs passed.
Exit 1 means a live prerequisite or pair failed. Invalid arguments exit 2. Dispose of the
isolated test host when finished.
