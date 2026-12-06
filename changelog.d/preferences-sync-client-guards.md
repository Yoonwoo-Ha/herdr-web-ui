### Fixed
- Theme file imports that finish reading after the theme picker unmounts no longer write to local
  storage or update unmounted state.
- Shared settings sync now flushes and carries an edit made immediately before the page hides or
  unloads, even before React renders the change.
- An open tab now adopts a replacement preferences store with a new `state_id` at an equal or lower
  revision instead of ignoring it and repeating identical saves.
- After the event stream reconnects, a refused setting waits for the reopened stream's opening
  preferences document before it is retried, so it no longer overwrites a newer save made elsewhere.
