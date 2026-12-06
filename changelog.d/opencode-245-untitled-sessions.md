### Fixed
- On herdr-core, Chat shows an OpenCode 2.4.5 pane's conversation again, and its permission requests
  get the Allow once, Always allow or Deny card: OpenCode 2.4.5 gives its sessions no title, which
  Ovis needed to tell which session a pane shows. Since nothing says which untitled session the
  terminal shows, Chat says between turns that it shows the one last seen in the pane, and commands
  Chat sends go to the terminal.
- The generic waiting card for an OpenCode prompt Ovis cannot read can be answered while the tool
  call above it is still spinning; it was refused as changed.
