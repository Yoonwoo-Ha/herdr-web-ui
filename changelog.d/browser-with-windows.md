### Added
- On Linux, `OVIS_BROWSER_WINDOW=1` runs the browser that agents use with windows, on a virtual screen
  that nobody sees (Xvfb, which has to be installed): sites that refuse a headless browser open there
  too. It is off by default, and Ovis hides nothing of what drives the page.
