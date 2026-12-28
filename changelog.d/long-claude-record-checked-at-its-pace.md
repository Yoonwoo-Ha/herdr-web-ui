### Fixed
- A long Claude Code conversation with a command still running in the background is no longer read
  from its first line every few seconds while its agent works: a conversation of several hundred
  megabytes was read whole up to six times in half a minute. It is now read whole at a pace of a
  megabyte a second, and at once when you open its tasks.
