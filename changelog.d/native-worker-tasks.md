### Added
- Agents can find their own pane with `sessions.self`, start a visible worker with `tasks.start`, wait for a report, and recover recent reports and artifact paths after reconnecting. A host restart leaves unfinished tasks marked unknown.
- The SDK can delegate to a verified Antigravity conversation. Ovis installs its skills in the Antigravity skills folder when the configuration exists.
- `machines.exec` runs a short program on a selected herdr-core PC. MCP clients must name the tool explicitly.
