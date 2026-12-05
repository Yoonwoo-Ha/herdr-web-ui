### Changed
- Terminal rendering and output processing are substantially faster: row DOM nodes recycle in place
  during full-screen and scroll-region scrolling, contrast and colour conversions use precomputed
  tables, Ghostty frames decode styles once per style ID, and unhooked CSI/plain-text streams
  fast-skip through the parser hooks and picture scanner.
