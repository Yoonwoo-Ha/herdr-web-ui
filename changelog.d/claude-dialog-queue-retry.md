### Fixed
- A queued Chat message that waited because Claude Code had a dialog open is now sent within a few seconds of
  the dialog closing, instead of waiting for the agent's next status change.
