### Added
- Agent tools take the FAP spec's `json_schema` on `thread_create`: each answer of the thread is
  checked against it and returned as `structured_output` (or `structured_error` says why not). A
  Codex child on its own server holds its answer to the schema itself; every other agent is asked
  for a JSON block in its prompt.
