### Fixed
- Polling a PC whose built-in server browser is turned off no longer leaves unread 404 fetch
  responses open in the renderer; error bodies are now drained or cancelled and polling backs off
  to once a minute on `no_server_browser` (turning the browser on in Settings reads its tabs at
  once), preventing Linux Electron renderers from exhausting
  their file descriptor limit and turning black after ~30 minutes.
