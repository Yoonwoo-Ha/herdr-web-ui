### Fixed
- `ovis sdk` and `ovis mcp` without `--url` or `OVIS_URL` now send `OVIS_TOKEN` or
  `OVIS_DEVICE_TOKEN` to the port they found only after it answers as an Ovis, straight to it and
  never through a proxy. Another program found on that port (a shell's `PORT=3000`) is sent no
  token: the request fails with `host_unverified` (an `agents.*` call with `device_unavailable`).
  `ovis mcp` still starts while Ovis is down.
