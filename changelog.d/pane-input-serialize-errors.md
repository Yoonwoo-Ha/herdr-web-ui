### Fixed
- `POST /api/pane/input` and `POST /api/pane/keys` now share the per-pane input serialization
  lane with WebSocket and prompt-answer input, preventing concurrent HTTP and WebSocket input
  from interleaving on the same pane.
- HTTP error responses for `HerdrError` now return accurate status codes (`400` for invalid
  parameters/requests, `409` for blocked/cancelled/stale conflicts, `502` for closed sockets
  and bad frames, and `503` for unavailable/stopped backends) instead of mapping them to `404`.
- `/api/machines/events` now emits a named SSE `heartbeat` event (`event: heartbeat` with
  `data: {}`) so `EventSource` clients can monitor stream liveness without affecting `onmessage`
  handlers.
