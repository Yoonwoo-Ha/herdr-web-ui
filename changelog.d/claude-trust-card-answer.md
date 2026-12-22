### Fixed
- Answering Claude Code's "Trust this folder?" card from the chat no longer fails with "The
  interactive prompt changed". Claude draws that check before it has a session, so Ovis had no
  session to pin the answer to and refused it; it now pins the pane's one Claude process instead,
  and still refuses when another process, a named session or a changed dialog is in front.
  (by @dudedagger42)
