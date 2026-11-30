### Added
- Agents that speak FAP over standard input and output can be attached with a JSON spec in
  `~/.config/ovis/drivers`. They run without a terminal and can resume their own session on the
  next turn. A lead agent may open them while Lead agents is on; they start read-only unless the
  lead asks for a wider preset.
