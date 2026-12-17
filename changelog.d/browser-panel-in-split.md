### Added
- With **Open files** set to **In a split**, a localhost page that opens beside the pane now stands
  in the tab of the pane it was opened from, as a tab of that pane's own panel next to its files
  and changes, instead of taking the panel beside the whole pane column. It stays with its tab
  while another tab is in front: coming back to one of the four tabs shown last finds the page as
  it was left, and a file opened there no longer closes it. Closing its tab ends the page for the
  pane's tab, as closing the page did. A page placed this way that is opened or closed in one
  window shows or leaves in the other windows of the same browser at once. A window on another
  device learns of it when it reconnects or reloads: a page closed elsewhere then leaves that
  window too, and is not opened again from there.

### Changed
- Settings → Chat → **Web links** now says that the page is one the pane's own PC serves, that it
  is kept for its pane's tab until you close it, and that the port Ovis forwards for a page of a
  PC connected over SSH closes once no tab keeps a page on it.
