### Fixed
- Push notification translation now looks up only the table's own keys, so free-text alert bodies
  matching `Object.prototype` property names such as `constructor` or `__proto__` are kept as-is.
- Changing the browser or OS language while Ovis is set to System language now updates the push
  notification language immediately without reopening the app.
- Opening a new Ovis window no longer clears the installed app's icon badge set by another window
  before the new window receives its first connected roster snapshot.
