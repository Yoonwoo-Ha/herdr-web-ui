### Fixed
- On Windows, starting Ovis no longer waits on WMI: the start, its supervisor and the server read each process's
  start time straight from Windows instead of running a PowerShell query for it, which on a busy PC could take
  10 seconds each and made the start give up with "server did not answer".
