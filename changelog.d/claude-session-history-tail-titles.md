### Fixed
- Earlier Claude Code sessions longer than 64 KiB now keep their `customTitle`, `aiTitle`, and
  `summary` titles by reading a bounded 64 KiB tail window, and an explicit `customTitle` is no
  longer overwritten by a later `aiTitle` or compaction `summary`.
