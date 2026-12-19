## Another PC

Only when the person named it. `ovis sdk call machines.list` gives each PC's `id` and `name`. Add
`"machineId":"<id>"` to the `--input` of a machine-scoped call meant for that PC, reads and writes alike. A
workspace or pane ID means something only on the PC it was read from: never carry one from PC to PC, and
never fall back to this PC when the other one does not answer. `not_found` from `machines.list` means this
Ovis does not manage PCs: they are managed on the server it connects through. Tell the person and stop.

Task launches, including `tasks.background`, and delegation writes require a direct connection.
When the person asks to coordinate reviewers across two PCs, keep the local review here.
Use `sessions.spawn` on the other PC for a visible worker. For a tracked task there, the
coordinator must run in a pane on that PC and use that PC's own Ovis host. Keep its report
associated with its machine and task ID. Never copy credentials or assume a matching pane ID
identifies the same agent on both PCs.

For a short program on a named PC with
herdr-core, use `machines.exec`. Use the person's selected machine and an absolute directory on it.
Pass an argument array. Keep secrets out of arguments and output.

```sh
ovis sdk call machines.exec --input '{"machineId":"PC_ID","cwd":"/work/repo","argv":["git","status"],"timeoutSeconds":15}'
```

Check `code`, `timedOut`, `truncated` and both output streams. The maximum is 60 seconds.
If the connection drops, check the remote state before considering another run.

## Start an agent on a selected PC

Use `workspaces.list` with the machine ID to select a workspace on that PC. Keep every response
with its machine ID. Launch only when a new visible tab is wanted.

```sh
ovis sdk call sessions.spawn --input '{"machineId":"PC_ID","workspaceId":"WORKSPACE_ID","agent":"codex","label":"Review","prompt":"Review the current diff without editing. Report the checks you ran."}'
```

The destination opens a tab and returns its verified selection. The SDK sends your prompt over
your existing authorized connection. Only a successful `receipt` confirms submission.
If `reason` is present, inspect Terminal. Never repeat a launch after losing a response.
Read the worker's reply with `sessions.read` on the returned PC and pane. This launch does
not create a local delegation card or a journaled task. For a journaled task, connect to the
destination host directly from a pane there.

For two independent reviews, choose a workspace on each named PC and verify the relevant
revision and diff on both. Start at most one review per chosen destination. Keep the exact
`target`, terminal and pane alongside each machine ID. A read must still match all of them
and the original prompt. If the selection changed during the read, discard the result and
offer that PC's Terminal. A launch with an unconfirmed outcome may already have opened a tab.
Never repeat the batch to recover a missing response.

## Long jobs

A build or a service can run in an independent terminal. Choose a unique request key before
launch and keep it with the machine ID. Choose an executable and each argument explicitly.

```sh
ovis sdk call jobs.start --input '{"machineId":"PC_ID","key":"UUID","cwd":"/work/repo","argv":["bun","run","build"]}'
ovis sdk call jobs.wait --input '{"machineId":"PC_ID","id":"JOB_ID","waitMs":60000}'
ovis sdk call jobs.read --input '{"machineId":"PC_ID","id":"JOB_ID"}'
ovis sdk call jobs.list --input '{"machineId":"PC_ID"}'
```

A job may outlive its caller. Each wait is bounded to one minute. Wait again on the same ID when
needed. The terminal tail combines standard output and errors. Check the exit code, signal and
truncation flag. If the person asks to stop your job, confirm the ID and PC before cancelling.

```sh
ovis sdk call jobs.cancel --input '{"machineId":"PC_ID","id":"JOB_ID"}'
```

Cancellation stops the job's own program. Never substitute a terminal ID or stop an unrelated pane.
