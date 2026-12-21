# Recovering work

- If a call loses its reply, look up the original job or task first. Keep the machine and key
  fixed. A missing response can mean that the action already happened.
- For a worker, check `tasks.list` and refresh with `tasks.read` using the original task ID.
  A timed-out `tasks.wait` leaves work running. An unfinished task can be unknown after a host
  restart. Inspect the original Terminal before retrying. Never send the prompt to a replacement.
- A prompt that stayed unsent in the worker's box has its own steps [below](#a-prompt-left-in-the-box).
- If you have a key but lost the launch response, keep the same identity, PC and
  exact request, including the key and parent. Only retry within the
  journal's retention window. An unknown outcome may need human inspection.
- A native worker can stay alive after `tasks.cancel`. Closing a view does not
  establish that an agent stopped.
- For a job, use `jobs.list` for the last known states and `jobs.read` for a fresh sample.
  A wait that times out leaves the job running. A disconnected client can open the job again.
  If the core changed or the terminal cannot be verified, stop and check with the person.
- For an existing delegated session, read its conversation. A cancel after submission
  releases the delegation and leaves the agent running. Check before taking over a change.
- For an approval or an ambiguous session, offer Terminal. Never retry without a binding,
  type an answer on another pane or grant more permissions to get past the refusal.
- Treat a truncated tail as partial evidence. Check the program's exit code, signal and
  expected files before calling a build successful.

## A prompt left in the box

A task can read `unknown` because its prompt was typed and never submitted. You may press Enter once, and only in a tab
**you opened in this run** (`tasks.start` or `workspaces.worktrees_create`), whose pane ID your own call returned.
In a tab the person opened or chose, press nothing: name it and offer its Terminal. Never send the prompt again.

1. Read `sessions.list`. The pane, `terminalId`, agent and `target` are the ones you assigned to, and the worker is idle.
2. Read the conversation back to before the assignment, following `cursor` with `before` as far as that takes. If your
   prompt is a turn anywhere, it was delivered: stop here and follow the task.
3. Read the live screen. `detection` is the screen as the agent draws it now, even if someone scrolled up:

   ```sh
   ovis sdk call terminals.read --input '{"paneId":"WORKER_PANE","source":"detection"}'
   ```

   Go on only if the input box holds your prompt from its first to its last word (the line Ovis adds with the task ID
   included) and nothing else, with no question, approval, trust prompt or menu open. A collapsed `[Pasted text]`,
   a box cut off by the screen, or one extra word is not proof.
4. Run step 1 and the read of step 3 again, right before the key and with nothing in between. If anything differs, stop.
   Then, once:

   ```sh
   ovis sdk call terminals.keys --input '{"paneId":"WORKER_PANE","keys":["enter"]}'
   ```

5. Confirm in `sessions.read` that your prompt is now a turn, then follow the same task ID and the report file. The task
   can stay `unknown` while the worker works.

The key itself checks nothing, so any doubt means stop. If one Enter changed nothing, name the tab and offer the
person its Terminal. Never press it twice, clear the box or type over it.
