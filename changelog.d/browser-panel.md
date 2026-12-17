### Added
- A page a PC serves on its own localhost, such as a dev server, opened beside the pane is now the
  browser panel of that pane's tab. The server keeps it: the same page shows again after a reload
  or a dropped connection, and in another wide window in front of that tab. It leaves the window
  when another tab comes in front and is back with its own tab. **About this page**, in the
  page's header, says which PC serves it, that it is shown in this window with this browser's own
  cookies and sign-ins, which tab holds it and what closing it ends. No browser is started for it.
  One PC keeps up to 8 such pages.
- With **Web links** set to open beside the pane, a `localhost` link in a pane of a PC connected
  over SSH opens as that PC's page, through a port Ovis forwards to it, in a window on the PC that
  runs Ovis. The port closes once no page is shown through it any more. In a window anywhere else,
  and through the relay, the panel says why the page is not shown.
- SDK: `client.browser` lists, opens, shows and closes a PC's browser panels (`list`, `open`,
  `get`, `display`, `close`). A page of another computer, a closed panel, a profile that is not
  shared and a PC that cannot show pages are each refused with a code of their own.
