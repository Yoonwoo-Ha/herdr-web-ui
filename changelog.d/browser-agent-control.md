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
  The same holds for a PC another Ovis added through the relay or by its address: an agent there
  drives its page in that PC's own agent browser, and the Ovis it was added to shows that panel
  beside the agent's pane with its frames and control row, and passes your takeover on to that PC.
  Closing it there lets its tab go of it on that PC, which closes the page once no tab holds it.
  Its frames cross only while a window shows the panel.
- An agent that drives a page can also connect Playwright to it (`chromium.connectOverCDP`), or
  another tool that speaks the Chrome DevTools Protocol: `browser.control` answers a `cdp`
  address on this PC's loopback, which takes the control's key in a header and which no other
  device reaches, the relay included. The tool sees that one page alone, beside the panel's own
  view of it: its cookie reads are refused and the cookies requests carry are left out of what
  it hears (a script it runs in the page still sees what the page's own scripts see), it sends
  no file, opens no other page and keeps the page's size, and while you hold the page its
  clicks, keys, navigations and scripts are refused. The connection closes with the control.
