### Added
- The composer's model pill now switches a Claude Code running in a terminal too: Ovis types Claude's own
  `/model` or `/effort` only while it waits at an empty prompt, and shows the change once Claude confirms it.
  Claude may keep what you pick as its default for new sessions, and the panel says so. omp and Copilot
  stay display-only, and their pill now says why.

### Changed
- The model panel is one tidy column: the models (with search only on long lists), then the reasoning levels as
  one row. On a phone it opens as a bottom sheet. A failed first read offers Try again, and a change that gets no
  answer within 15 seconds says so instead of spinning.
