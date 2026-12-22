# Recovering work

Recover your own work without asking. A missing answer can mean that the action already happened, so look before you write.

| What happened | What to do |
| --- | --- |
| A call lost its reply | Look up the original task or job by its ID on the same PC. Without an ID, send the exact same request with the same key, parent and identity, within the journal's 24 hours. |
| `ovis sdk follow` was cut off, or its output was lost | Run the same command again. It keeps nothing, and reads the tasks as they are now. |
| `jobs.wait` timed out | The work still runs. Wait again on the same ID. |
| Ovis restarted (`host_restarted`) | Its workers run on. `ovis sdk follow` with the same IDs follows them by their panes. They can still report. If a report is refused, read the worker's reply. |
| A task reads any other `unknown` | It may have been sent. Read the worker's conversation. If your prompt is a turn there, follow it to its end. If it is still in the input box, see [below](#a-prompt-left-in-the-box). Never send it to a second worker. |
| A worker's agent ended in the middle of the work (`task_worker_gone`) | Read what it left in its folder first. Start a new agent there with that state in its brief. |
| `tasks.cancel` or a closed view | The worker may still run. Check before you take over its files. |
| A delegated session was cancelled after it was sent | It is released and still works. Read its conversation before you do the same work. |
| A job on a restarted core, or a terminal you cannot verify | Leave it, and put it in the person's message. |

For a job, `jobs.list` has the last known states and `jobs.read` a fresh one. A cut-off tail is partial evidence: check the
exit code, signal and expected files before you call a build successful.

A question, an approval or an unclear conversation is no lost reply: `ovis sdk guide orchestration`.

## What an error means

| `kind` or `code` | What to do |
| --- | --- |
| `unreachable` | `ovis status` says whether this terminal's Ovis runs, and where. When it does not, tell the person: starting or restarting it is theirs. |
| `unauthorized`, `token_required` | This Ovis wants a token your environment does not hold. Tell the person. |
| `forbidden` with `read_only` | Your connection may only watch. Report what you read. |
| `conflict` with `layout_not_saved` | The split's shell started but its place was not saved. Run `terminals.list`, and do not split again. |
| `not_found` with `unknown_tool` | The installed `ovis` is older than this skill. `ovis sdk list` shows what it has. |
| `workspace_not_found`, `pane_not_found` | The layout changed since your read. Read again, and do not pick another target. |
| `timeout`, `outcome_unknown` | The change may have happened. Run `terminals.list` and see. For a task, see above. |

## A prompt left in the box

A task can read `unknown` because its prompt was typed and not submitted. You may press Enter once, and only in a tab **you
opened in this run**, whose pane ID your own call returned. A tab the person opened or chose goes into their message. The
key itself checks nothing, so any doubt ends this, and the prompt is not sent again.

1. Read `sessions.list`. The pane, `terminalId`, agent and `target` are the ones you assigned to, and the worker is idle.
2. Read the conversation with `sessions.read` back to before the assignment, passing its `cursor` as `before` as far as that
   takes. When your prompt is a turn anywhere, it was delivered: follow the task instead.
3. Read the live screen. `detection` is what the agent draws now, even when someone scrolled up:

   ```sh
   ovis sdk call terminals.read --input '{"paneId":"WORKER_PANE","source":"detection"}'
   ```

   Go on only when the input box holds your prompt from its first to its last word (the line Ovis adds with the task ID
   included) and nothing else, and no question, approval, trust prompt or menu is open. A collapsed `[Pasted text]`, a box
   cut off by the screen, or one extra word is not proof.
4. Do step 1 and the read of step 3 again, right before the key. When both are unchanged, press it once:

   ```sh
   ovis sdk call terminals.keys --input '{"paneId":"WORKER_PANE","keys":["enter"]}'
   ```

5. Confirm in `sessions.read` that your prompt is now a turn, then follow the same task ID and the report file. The task
   can stay `unknown` while the worker works.

If one Enter changed nothing, leave the box as it is and name the tab in the person's message. Never press it twice, clear
the box or type over it.
