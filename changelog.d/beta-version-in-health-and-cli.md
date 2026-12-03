### Fixed
- After updating to a beta, `/api/health`, `ovis --version` and `ovis status` name the beta's own version, as
  Settings → About does, instead of the release before it (and so do the version told over the relay, to telemetry,
  and the check that another PC's offered release is not newer than this app).
