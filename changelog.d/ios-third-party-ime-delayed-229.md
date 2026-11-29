### Fixed
- Direct terminal typing on iOS Safari with third-party keyboard extensions (such as Doubao, Sogou,
  or Gboard) no longer drops characters or punctuation edits when `beforeinput` and `input`
  arrive in a later IPC turn after `keydown` (`keyCode: 229`).
