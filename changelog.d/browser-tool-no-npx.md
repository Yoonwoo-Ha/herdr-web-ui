### Changed
- An agent Ovis starts with the Ovis browser no longer needs Node.js: it drives the browser through
  Ovis's own `ovis-agent` tools (`ovis_browser_*`) instead of a Playwright MCP that npx downloads,
  also while agent tools are off, and keeps them when agent tools are turned off as it runs. Where
  Ovis has no way to tell an agent's terminal apart (Windows, Linux before 6.5, servers on the herdr
  runtime), Playwright MCP stays, and a browser tool npx would start is left out, with a line in
  Ovis's log, when neither the server nor the terminals find npx.
### Fixed
- A FAP `thread_create` or `thread_send` with `content` blocks answers `unsupported`, as the spec asks.
