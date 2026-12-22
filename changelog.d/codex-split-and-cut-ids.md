### Fixed
- Chat follows the focused column of Codex's `/btw` and `/side` split again, for the layout Codex has drawn
  since 0.171, instead of falling back to the terminal's text.
- On a short or narrow terminal, a `thread-id` that Codex cuts with "…" still identifies the conversation when it
  fits only one, held by this Codex process or, on Linux, by the shared daemon of its own Codex home.
