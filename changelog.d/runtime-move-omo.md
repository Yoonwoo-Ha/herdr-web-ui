### Fixed
- Moving everything to herdr-core ends an idle OmO with an empty input box by itself and reopens it on its own
  session, as it does Claude Code and Agy. herdr names an OmO pane `pi` and keeps no session for it, so the move reads
  both from the pane's OmO, and types OmO's `/quit`, which herdr's agent prompt refuses for such a pane. An OmO whose
  session cannot be reopened or told, or that saves one between the plan and its end, is left for the person.
