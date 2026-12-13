### Fixed

- `ovis logout` now checks that the PC and account you confirmed still match before it
  revokes any devices. A conflicting port setting can no longer remove another PC from
  the account. Update both the CLI and the host to use this check.
