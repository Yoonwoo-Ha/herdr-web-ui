### Fixed
- Switching key bar layouts in Settings now keeps custom keys from both the active bar and any
  replaced set-aside custom bar in My keys, refusing the switch with a status message when My keys
  is full.
- Key bar editor Undo now tracks a persisted key-bar revision across tabs so it does not undo over
  another tab's edits that end on the same key values, and adding a new key now counts bar-only
  custom keys toward the 64-key My keys limit.
