### Changed
- Settings → Browser no longer shows a start command under an agent's browser tool: Ovis adds the
  tool only to an agent it starts (the built-in browser's with an address and token it fills in
  then), so a copied command did nothing. The row now says in one line who gets it: for the
  built-in browser, agents Ovis starts get it as tools and one typed in a terminal uses
  `ovis browser`; for Playwright MCP or Chrome DevTools MCP, only agents Ovis starts get it.
