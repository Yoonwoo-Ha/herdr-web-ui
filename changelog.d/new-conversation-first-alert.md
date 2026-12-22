### Fixed
- The first finish or question of a new conversation (`/clear`, `/new`, `/resume`) no longer goes without its
  notification when Ovis reads the pane list before the notification is due. A Codex turn read while it still worked
  lost it for good.
- A finish right before a `/clear` is still notified. When the conversation changed since, the notification names the
  folder and tab, not a conversation.
