### Fixed
- **Settings → Alerts → Also send to** no longer loses an alert when another terminal's comes right after it. Each
  terminal keeps its own, and those that come together go out as one message, questions first. JSON still gets one
  post for each alert. If the service asks Ovis to wait, Ovis waits as long as asked, at most ten minutes.
- Messages to ntfy, Slack, Discord and Telegram come in the app's language. For a destination set up before, press
  **Save** once under **Also send to**. JSON stays in English.
