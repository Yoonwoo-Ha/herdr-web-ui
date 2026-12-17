### Added
- An agent can open any web page in a browser panel, not only a localhost page: a site opens on
  this PC and the panel shows the agent browser's view of it while the agent drives it, also for
  a site that does not let itself be embedded. `browser.open` puts the page beside the agent's
  pane, beside a new pane split off it (`"place":"split"`), in a new tab of its workspace
  (`"place":"tab"`), or beside a pane or tab it names, and answers with the panel, tab and pane.
  An agent's page stands in that pane's own panel whatever **Open files** is set to, and every
  window shows it at once, without a reload. A panel of a site no agent drives says so, with a
  link to open the site in a browser tab.
