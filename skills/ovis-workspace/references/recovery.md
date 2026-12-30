# Recovering work

An unanswered write may have succeeded. Read the task or job on the original PC.
For `tasks.start`, `tasks.assign` and `jobs.start`, reuse identical input and the
original key only within the journal's 24-hour retention window. An expired key can
launch new work. If the record is missing or expired, inspect the original worker
or output before resubmitting. Check the effect of other writes before retrying.

| Event | Recovery |
| --- | --- |
| `ovis sdk follow` was cut off | Run the same follow command with the same IDs. |
| `jobs.wait` timed out | Read or wait on the same job ID. It may still run. |
| `host_restarted` | Follow the same task IDs. Workers can continue on their panes. |
| `task_worker_gone` | Read the worker's folder and report before starting a replacement. |
| A task is `unknown` | Read its conversation and input box. Never send the prompt twice. |
| A closed view or `tasks.cancel` | Check the task state before taking over files. |
| A job or terminal cannot be verified | Leave it unchanged and tell the person. |

## Ovis restarts during a call

The SDK handles restart waits. After `outcome_unknown`, perform the read named
by the error. Never repeat a delegation on the strength of an in-memory key.

| Error | Action |
| --- | --- |
| `unreachable` | Read `ovis status`; starting Ovis is the person's action. |
| `unauthorized`, `token_required` | Tell the person that credentials are required. |
| `network_forbidden` | Report the blocked connection; do not change the sandbox. |
| `read_only` | Watch and report. Do not write. |
| `layout_not_saved` | List terminals and do not split again. |
| `unknown_tool` | Run `ovis sdk list`; the installed surface is older. |
| `workspace_not_found`, `pane_not_found` | Read the layout again and do not choose another target. |
| `timeout`, `outcome_unknown` | Read the named state before any retry. |

## A prompt left in the box

Only in a tab you opened this run, use `sessions.list` to confirm the same idle
worker and target. Check `sessions.read` back to the assignment. If the prompt
already appears as a turn, follow that task. Otherwise read the live screen, even
when the visible viewport is scrolled.

```sh
ovis sdk call terminals.read --input '{"paneId":"WORKER_PANE","source":"detection"}'
```

Repeat the identity and live screen checks immediately before pressing Enter once.
Require the complete, unchanged unsent prompt including the task ID, with no other
text, card or menu. If anything is unclear, leave the tab for the person.
