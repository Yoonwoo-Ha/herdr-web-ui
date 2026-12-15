### Fixed
- Bounded concurrent mirrored terminal `pane.read` requests with per-pane single-flight
  coalescing, adaptive backoff, and macrotask yielding, and stopped polling paused or unwatched
  mirrored panes so screen mirroring no longer starves HTTP requests or WebSocket reconnects.
