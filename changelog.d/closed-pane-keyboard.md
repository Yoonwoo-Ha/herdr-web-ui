### Fixed
- When a pane closes with the keyboard in it, the pane shown in its place now takes the keyboard, whoever
  closed it: this device, another one, an agent, or a shell that exits. The pane was drawn as the current
  one while the focus stayed on the page, so typing went nowhere until the pane was clicked.
