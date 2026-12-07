### Fixed
- On Windows, Ovis no longer keeps the WMI provider host (WmiPrvSE) busy while many panes are open:
  it reads the process list directly from Windows and asks for each process's command line once,
  instead of running a full WMI query every few seconds.
