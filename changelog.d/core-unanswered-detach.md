### Fixed
- herdr-core: when the core does not answer a terminal's detach within 10 seconds, Ovis drops its
  connection to the core and reconnects. Before, it could attach again while the core still held the
  old view, which kept that view's size until the next key press.
