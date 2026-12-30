### Fixed
- A new session on another PC reached through herdr-core starts in a folder written as `~/…`, as Browse
  fills it in. The `~` was sent to that PC as it stood, so the session failed with "That item no longer
  exists on the PC", though the folder was there.
