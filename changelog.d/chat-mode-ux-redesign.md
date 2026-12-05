### Added
- Chat mode now summarizes files modified in each turn as a collapsible one-line bar with status
  badges (`M`, `A`, `D`), compact diff stats, and click-to-open file links.
- Markdown messages now render GitHub and GitLab PR, issue, and commit URLs as compact chips with
  host icons (preserving raw URLs on copy), support GitHub alert callouts (`[!NOTE]` through
  `[!CAUTION]`), add a per-block line-wrap toggle and title/line-count header on code blocks, and
  offer one-click Markdown and CSV copy buttons on tables.
- Chat minimap dots now show a hover/focus turn preview popover.

### Changed
- Chat mode starts live work blocks folded to one quiet, borderless line showing the active tool
  step and elapsed time (with `Collapse work` on by default), expanding into a lightweight vertical
  timeline rail with unified command/output console cards and structured diff cards on click.
- Assistant turns, user bubbles, approval cards, and the composer toolbar adopt a cleaner visual
  hierarchy, and the composer's background-tasks chip now pulses while tasks are running (with the
  waiting-for-background-tasks footer line clickable to open the tasks drawer).
