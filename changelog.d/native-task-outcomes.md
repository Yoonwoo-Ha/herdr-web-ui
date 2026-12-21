### Changed
- `tasks.assign` can hand work to an agent in another workspace of the same PC, such as one worktree per worker.

### Fixed
- A task whose new tab first asks for folder trust or a sign-in now tells its caller at once and sends itself
  after you answer in that tab, instead of ending before its prompt was sent.
- A worker that finishes without a report is now told apart from one still working and from a task whose delivery
  is unknown. A Claude Code turn that rests on its own background work stays `working`.
