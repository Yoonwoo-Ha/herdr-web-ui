# Recovering work

- If a call loses its reply, look up the original job or task first. Keep the machine and key
  fixed. A missing response can mean that the action already happened.
- For a worker, check `tasks.list` and refresh with `tasks.read` using the original task ID.
  A timed-out `tasks.wait` leaves work running. An unfinished task can be unknown after a host
  restart. Inspect the original Terminal for a native worker or the original host, thread and
  turn for FAP. Never send the prompt to a replacement.
- If you have a key but lost the launch response, keep the same identity, PC, backend and
  exact request, including the key, surface, permission and parent. Only retry within the
  journal's retention window. An unknown outcome may need human inspection.
- A native worker can stay alive after `tasks.cancel`. An explicit FAP `tasks.interrupt` targets
  one recorded turn. Check the resulting state before taking over. Closing a view does not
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
