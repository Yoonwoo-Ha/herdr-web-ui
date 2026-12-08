### Fixed
- A message queued in an Agy chat while Agy works with background work running says what it waits for: Agy holds
  queued messages until it is ready, its background task is named, and Send now delivers it at once.
- A Send now Agy did not show taking at once no longer reads as sent: Agy still works and drew no queued row of it,
  so the row stays, not sent again, and says that Agy sends it when it is ready if it queued it.
