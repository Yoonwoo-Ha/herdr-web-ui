### Added
- Settings → Runtime has "Keep the last screen" on a PC whose terminals come from herdr-core 0.1.23 or
  later (Linux, macOS): a terminal that comes back after a crash shows what it showed before, under its new
  shell. It is the Herdr app's own `restore_screen` setting, so its terminals do the same. Off by default.

### Changed
- Agent children Ovis starts (agent calls and ACP children) are kept by herdr-core: when the OS runs out of
  memory and stops every terminal, their panes come back as shells in place instead of vanishing.
- When herdr-core loses every terminal at once, Ovis tells you once for the PC ("all terminals stopped,
  likely out of memory") instead of a "terminal ended" alert for each pane.

### Fixed
- A herdr-core someone else started with a stray `NO_COLOR` (an agent's `hc server start`) is restarted
  once with colour on and the login shell's PATH when Ovis starts, where herdr-core 0.1.20 or later
  allows it; its programs keep running.
