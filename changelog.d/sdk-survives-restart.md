### Fixed
- `ovis sdk call`, `ovis mcp` and the SDK no longer fail when Ovis restarts under them, as it does with every update. A
  read, and a write Ovis takes only once (`tasks.start`, `tasks.assign`, `tasks.report`, `jobs.start`),
  now waits up to 30 seconds for the same Ovis and is asked again. Agents used to lose a hand-over or a report to it.
  `--restart-wait 0` gives the error at once.
- A write that Ovis may have taken as it went away is not sent twice. Its error now says that the outcome is not known and
  which read shows it, or that the write was not sent at all.
