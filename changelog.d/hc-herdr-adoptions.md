### Fixed
- Terminal rendering no longer corrupts memory or traps in `ghostty-vt.wasm` when a cursor move
  carries an active OSC 8 hyperlink across a full page.
- Native terminal control on Windows now works with herdr 0.9.3 and newer, including preview builds
  and upcoming releases instead of only 0.9.3 and 0.9.5.
- Ovis TUI now updates its light or dark theme when the outer terminal's colour scheme changes at
  runtime, and keeps the last known grid size across transient zero-sized resize events.
- Remote Windows PCs running herdr-core 0.1.23 or newer can now detect foreground programs and
  start agents, and blocked child status records show as blocked even before a root status report.
- Unreachable herdr-core network members (`blocked`, `inbound_only`, or pre-connect `net:` keys) no
  longer appear as failed PCs in the sidebar or fail state folder creation on Windows.
- Remote POSIX SSH scripts now run intact through Windows OpenSSH into WSL and under `tcsh` login
  shells, Copilot question cards recognize wrapped footers on narrow panes, OpenCode reads
  `OPENCODE_CONFIG_DIR/cli.json` before `XDG_CONFIG_HOME`, Hermes matches newer installer
  launchers, and herdr's generic OSC 7501 `"agent"` label no longer hides detected agent names.
