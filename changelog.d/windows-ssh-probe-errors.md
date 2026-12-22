### Fixed
- Adding a Windows PC over SSH from a Mac no longer sends one oversized command to check the PC
  and read its bridges. If the bridge check fails, Ovis shows that error instead of a sometimes
  garbled message about a missing `sh`. (by @junyeong-nero)
