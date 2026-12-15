### Fixed
- When a terminal holds keys while taking back an idle pane or resuming a provisional connection,
  Ovis now records `resume_held` and `resume_released` connection trace events (with wait duration,
  held key count and outcome) and shows a subtle holding status banner once keys have waited past
  250 ms instead of stalling silently.
- Returning focus to the Ovis window now refreshes the idle-release timer, and an active pane is no
  longer idle-released before the server confirms read-only watch support.
