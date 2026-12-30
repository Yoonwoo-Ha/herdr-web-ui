# Another PC

Use `machines.list` to identify the PC the person named. Pass its `machineId` on every
machine-scoped call. Keep IDs with their PC. Never substitute a local operation for an
unreachable target.

For a short command on herdr-core, use an absolute working directory. Check both
output streams, exit code, timeout and truncation. Keep secrets out of arguments.

```sh
ovis sdk call machines.exec --input '{"machineId":"PC_ID","cwd":"/work/repo","argv":["git","status"]}'
```

For longer commands use `jobs.start` with a new key. Save the job ID. A timeout in
`jobs.wait` leaves the job running. Check `jobs.read` before considering another run.

For a visible worker choose the workspace from `workspaces.list` on that PC.
Tracked delegation needs a coordinator on that PC. A spawn opens a tab without
creating a local task. Inspect it before retrying a lost reply.

```sh
ovis sdk call sessions.spawn --input '{"machineId":"PC_ID","workspaceId":"WORKSPACE_ID","agent":"claude","label":"Review","prompt":"Review the diff without editing."}'
```
