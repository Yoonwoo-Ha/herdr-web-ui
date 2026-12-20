### Added
- Key-bar Paste and double-tap paste in Direct typing mode now upload clipboard images and paste
  their quoted paths, matching the input line.
- Blocked OSC 52 copies from a pane now offer a one-tap Copy banner so mobile browsers can complete
  the copy inside a user gesture.
- Copying a terminal selection briefly pulses the copied cell boxes as visual confirmation.
- Single Korean 2-set jamo typed under sticky Ctrl or Alt modifiers on a phone keyboard now send
  their corresponding QWERTY chords (such as `Ctrl+C` from the 2-set C-key jamo).

### Fixed
- Touch-selection drags no longer stall when streaming terminal output detaches the row node that
  received `touchstart`.
