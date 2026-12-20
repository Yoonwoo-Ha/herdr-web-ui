### Changed
- Desktop installers drop the unused standalone `bun` binary (~100 MB uncompressed) already embedded
  in `ovis-server`, keeping `BUN_LICENSE`.
- Desktop cold launches cache `installCore` verification via a size/mtime/inode stamp instead of
  re-hashing bundled binaries on every start, replace synchronous preload `sendSync` IPC with
  `additionalArguments`, and enable `Canvas2DReclaimUnusedResources` on macOS.
- `install.sh` configures Linux user services with `CPUWeight=10000` / `IOWeight=10000` and sets
  `ProcessType=Interactive` on the macOS server LaunchAgent.
