### Fixed
- The first message you write in New work now also reaches an agent that npm installed on Windows, and one that starts
  from `cmd.exe` or another shell that cannot hand it on. Ovis sends it as a chat message once the agent is ready. If
  the agent asks something first, such as whether to trust the folder, the message stays with you, not sent.
