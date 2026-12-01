### Changed
- Desktop app: an agent given the built-in browser (Settings → Browser) now drives its
  tabs with Playwright MCP, through an endpoint on this computer that shows it only its own tabs.
  The agent also finds that endpoint in `OVIS_BROWSER_CDP_URL` (its key in the file
  `OVIS_BROWSER_TOKEN_FILE` names), so a browser tool of its own can use the same tabs. OmO can be
  given it too, and the Browser tool row says how many running agents have it. Ovis's own few
  browser tools are gone. Blocked sites, the right panel and taking control work as before.
