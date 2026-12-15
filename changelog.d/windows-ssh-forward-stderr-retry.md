### Fixed
- On Windows, direct-mode SSH port forwards using Windows' own `ssh.exe` now write stderr to a private temporary file
  (with `LogLevel=ERROR` and without `-v` so the file stays bounded) instead of a Bun pipe, detect bind failures even
  when `ssh.exe` hangs without exiting, cleanly stop the lingering process, and retry up to 3 times on a fresh local
  port before failing.
