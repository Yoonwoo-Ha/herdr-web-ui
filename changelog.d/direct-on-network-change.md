### Fixed
- An Android phone that joins the PC's Wi-Fi with the app open moves from the relay to a direct
  connection within seconds, instead of at the next check up to five minutes later: the app checks
  the PC's direct addresses again whenever the network type changes (at most every 10 s).
