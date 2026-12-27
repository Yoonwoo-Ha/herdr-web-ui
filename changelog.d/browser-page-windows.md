### Added
- A web page that an agent or you use in the browser of a PC can open windows, as one does for "Sign in with
  Google". The newest shows in place of the page, under its own address, until it closes or you close it. Before
  this, the page itself went to where the window was to go, and never heard that you had signed in. An agent
  reads and uses the window in front, and closes it with `browser.close_window`. A tool such as Playwright gets
  each as a popup.

### Fixed
- The reason an agent gives as it hands you a page keeps the joining characters that Persian and other
  languages need, and a sign such as ⚠️ looks as it was written.
