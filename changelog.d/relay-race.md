### Changed
- A PC that is on both `relay.ovis.sh` and a regional relay (`relay-ap.ovis.sh`) is opened through
  whichever answers this device first: the app pings both at once and keeps the quicker one, before
  anything is sent to the PC, so from Korea typing echoes in about 12 ms instead of about 300 ms, and
  from far away the app stays on `relay.ovis.sh`. It races again when it reconnects, when it is shown
  or the network comes back, and moves an open connection only once nothing is under way.
