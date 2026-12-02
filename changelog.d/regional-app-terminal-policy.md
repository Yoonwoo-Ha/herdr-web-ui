### Fixed
- Terminals draw again on the regional copy of the hosted app (`app-ap.ovis.sh`): its web server sent
  a policy from when it was set up, which did not let the terminal's WebAssembly start. It now
  sends the policy of the release it serves, as `app.ovis.sh` does.
