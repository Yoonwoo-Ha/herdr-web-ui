### Added
- Agent tools answer the FAP spec's `models` call with the models an agent's running child of that
  harness offers, and `thread_create` takes `fork_from`: a Claude Code child can go on in a copy of
  another of the caller's Claude Code children's session.
