### Fixed
- A PC running NixOS can be reached over SSH again: its bridge no longer refuses to start with a
  wrong "home folder can be changed by other accounts" error. When a PC lacks a command Ovis needs
  to check its folders, Ovis now names that command instead.
