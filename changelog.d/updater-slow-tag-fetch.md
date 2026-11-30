### Fixed
- Checking for updates no longer fails with "git timed out" when the release tags take more than
  30 s to download, as the first check of a shallow source checkout on a slow link does: the tag
  fetch now has five minutes.
