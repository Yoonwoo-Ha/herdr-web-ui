### Changed
- The FAP page now links the public FAP spec (github.com/sisyphuslabs/fap) and Ovis answers as it
  says: `thread_close` of a child whose turn runs answers `turn_running` unless `force: true`
  (`graceful: true` waits for the turn), a call Ovis does not offer is `unsupported` with its name,
  an unknown parameter lists the ones the call takes, and a parameter sent as `null` counts as left
  out.

### Fixed
- An attached FAP agent's turn no longer hangs when it ends with a status Ovis does not know or
  answers a prompt or a steer with an odd ack: the turn ends as an error, the prompt is refused and
  the steer declined, as the spec says.
