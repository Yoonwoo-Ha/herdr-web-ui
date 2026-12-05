### Fixed
- Relay clients evicted with `resource_exhausted` now back off with jitter instead of retrying at
  0 ms, preventing multi-tab eviction loops, and report a capacity refusal rather than a network
  error.
- A relay `1013` close after `assigned` (before the PC answers, such as pending-queue eviction or
  `MAX_CLIENTS` overflow) is now treated as a relay refusal so multi-relay fallback tries the next
  relay instead of reporting the PC offline.
