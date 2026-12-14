# Hermes Agent 0.23.6 composer captures

These are the last 12 rows of `tmux capture-pane -e -p` in a 32-row Linux pane.
Each file names the layout and column count. The CLI ran from tag `v0.23.6`
at `a6d60eda2a` with a temporary home, a loopback chat-completions server,
`hermes chat --cli`, and `display.cli_layout` set to `modern` or `classic`.

The first prompt received "Done." to leave a real answer heading above the idle input.
The second request stayed open for two redraws. In both states the draft is a
bracketed paste of three lines ending in a divider and a bare ☤.
The extra classic 49-column capture uses Ctrl+V with an isolated clipboard stub
that supplies a one-pixel PNG. Hermes draws the attachment above the input.

The separate `modern-49-clipped.ansi` capture keeps the 10 rows of the complete
input frame. In a fresh session, Alt+Enter separated nine lines. Hermes scrolled
the first line and its prompt off the eight-row editor. The final arrow is typed text.

`modern-resize.json` records the same ten-line draft during and after a resize
from 51 to 49 columns. Its last three lines imitate a rule, an arrow and the
status bar. During the redraw only eight lines of draft text are visible.
Hermes restores its own rule and status bar around them in the second frame.
