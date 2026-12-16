### Fixed
- The herdr plugin now checks the Ovis state folder before changing its saved port. If the folder
  is a link, belongs to another user or is held by another Ovis serving herdr-core, the plugin
  leaves the saved port alone and explains why it cannot start.
