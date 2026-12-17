### Added
- An agent in a pane can drive a page its tab shows as a browser panel: open it, read its text and
  elements, click, type, press keys, scroll and take screenshots, with `ovis sdk call browser.*`
  or `client.browser.control()` in the SDK, and the ovis-workspace skill tells agents how. No one
  is asked first. The page runs in a headless Chrome, Chromium, Edge or Brave installed on that PC,
  started for that agent alone with an empty profile of its own, never your browser's cookies or
  sign-ins. No request of that browser leaves this PC: an HTTP or WebSocket request elsewhere,
  from any page or window of it, fails, and WebRTC sends nothing (the name of an outside address
  is still looked up on this PC). The agent drives that one page only. While the
  agent drives it, the panel shows its page and what it last did. Clicking, scrolling or typing in
  the panel takes the page over at once: the agent's actions stop until you press **Let the agent
  continue** or leave the page alone for 10 seconds. The control ends with the agent's pane, with
  its tab's hold on the panel, or with the panel.
