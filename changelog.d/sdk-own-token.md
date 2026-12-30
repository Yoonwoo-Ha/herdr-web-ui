### Fixed
- `ovis sdk` and `ovis mcp` work in a terminal of an Ovis that has `OVIS_TOKEN` in its settings file: they sign in
  with that token where the terminal holds no credential, so an agent there can send a question card.
