### Changed
- Initial web bundle size is reduced by lazy-loading dialogs, `UpdateControls` Markdown, and
  terminal voice/side-question surfaces, and by fixing terminal WASM and post-load monospace font
  preloading on default-terminal launches.
- Source and diff viewing switches `@pierre/diffs` inside `DiffWorkerPool` to the WASM `highlights`
  engine and `@pierre/patches` diff library.
- Hot sidebar, tab, and pane components migrate to narrow `useSettingsSelector` subscriptions,
  replace scroll/MutationObserver/ResizeObserver edge checks with `IntersectionObserver` sentinels,
  batch `StatusMark` animation phase sync, and pause background intervals while hidden.

### Fixed
- `useRosterPane` no longer resubscribes on every render, hidden cached panes stop watching roster
  ticks, and `RosterActivity` ignores volatile title/progress updates from background panes.
- `<html translate="no">` prevents browser auto-translation from mutating React terminal text nodes.
