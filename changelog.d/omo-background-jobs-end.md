### Fixed
- An OmO background command or monitor no longer stays running in the background tasks list when OmO
  writes no end notice for it: Ovis now also reads OmO's own list of what it still runs, and a job
  gone from it ends. One whose result OmO never told is listed as ended, not as done, and a late
  notice for a reused job id no longer ends the newer job of that id.
