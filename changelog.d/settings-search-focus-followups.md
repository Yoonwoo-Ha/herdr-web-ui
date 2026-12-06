### Fixed
- Settings search results now land on the matched group instead of the page tab or an unrelated
  hidden group, match only a setting's label, description and keywords rather than transient
  conditions or control children, and fold Unicode characters consistently when ranking groups.
- Navigating by keyboard (such as Tab from the Settings tab list into the page body) now cancels a
  pending focus landing for a late-loading Settings group so focus is no longer stolen when the
  group arrives.
- Clarified in Settings → Chat → Panes open in that Auto opens agent panes in Chat on a touch
  screen and in Terminal otherwise, while shell panes always open in Terminal.
