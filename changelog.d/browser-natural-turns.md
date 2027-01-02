### Changed
- You and an agent now use a web page together without taking turns by hand. Press, type or scroll in
  the page whenever you like, and it is yours with that: **Take over** and **Use it** are gone. The agent
  stops, sees nothing of the page meanwhile, and goes on by itself once you leave it alone, or as soon
  as you send it a message. It looks at what you have done before it does anything else.
- Once you have signed in where an agent asked you to, it goes on by itself. For anything else it asks
  you to do on a page, tell it in the chat that you are done, or press the button as before.
- A page that you open beside an agent's chat is there for that agent once you send it a message, and
  needs no **Hand it to** any more.
- For agents: `browser.read`, `browser.screenshot`, `browser.wait` and `browser.collect` wait while the
  person uses the page instead of failing at once. Once the person has done something there, any other
  call fails one time with `browser_page_used` unless the agent has looked at the page since.
