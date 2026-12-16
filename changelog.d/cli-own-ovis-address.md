### Fixed
- `ovis sdk` and `ovis mcp` in a terminal of the desktop app now reach that app, on whatever port it
  picked, instead of port 7317; elsewhere they ask the address `ovis status` reports. `OVIS_URL`
  and `--url` still win.
