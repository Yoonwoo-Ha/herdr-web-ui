### Fixed
- A web page under an agent's browser control that was put into a split or a tab of its own stays when that placement is
  closed: the controlled page goes on beside the agent's pane, with its form state. It went with the empty terminal that
  it had been put beside. An uncontrolled localhost page can be redrawn when its placement closes.
- An agent reads why a browser control ended: its pane was closed, the page was closed, nobody used it for three hours,
  or its browser ended. Known browser-control refusals say in words what they mean. Other host errors, such as a closed
  pane reported as `pane_not_found`, retain their normal SDK error handling.
