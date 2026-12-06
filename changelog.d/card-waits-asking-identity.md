### Fixed
- On a herdr-core server, card waits now carry the prompt route's per-asking identity across
  `waitingCard`, `onPromptAnswering`, and `CardWaits`, so a periodic card read arriving after or
  overlapping an answer delivered before first sighting recognizes that exact asking as already
  answered without raising a spurious `blocked` alert, while a later asking in the exact same words
  receives a distinct identity and is never suppressed or ended by the earlier answer.
