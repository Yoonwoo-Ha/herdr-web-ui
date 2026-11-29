### Fixed
- Starting herdr in a Windows desktop session uses a hidden launcher instead of leaving an empty
  terminal window open for the lifetime of the server. Where Windows Script Host is turned off or
  blocked, herdr still starts, with the window as before.
