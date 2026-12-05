### Changed
- Server PTY framing, HTTP compression, and static asset serving are faster: responses of 64 KiB
  or larger compress asynchronously off the main event loop under bounded concurrency, output
  window accounting counts short chunks without JSON serialization, and frame/reply parsing
  removes quadratic re-scans and per-chunk allocations.
