### Fixed
- `ovis sdk` and `ovis mcp` without `--url` or `OVIS_URL` now send `OVIS_TOKEN` or
  `OVIS_DEVICE_TOKEN` only after the port they found answers as an Ovis, straight to it and never
  through a proxy. Another program on that port (a shell's `PORT=3000`) gets no token, and the
  command stops with `host_unverified`.
