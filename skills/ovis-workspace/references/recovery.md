# Recovering work

Recover your own work without asking. A missing answer can mean that the action already happened, so look before you write.

| What happened | What to do |
| --- | --- |
| A call failed while Ovis restarted | Read what the error says: `was not sent`, or that the outcome is not known, with the read that shows it. See [below](#when-ovis-restarts-under-a-call). |
| A call lost its reply | Look up the original task or job by its ID on the same PC. Without an ID, send the exact same request with the same key, parent and identity, within the journal's 24 hours. |
| `ovis sdk follow` was cut off, or its output was lost | Run the same command again. It keeps nothing, and reads the tasks as they are now. |
| `jobs.wait` timed out | The work still runs. Wait again on the same ID. |
| Ovis restarted (`host_restarted`) | Its workers run on. `ovis sdk follow` with the same IDs follows them by their panes. They can still report. If a report is refused, read the worker's reply. A task without a `to` stopped before Ovis named its worker: look for a tab with its label in `machines.list` (entry `local`, `snapshot.tabs`; step 3 of the workspace skill). Its `tab_id` finds the pane in `terminals.list`. Only without such a tab start it under a new key. |
| A task reads any other `unknown` | It may have been sent. Read the worker's conversation. If your prompt is a turn there, follow it to its end. If it is still in the input box, see [below](#a-prompt-left-in-the-box). Never send it to a second worker. |
| A worker's agent ended in the middle of the work (`task_worker_gone`) | Read what it left in its folder first. Start a new agent there with that state in its brief. |
| `tasks.cancel` or a closed view | The worker may still run. Check before you take over its files. |
| A delegated session was cancelled after it was sent | It is released and still works. Read its conversation before you do the same work. |
| A job on a restarted core, or a terminal you cannot verify | Leave it, and put it in the person's message. |

For a job, `jobs.list` has the last known states and `jobs.read` a fresh one. A cut-off tail is partial evidence: check the
exit code, signal and expected files before you call a build successful.

A question, an approval or an unclear conversation is no lost reply: `ovis sdk guide orchestration`.

## When Ovis restarts under a call

Ovis restarts with every update and is away for about three seconds. `ovis sdk call` and `ovis mcp` wait for it by
themselves, at the same address, for up to 30 seconds. While they wait they say so in one line on stderr. Do not write a
loop of your own around a call.

- **Asked again:** every read, and the writes Ovis takes once: `tasks.start`, `tasks.assign` and `jobs.start`
  by their key, `tasks.report` by its task. If the error still comes, send exactly the same call later, with the same key.
- **Never sent twice:** every other write, `sessions.delegate` too, since Ovis forgets its key when it restarts. The error
  comes at once and says one of two things. `… was not sent`: nothing happened, so send it again once a read answers.
  `The outcome of … is not known`: it may have happened. Do the read the error names, and send it again only when that
  shows it did not.

`--restart-wait SECONDS` sets another time, and `--restart-wait 0` gives you the error at once.

## What an error means

| `kind` or `code` | What to do |
| --- | --- |
| `unreachable` | The call has waited for a restart only if the message says for how long it was asked again. If not, do a read, which waits. If that fails too, `ovis status` says whether this terminal's Ovis runs, and where. When it does not, tell the person: starting or restarting it is theirs. |
| `unauthorized`, `token_required` | This Ovis wants a token your environment does not hold. Tell the person. |
| `forbidden` with `network_forbidden` | Your shell is in a sandbox that opens no network connection. Nothing was sent, and Ovis may well run. Run that one command again with approval, outside the sandbox. Do not wait, and change no sandbox setting. |
| `forbidden` with `read_only` | Your connection may only watch. Report what you read. |
| `conflict` with `layout_not_saved` | The split's shell started but its place was not saved. Run `terminals.list`, and do not split again. |
| `not_found` with `unknown_tool` | The installed `ovis` is older than this skill. `ovis sdk list` shows what it has. |
| `workspace_not_found`, `pane_not_found` | The layout changed since your read. Read again, and do not pick another target. |
| `timeout`, `outcome_unknown` | The change may have happened, unless the message says it was not sent. Do the read the message names. For a task, see above. |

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
