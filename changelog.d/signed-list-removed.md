### Changed
- Ovis no longer follows a signed list of your account's devices: no account had one turned on, so
  nothing changes for adding PCs or devices. `ovis add --confirm` is gone, `ovis status --json` no
  longer has `list`, and `ovis join` refuses an invite line that names a signed list. A PC that an
  Ovis from 0.5.10 to 0.5.13 pinned to such a list stays closed to its account's devices, and
  `ovis status --json` says why as `problem`.
