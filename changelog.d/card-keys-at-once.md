### Fixed
- On herdr-core, an answer to an agent's question or menu reaches only the card you answered, as an approval's
  already does. If someone had just typed in that terminal, each key could wait up to three seconds and then land on
  the card that came up next. The same goes for the keys that open and close the waiting questions of Codex and OmO.
- On herdr-core, an interrupt sent through the SDK stops the agent at once, not up to three seconds later.
