### Added
- The SDK, CLI and MCP can read and answer a live agent's prompt, pin a send to the selected
  conversation and pass the displayed choices back with a model or effort change. SDK clients
  can also watch one pane for conversation, prompt and status changes.

### Changed
- The SDK's `machinePath(machineId, path)` now takes the machine ID first, matching the protocol
  helper. Use `"local"` for this PC. A relative `machines/...` route follows the selected PC.
