### Fixed
- Agent status stays in sync across panes, tabs, workspaces and remote PC lists. Switching
  conversations clears the previous turn's state, and a late refresh cannot bring back a closed pane.
- A failure reported by an agent no longer clears other panes' read markers. The composer announces
  failed and unknown states to screen readers.
- A new question or an unrecognized status keeps queued input on hold until the agent is ready.
- Chat checks OpenCode's live input box for a draft even when the visible terminal has scrolled
  or the rest of the screen is changing.
- Moving a tracked pane no longer produces a false exit. An error hidden by a question can
  alert once the question closes, provided the turn has not been replaced.
- A remote PC's newly failed turn now follows its error alert settings. Opening a roster
  that already contains a failure stays silent.
- The sidebar drops the previous conversation's working indicator and elapsed time on a
  switch. A new question no longer inherits the previous question's wording during a refresh.
- A delayed FAP result no longer ends a newer turn. Blocking requests show **Needs you**.

### Added
- `sessions.list` exposes `displayStatus` alongside the original status so scripts can distinguish
  background waits and failed turns.
