### Fixed
- Chat stays in a Codex conversation while you type in its terminal, while Codex asks whether it may run
  a command and while a list is open there. It showed the terminal's text until all of that was gone.
- Chat finds the conversation of a Codex that npm's launcher or a script has started, on Windows and with
  an older Node.js, and of one on an app server you run yourself (`codex --remote`), also with several tabs
  on that server.
- Chat no longer shows another Codex conversation of the folder because a tool prints it.
- `/status`, a second Codex in the same terminal, `codex resume` with options before the ID and a Windows
  folder that is written in other letters no longer leave Chat with the terminal's text.
