### Fixed
- Saving a reply comment now closes another comment form on the same quote that only holds a copy
  of it, in the other half of a split or in another browser window, and clears that copy, so the
  comment is not saved twice. Each form keeps the words typed in it.
- High-contrast mode (`prefers-contrast: more`) now strengthens borders across all built-in themes
  and palettes instead of only Amber.
- Hovering or pressing an inactive Chat/Terminal switch option on narrow viewports (768px and
  below) now stays inside the switch track while keeping its 44px touch target.
- A split pane title's keyboard focus ring is no longer clipped by its container while long titles
  still truncate on a single line with an ellipsis.
