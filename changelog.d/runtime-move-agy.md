### Fixed
- Moving everything to herdr-core ends an idle Agy with an empty input box by itself and reopens it on its own
  conversation, as it does Claude Code, instead of asking the person to end it. An Agy whose background task still
  runs is waited for: ending it would end the task. One whose conversation cannot be reopened or read, or that takes
  one between the plan and its end, is left for the person instead of being started anew.
