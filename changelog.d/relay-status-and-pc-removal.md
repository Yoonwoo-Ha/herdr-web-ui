### Fixed
- Relay status checks now probe Ovis relay hints (including regional relays alongside the global
  relay), re-check when returning to the foreground, sweep joined account PCs on the front page, and
  re-check offline account PCs on focus refresh instead of keeping them stuck offline.
- Removing an offline PC in Manage account now shows the fresh-sign-in prompt inline on that PC's
  row, preserves the device's registered sign-in key after in-place re-authentication, and forgetting
  a local pairing on the front page immediately redraws the account PC list instead of temporarily
  hiding the PC until the next refresh.
