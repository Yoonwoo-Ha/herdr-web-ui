### Fixed
- On herdr-core, **Clear it and send**, taking back a message that Claude Code did not send, and sending again after a
  cancelled message empty Claude's input box at once. If someone had just typed in that terminal, the clearing keys could
  wait up to three seconds and then delete words typed meanwhile, stop a turn that had just started, or open Claude's
  rewind list. They now go right after one more look at the box, or not at all.
- When Claude Code's input box changes right before **Clear it and send** empties it, the message can be sent again at
  once. Ovis said that the draft may have been cleared, though no key had gone, and refused the same message for ten
  minutes.
- When the box changes, or a card opens, right before Ovis takes a cancelled message out of it, the note now says that.
  It said "the sender may no longer send".
