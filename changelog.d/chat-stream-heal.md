### Fixed
- While an answer streams into Chat, a half-written `**bold**`, `~~strike~~`, `*italic*`, inline
  code or link no longer flashes as raw `**`, backticks or `[words](` until it closes: the last line
  is drawn as it will read once whole. What is copied, and the finished answer, stay exactly as the
  agent wrote them.
