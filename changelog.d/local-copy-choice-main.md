### Added
- The PC load shows an NVIDIA GPU's busy share and its memory, read from nvidia-smi on Linux: the
  busiest GPU in the status bar and the PC load card's meters, each GPU in its details.

### Changed
- Preserve this installation's shared Settings → Chat → Copy selection as shown choice on
  pinned v0.5.4 (b9d07980). Off reconstructs Markdown, including full tool paths and code-language
  fences; on preserves the browser's selected plain text, displayed paths and range separators.
  Keep current outside-chat ownership, UNC paths as written, hidden-label handling, resource-free
  rich HTML and explicit MD/TXT copy behavior. This optional choice intentionally differs from
  upstream's always-native selection policy.

### Fixed
- Recognize server commands (HTTP/dev servers, viewers on a port, *server.py) as listed but not
  counted OMO background work.
