### Fixed
- Mobile terminals now default to 11px text so 1.16× Pretendard Hangul matches the previous release's visual size, legacy 13px/14px defaults migrate cleanly (including against stale older tabs), and explicit font choices propagate across already-open tabs.
- Touch swipes and flings in fullscreen Codex terminals now target the transcript band derived from the live screen below Codex's top bar and pinned prompt header and above its composer, instead of hardcoding row 2.
