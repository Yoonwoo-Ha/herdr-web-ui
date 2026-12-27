### Fixed
- A web page that an agent opened for you stays beside its pane when the agent is done with it (`browser.end`), and no
  longer closes at once. Ask for more in the same conversation, and the agent goes on there as it left it. Any other agent
  gets a new page at the panel's address, with nothing of what was written in the one before. `browser.close` closes a page
  and its panel.
- What an agent has under way in a web page ends as soon as its control does, or as you take the page over. A read or a
  press that the page did not answer held up whoever came next, for up to half a minute.
