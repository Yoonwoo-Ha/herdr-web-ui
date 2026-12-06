### Changed
- A PC signed in to an account asks the account service less than half as often while nothing in
  the account changes: it reads the account's device list again only when the service says it
  changed, and at least once an hour.
