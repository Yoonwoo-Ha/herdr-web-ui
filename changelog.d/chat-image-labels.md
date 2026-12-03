### Changed
- The message box shows a pasted, picked or dropped image as `[Image #N]` where it went in, instead of
  the uploaded file's path, as Claude Code's prompt does. The agent still receives the path, and a
  saved draft keeps it across a reload. Editing a label so it no longer reads `[Image #N]` takes its
  image out of the message, and Remove on the image takes its label out of the text.
- A sent chat message shows each image it names as the same `[Image #N]` label where it was put,
  instead of the uploaded file's path. The label opens the image, its thumbnail above the message
  carries the same number, and the row shown right after sending draws them the same way. A message
  that is only an image shows its thumbnail without an empty bubble.

### Fixed
- An image just sent from this page shows in its message at once, instead of a loading placeholder
  for a moment while it was fetched again from the PC.
