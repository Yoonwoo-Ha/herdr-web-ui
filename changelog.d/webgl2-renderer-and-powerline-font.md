### Changed
- WebGL2 terminal panes short-circuit GPU encoding and buffer uploads while hidden or covered by
  Chat, defer mirror DOM text sync into a page-wide 8 ms/rAF budget with `clip-path: inset(50%)`,
  and cache `measureLetterSpacing()` across resizes.
- WebGL2 `GlyphAtlas` starts at 4 MiB height and grows dynamically on demand with a high-water-mark
  scratch canvas, recovers WebGL2 after >1 s context loss, and shrinks the backdrop buffer while
  hidden or idle.
- DEC 2026 synchronized output holds extend on incoming activity (up to 12 s) with a late-timer
  guard, and a 904 B Powerline font subset loads ahead of the 1.2 MB Nerd Font.
