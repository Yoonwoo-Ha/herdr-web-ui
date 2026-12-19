### Fixed
- A Chat message sent to Pi while it is working now queues on Windows and WSL too. Ovis pressed Alt+Enter, which Pi uses for follow-ups only elsewhere (it uses Ctrl+Q there), so the text sat unsent in Pi's input box. Ovis now uses the key Pi binds, including one set in Pi's `keybindings.json`.
