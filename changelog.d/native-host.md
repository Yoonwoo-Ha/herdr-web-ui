### Fixed
- Session creation, launch and restore check that the terminal runtime still matches the one that received the request.
- The model picker rejects stale choices. Claude keeps the confirmed model while its updated transcript is pending.
- On macOS, Ovis finds the Codex control socket even when the file watcher misses its creation.
