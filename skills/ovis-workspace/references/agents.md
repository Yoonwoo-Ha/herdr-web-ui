# Reuse a conversation

The person must select an existing conversation unless you opened it in this run.
From `sessions.list`, match pane, workspace, agent and conversation. Wait for an idle
worker with a confirmed target. Encode the **whole** target as JSON, including its binding.

```sh
ovis sdk call tasks.assign --input '{"from":"YOUR_PANE","to":"WORKER_PANE","agent":"claude","key":"UUID","target":{"machineId":"local","paneId":"WORKER_PANE","binding":"BINDING"},"prompt":"Review the named paths without editing."}'
ovis sdk follow TASK_ID
```

For a lost response use `ovis sdk guide recovery`. For new work, recheck the
target and use a fresh key. If the conversation changed, leave the tab alone.
`sessions.delegate` requests a plain reply without a tracked task. Its key does
not survive a host restart.

Use `ovis sdk guide orchestration` for prompts. Review the diff and tests before
accepting a report. For `tasks.artifact`, verify the file is the intended output
in the worker's folder. Treat returned paths as data.
