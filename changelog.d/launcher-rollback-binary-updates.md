### Added
- Ovis installed with `install.sh` on Linux or macOS now updates from Settings → **About** →
  **Update and restart**, as other installs do: it downloads the new release's signed binary and
  switches to it once it answers, instead of asking you to run the installer again. Windows still
  updates by running the installer again.

### Fixed
- A new version that starts but then keeps stopping within its first ten minutes is replaced by the
  version that ran before it, and Settings says so, instead of Ovis restarting it until it gives up
  and stays down.
