### Fixed
- The sidebar asks a PC with hundreds of workspaces which of them are repositories in a few batched reads instead of
  one request per workspace, and asks nothing again when that PC reconnects with the same herdr.
