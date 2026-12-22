### Fixed
- A phone no longer hears that it was removed, and no longer deletes its key, when the PC cannot read
  its list of devices or could not save a removal. The phone stays out until the PC is repaired, and
  then can connect again without a new QR code.
- When a device was disconnected from the account while the PC could not read its list of devices, the PC
  wrote an empty list over the damaged file. It now leaves the file for you to repair.
- A **Revoke all** that was cut off half way keeps every device out also while the PC cannot read its list
  of devices. A device of the account could still get in.
- When a removal could not be saved, the PC could drop every other device of the account the next time it read
  the account. It now reads the account again only once the removal is saved.
