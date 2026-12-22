### Fixed
- Updating a source install no longer fails on a PC with Bun 1.4: Ovis installs, builds and runs there,
  and only its development needs Bun 1.5. PCs still on 0.5.17 update too.
- When a release does need a newer Bun than the PC has, the app now says so in one sentence, with the
  command to run, before anything is downloaded. The update goes on once Bun is updated.
