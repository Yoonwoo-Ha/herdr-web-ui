### Fixed
- Shared file routes (`/api/fs/*`) and directory listing (`/api/workspace/directories`) now walk
  segments without following symlinks or reparse points, verify device, mount-table, link-count,
  file-type, protected-root, and final-path invariants directly on the opened handle across Linux,
  macOS, and Windows, and serve directly from that verified handle instead of re-opening by path.
- Error answers, including legacy herdr socket connection errors forwarded between PCs, no longer
  disclose absolute host filesystem paths.
