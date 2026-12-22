### Fixed
- When an updated Ovis does not start because the PC's herdr-core is too old, the app now says so instead of
  "The new bridge failed its startup health check", and the version before serves again.
- An update that needs a newer herdr-core than the PC has now stops before it replaces the running Ovis, and
  names the command to run. PCs still on 0.5.17 see it too.
- A failed update no longer shows the PC's file paths, user name or other servers in the app. The app names the
  step that failed and points to Ovis's console or log on the PC, which keeps the full text.
