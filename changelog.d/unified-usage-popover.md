### Added
- Subscription usage now defaults to an All PCs view that merges plan limits across connected PCs,
  deduplicates shared accounts using the newest reading, and tags remote-only accounts with their
  origin PC.
- The subscription usage popover includes a compact PC source switcher, a quick Used/Remaining
  toggle, elapsed-time pace ticks on meter bars, and collapsible per-model limits, while the
  composer also shows plan usage on remote panes matching the active usage source.

### Changed
- Consolidated client usage polling into a single shared store routed by global server ID,
  eliminating duplicate polling loops, stale source flashes on PC switch, and repeated multi-account
  provider headers across the sidebar chips, usage popover, and Settings → Usage.
