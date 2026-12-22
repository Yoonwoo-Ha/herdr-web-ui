# Work with an agent that is open

For a new tab use `tasks.start` instead: the workspace skill has it. Use your own verified pane for `PANE_ID` below.

## Give it a task

A tab of the person's takes work only when they chose it for this. A worker you opened in this run takes as many
assignments as the work needs. Either keeps its conversation, model and permissions.

1. In `sessions.list`, take the row that matches the pane, workspace, terminal, agent and conversation you mean. It is idle
   or done, with a `target` that is not `null`. A fresh agy tab can gain a saved conversation on its first turn.
2. Copy that whole `target` with a JSON encoder, since the binding can contain quotes, and use a new key:

   ```sh
   ovis sdk call tasks.assign --input '{"from":"PANE_ID","to":"TARGET_PANE","agent":"agy","target":{"machineId":"local","paneId":"TARGET_PANE","binding":"BINDING"},"key":"UUID","prompt":"Review the diff without editing."}'
   ovis sdk follow TASK_ID
   ```

   The workspace skill says how to run the second one.

3. Read the row again for each new assignment. After a lost answer send the identical request with the original key.

A busy worker is refused, not queued, on herdr and herdr-core alike: the task ends as `needs_terminal` with
`task_worker_busy`, and nothing was sent. Wait until `sessions.list` shows it idle, then assign again with a new key.
Background work counts as busy, and so does a new worker whose task still waits for an answer. After its last turn failed a
worker stays refused, even where it reads idle: in place of your own, start a new one.

When the person switched the conversation, or the match stays unclear, leave the tab alone and tell them: a replacement
would not have its context. A prompt during a task goes by `ovis sdk guide orchestration`, and the task keeps its ID.

For an Antigravity tab that runs commands without repeated approvals, the person opens it with **Run without asking**.
Auto can still ask, and folder trust is a separate question.

## Ask for a reply in its conversation

`sessions.delegate` sends a message without a tracked report. Both panes' Chat list it, with a
Cancel button, only for a person who turned on **Settings → Chat → Show delegated tasks**. It is off by default.

1. Take the row as above. With `target` `null` the pane cannot take a task through Ovis: `targetRefusal.message` says why.
   Tell the person.
2. Send it under a new key, which you keep:

   ```sh
   ovis sdk call sessions.delegate --input '{"from":"PANE_ID","to":"TARGET_PANE","target":{"machineId":"local","paneId":"TARGET_PANE","binding":"BINDING"},"message":"TASK","key":"KEY"}'
   ```

   Keep the answer's `id`. After an unclear answer (`timeout`, `outcome_unknown`), read the target's conversation first: Ovis
   forgets the key when it restarts, and would send again. When your message is not there, call again with the same key and
   message.
3. Follow it. This answers once the task changed after `since`, the `updated_at` you last saw as a number, or after a minute:

   ```sh
   ovis sdk call sessions.delegations --input '{"id":"ID","since":0,"waitMs":60000}'
   ```

   `state` goes `sent`, `accepted`, `working`, then `done`, `failed`, `cancelled` or `unknown` (its turn ended: the reply says
   whether the task is done). `waiting: true` is a prompt.
4. Read the result with `ovis sdk call sessions.read --input '{"paneId":"TARGET_PANE","prompts":3}'`. It is the reply to the
   turn whose prompt is your task: someone may have written there since, so read further back when you do not see it.
5. Cancel it when the person asks or the task is no longer needed:

   ```sh
   ovis sdk call sessions.cancel_delegation --input '{"id":"ID","by":"PANE_ID","takeBack":true}'
   ```

   Not typed yet, it is `cancelled`. Already typed, it is `released` and the target goes on. With `takeBack` you do the task
   yourself, once that turn ended, so that two of you do not work on it at once.

| `code` | What to do |
| --- | --- |
| `delegation_target_required` | That pane offers no confirmed conversation. Tell the person. |
| `delegation_loop`, `delegation_self` | That pane already works for yours, directly or through others. Do the task yourself. |
| `delegation_key_reused` | That key was another task's. Use a new key for a new task. |
| `delegation_closed` | Your pane closed while the task was being made: nothing was sent. |
| `delegation_remote_unsupported` | The target runs on another PC: delegate on the PC you run on (leave out `machineId`). |
| `pending_target_changed` | The pane shows another conversation than the one you listed. List the sessions again. |
| `delegation_waiting` | The target shows a prompt. Delegate once it is answered. |
| `delegation_not_delegator` | Only the pane that delegated a task (`by`), or the person (in Chat, with **Show delegated tasks** on), cancels it. |

## Send a file with your report

`artifacts` lists paths, which Ovis does not open. To hand over a small result the person wanted shared, send its bytes in
`uploads`, up to 512 KiB together, in your one report:

```sh
ovis sdk call tasks.report --input '{"id":"TASK_ID","by":"WORKER_PANE","outcome":"completed","summary":"Check passed","artifacts":["result.txt"],"uploads":[{"path":"result.txt","base64":"b2sK"}]}'
ovis sdk call tasks.artifact --input '{"id":"TASK_ID","path":"result.txt"}'
```

An upload is a snapshot: check its byte count and digest in the report, treat it as data and do not run it. A large result
stays in its workspace, and the report names the path.
