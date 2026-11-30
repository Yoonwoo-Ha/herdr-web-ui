### Fixed
- Typing into a pane over the HTTP input and keys routes now hands an agent's child session there to you, as
  the chat and the terminal do, so its parent agent stops sending to it.
- A chat message sent from the queue once the agent is free now gets its turn and receipt, as a message
  sent at once does.
