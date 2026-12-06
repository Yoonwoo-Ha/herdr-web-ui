### Changed
- Background task status is now unified in the composer's background tasks pill (`data-state` distinguishes `working`, `blocked`, quiet `background`, and `idle`) instead of repeating a blocking `"Waiting for background tasks…"` row above the composer. A chat with no composer under it (a pane you only watch) keeps that row, since no pill is there to say the turn goes on.
- Work blocks stay folded when `Collapse work` is enabled even while waiting on user approval, since the docked approval card above the composer already surfaces the prompt.
- Completed background task result sections visually recede (`is-settled`) once all tasks succeed and remain collapsed, restoring full contrast on hover, focus, or expansion.
