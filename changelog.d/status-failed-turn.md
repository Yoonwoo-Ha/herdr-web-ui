### Added
- An agent whose last turn ended in an error (an API error, a usage limit, a crash its own records
  name) now shows a red warning triangle on its sidebar row, its workspace's row and its tab, and
  reads FAILED in the command palette, until it works again. It stays above the Agents list's "+N
  resting" line. Before, it looked like an agent that was simply ready. Claude Code, Codex, OmO, GJC
  and Letta report it; other agents do not record a failure and show as before.
