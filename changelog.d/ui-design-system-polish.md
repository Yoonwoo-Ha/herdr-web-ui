### Added
- Shared `UiFrame`, `UiBadge`, `UiMeter`, `UiSegmentedControl`, and `UiKbd` primitives built on
  Base UI and Ovis's native theme tokens, along with 22-palette-safe `--surface-well` and
  `--surface-frame-panel` tokens for clean two-tier card depth across all dark and light themes.

### Changed
- Refined the app shell header, split dividers, tabs, and status bar by removing resting shadows
  and borders from utility icon buttons, unifying status badges, and restoring crisp resting split
  seams without dimming inactive panes.
- Upgraded the subscription usage popover, Settings → Usage, Composer usage indicators, and PC load
  meters with scaled typography, grooved tracks, unified warning thresholds, middle-truncated
  account emails, aligned reset columns, and a live freshness footer.
- Reduced border soup and nested frames across chat work blocks, prompt approval cards, delegation
  cards, composer trays, terminal banners, sidebar sections, pull request dialogs, PC/device lists,
  FAP views, settings pages, command palette, onboarding flows, file viewers, diffs, and markdown.
- Unified passive and urgent notice banners onto neutral, notice-tint warning, and danger tiers
  while keeping device-paired notices strictly neutral in words.

### Fixed
- Fixed dark-mode segmented thumb inversion on four palettes, light-mode settings card surface
  collapse, invisible `ProgressBar` tracks on matching panel backgrounds, and double-border rings
  on floating overlays that paired `border` with `--shadow-pop`.
- Fixed mobile touch targets shrinking below 44px on account management, usage popover controls,
  terminal selection actions, and alert close buttons.
- Fixed undefined Tailwind classes in delegation cards, raw palette colors in PR badges, amber
  accent usage on primary submit buttons and active browser control indicators, unstyled Settings →
  About icons, `CodexHistoryDialog` header alignment, active-vs-removed usage account contrast,
  and non-compositor SVG spin and `left` progress animations.
