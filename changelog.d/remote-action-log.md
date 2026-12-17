### Added
- Each PC now keeps a log of what other devices, other PCs and MCP or SDK clients do on it: new terminals, tabs
  and splits, typing and sends to agents, approvals, file reads and writes, browser control and agent link calls,
  with who, the target and the outcome. It never holds the text typed or sent, file contents or tokens. It stays
  on the PC, readable by you alone, and is rotated to stay under 3 MiB. `ovis audit` shows where it is and its
  last lines (`--tail <n>`), and Settings → PCs & devices → Devices and access shows its path.
