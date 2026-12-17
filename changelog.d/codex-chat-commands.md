### Added
- In a Codex pane on Ovis's own Codex server (`OVIS_CODEX_APP_SERVER=1`), Chat finishes `$skill`,
  `/review`, `/rename <name>`, `/goal`, `/status`, `/usage`, `/mcp` and `/skills` without the
  terminal: each goes to Codex as its own request, and what Codex answered shows under the message.
  A command Codex does not take that way is typed as before.

### Fixed
- After a `/review` in a Codex pane on Ovis's own Codex server, Chat can still send to that pane and
  answer its approvals. The review made Chat lose track of the pane's conversation.
