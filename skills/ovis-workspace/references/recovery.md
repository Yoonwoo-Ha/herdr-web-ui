# Recovering work

- If a call loses its reply, look up the original job or task first. Keep the machine and key
  fixed. A missing response can mean that the action already happened.
- For a worker, use `tasks.list` and `tasks.read`. After a host restart an unfinished task
  can be unknown. Inspect its original Terminal. Never send its prompt to a replacement.
- For a job, use `jobs.list` for the last known states and `jobs.read` for a fresh sample.
  A wait that times out leaves the job running. A disconnected client can open the job again.
  If the core changed or the terminal cannot be verified, stop and check with the person.
- For an existing delegated session, read its conversation. A cancel after submission
  releases the delegation and leaves the agent running. Check before taking over a change.
- For an approval or an ambiguous session, offer Terminal. Never retry without a binding,
  type an answer on another pane or grant more permissions to get past the refusal.
- Treat a truncated tail as partial evidence. Check the program's exit code, signal and
  expected files before calling a build successful.
