### Fixed
- A chat message queued behind one whose agent then exits to the shell no longer stays
  queued forever: once no new turn shows within the start timeout, it is held for you to review
  and send.
- Recover unsent text keeps two held messages with the same words as two items when storage
  refused them and herdr was then replaced, instead of folding them into one.
