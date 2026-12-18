### Added
- An agent in a pane can drive a page shown as a browser panel: open it, read its text and
  elements, click, type, press keys, scroll and take screenshots, with `ovis sdk call browser.*`
  or `client.browser.control()` in the SDK, and the ovis-workspace skill tells agents how. No one
  is asked first. The page runs in the agent browser, a headless Chrome, Chromium, Edge or Brave
  installed on this PC that Ovis runs with a profile of its own, never your browser's cookies or
  sign-ins. That profile is kept in Ovis's state folder, so what an agent signs in to stays
  signed in for its next control; an agent can ask for an empty profile instead, gone when its
  control ends. On Linux that profile's cookies are locked with Chrome's own key, not your
  desktop keyring, so a locked keyring cannot hold the agent's pages; the folder is readable by
  your user alone. The browser runs only while an agent drives a page in it. The agent drives that
  one page only. While the agent drives it, the panel shows its page and what it last did.
  Clicking, scrolling or typing in the panel takes the page over at once: the agent's actions stop
  until you press **Let the agent continue** or leave the page alone for 10 seconds. The control
  ends with the agent's pane or with the panel.
