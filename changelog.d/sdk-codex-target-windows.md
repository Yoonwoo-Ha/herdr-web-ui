### Changed
- `sessions.list()` now says why a pane has no send target. A local Codex pane on Windows, whose
  conversation Ovis cannot confirm there, has a `targetRefusal` with the code
  `platform_unsupported` beside `target: null`.
