### Changed
- Agent tools follow Sisyphus Labs' FAP spec: the MCP tools and `ovis agent call` are now
  `thread_create`, `thread_send`, `thread_read`, `thread_interrupt`, `thread_close`,
  `thread_rename`, `thread_set_model`, `thread_set_reasoning`, `thread_list`, `harnesses`,
  `devices` and `events`, answering `{kind: "ok"}` or `{kind: "error"}` with the spec's error
  codes, and every create and send gives a `watch_command` that wakes the caller when the turn ends.
  The earlier `agent_*` tools and `ovis agent <verb>` keep working for one release.
