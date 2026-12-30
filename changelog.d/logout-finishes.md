### Fixed
- `ovis logout` on a PC that never had its account's list of devices no longer keeps every device out
  until Ovis restarts: adding the PC again, or pairing a device at it, ends that. Until then the
  command says that no device gets in, and why. It also says that the devices it revoked stay out
  after the next `ovis login`, and how each comes back.
- `ovis status` and `ovis logout` count the devices that use the PC through your account.
