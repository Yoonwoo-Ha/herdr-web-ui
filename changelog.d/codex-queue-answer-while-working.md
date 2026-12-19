### Fixed
- Answering a Codex queued question from Chat no longer fails with "The question on screen changed" just
  because Codex is still working: the clocks Codex redraws as it goes (its status row and the queue's age)
  and the bookkeeping it appends to its rollout no longer count as a change. A new or answered question
  (any of them), another conversation, a rollout written over, an edited answer or a moved cursor still
  refuse the answer.
