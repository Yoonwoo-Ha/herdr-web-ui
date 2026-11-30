### Fixed
- Key bar keys now work while the phone keyboard is still composing a word (a Korean syllable half
  typed): the word goes to the terminal first, once, then the key, and the keyboard stays up. They
  used to do nothing until the word was finished.
- A Ctrl or Alt held on the key bar now applies to letters from a phone keyboard that composes even
  English words (predictive text), so a locked Ctrl and c, c, c sends Ctrl+C three times instead of
  typing "ccc".

### Changed
- A locked Ctrl, Alt or Shift on the key bar (two taps) shows a small lock on its key; one tap still
  only lights it for the next key.
