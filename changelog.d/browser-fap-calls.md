### Added
- While the Built-in browser is on, agents can drive it through Ovis itself, with no browser tool
  to download: the `ovis_browser_*` calls (open, snapshot, click, type, press, select, wait,
  screenshot, tabs, back, evaluate) are listed in the `ovis-agent` tools of every agent Ovis
  starts whose Browser tool is not None, Codex included, and an agent typed into an Ovis terminal
  on Linux or macOS uses them from its shell with `ovis browser`. Its tabs show under its pane in the Browser panel, where you can take
  control.
