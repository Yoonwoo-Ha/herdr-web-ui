### Fixed
- Chat shows Claude Code conversations again when `~/.claude` is a directory root owns, such as a
  volume mounted into a container. It stayed empty, with the sent message pending and no model.
  (by @edkief)
