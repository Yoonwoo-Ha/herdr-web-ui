### Fixed
- Ovis no longer reads all of a long Codex conversation again each time it looks at it. With
  several Codex agents at work it read gigabytes a minute, held gigabytes of memory and kept more
  than one processor core busy; it now reads the end of each conversation and what is new in it.
  A Codex chat opens with its newest messages, and the earlier ones come as one scrolls up.
