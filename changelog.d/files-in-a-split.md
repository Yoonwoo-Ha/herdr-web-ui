### Added
- With **Open files** set to **In a split** (Settings → Chat), the folder button at the top right
  opens the pane's files as a list beside its terminal or Chat, instead of over it. Folders open in
  place, the filter finds a file in folders you have not opened, and the list can show documents
  only, show hidden files and make a folder. Changed files have a dot. Changes has a button of its
  own beside the folder button there.

### Changed
- With **Open files** set to **In a split**, every file you open joins as a tab. A file pressed in
  the pane no longer takes the place of the last one. A panel holds eight tabs: one more takes out
  the tab you looked at longest ago, never one with unsaved text.

### Fixed
- With **Open files** set to **In a split**, a file opened while the tab is zoomed on one pane shows
  in a popup. It used to open out of sight.
- Files lists the first 500 files of a longer folder by name. It used to pick any 500, in the order
  the disk gave them.
- With **Open files** set to **In a split**, a note you are writing on a change stays with it when its
  pane moves to another workspace, or closes and the change moves beside another pane. There you can
  still read and copy the note, but it is never sent to the other pane's agent.
