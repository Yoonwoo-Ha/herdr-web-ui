### Fixed
- An OmO background command or monitor that OmO writes no end notice for no longer stays running in the
  background tasks list, where OmO's own list of what it still runs names it: Ovis now also reads that list,
  and a job it identified there ends once a later complete list leaves it out. One whose result OmO never told
  is listed as ended, not as done, and a late notice for a reused job id no longer ends the newer job of that
  id. An OmO that writes no complete list (older engines omit its items) still leaves such a job running. (by @Yoonwoo-Ha)
