### Changed

- Reduce Ghostty WASM multi-pane linear memory growth by ~35% across tab churn using an exact-size coalescing whole-page heap (`wasm_page_heap`), cap Kitty image/placement metadata at 4,096 entries on WASM, and pre-reserve single-chunk direct Kitty payloads.
- Pre-warm unseen wide CJK/Hangul glyphs during browser idle slices with a 32-bit ASCII fast-skip scanner so initial scrollback reveals avoid font-fallback layout stalls.
- Trim trailing spaces/tabs and trailing blank lines from copied terminal selections while preserving leading indentation and internal blank lines.
- Extend DECSET 2026 synchronized output holds with an RTT-aware quiet window as redraw chunks arrive over slow links, capped at 20 seconds so abandoned blocks still paint.
