### Added
- **Settings → About → Get beta updates** in beta builds of the desktop app (Mac and Linux): turn the
  beta builds on or off from the app, and it checks at once. Turning it off keeps the version you have
  until the next stable release. A stable build does not show it: install a beta build from the
  desktop-beta release to get the betas.

### Fixed
- A beta build of the desktop app is offered the next beta: it followed only the stable releases
  unless an `update-channel` file said otherwise, so Check for updates found nothing.
- A beta build of the desktop app keeps following the betas after it updates to a release, unless Get
  beta updates was turned off.
