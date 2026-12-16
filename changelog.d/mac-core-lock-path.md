### Fixed
- On macOS, Ovis now checks the folders and links leading to the herdr-core lock, including
  their access lists. It refuses to start if another account could redirect the lock and let
  two Ovis servers manage the same core.
