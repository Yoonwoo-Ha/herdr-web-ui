### Added
- An agent can work in your own Chrome, with the sites you are signed in to: on the PC where your agents run, or on another
  one that it reaches over SSH, each a Mac or with Linux. In the new Ovis screens, connect it once under
  **Browser → My browsers** in the settings: Chrome asks you to add Microsoft's Playwright Extension and to press “Allow”.
  Then tell an agent to do something “in my Chrome”. Ovis asks you first: once for each conversation, or once for each turn
  where it cannot tell an agent's conversations apart, and once more after Ovis was started again. You can take that back or
  disconnect at any time. An agent gets only the tabs that Ovis opened for it, in a window of their own: no other tab, no
  cookies, no files, and nothing on your PCs or in your networks.
### Changed
- The settings of the new Ovis screens have a page **Browser**, with **My browsers**, **I press the last button myself** (it stood under
  Permissions) and **Agents on a web page** (it stood under Appearance).
- An agent that opens a web page which another agent uses gets a page of its own, and is no longer told that the page is taken.
- Where eight web pages are open on a PC, one more takes the place of the one that nobody has used for the longest time, ten
  minutes at least. Until now it was refused until somebody closed one.
### Fixed
- The web page beside a pane is no longer left without a picture where its window opens, or changes its size, just as Chrome does
  not answer.
- Whoever opens a web page's window just as that page goes on no longer sees the page before under the next one's address, and an
  agent is given no picture of a page that you had taken over and that has gone on since.
