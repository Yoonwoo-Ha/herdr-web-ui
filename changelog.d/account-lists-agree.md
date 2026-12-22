### Fixed
- Settings and Manage account now show the same PCs when your account cannot be read for a moment. A failed read
  used to empty the list of PCs in one place and replace it with "PCs could not be loaded." in another; both now
  keep the PCs they last read. The same goes for a PC waiting to be added, and for the list of your devices.
- When you sign out or sign in to another account in one tab, the other tabs now follow at once. They used to go on
  showing the first account's PCs, devices and PCs waiting to be added until you came back to them.
- Removing a device from a PC's own list does nothing once another tab has signed in to another account. It used to
  ask that other account to remove the device.
