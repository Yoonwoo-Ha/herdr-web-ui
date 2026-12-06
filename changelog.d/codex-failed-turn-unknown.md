### Fixed
- A Codex turn that ends on an error (for example once its stream retries run out) no longer leaves the
  agent shown as unknown on herdr-core: it reads as ready with the failed mark, the failure alert comes,
  and a message queued during the turn is sent after it.
