### Fixed
- When you move a PC to another account, Ovis now limits the delay requested by the account
  service to 60 seconds. A large `Retry-After` value could stall the move for hours or cause
  immediate retries. (by @lostxiaoq)
