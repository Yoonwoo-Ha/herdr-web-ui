### Changed
- The new screens pair a device and take the access token themselves. A QR code or a bookmark with a
  token opens the page it names, and a device that was signed out stays on its page until it is let in
  again, where the earlier screens opened for that before.
- While a PC is off, the new screens still show the list and the chats a device had open. That is more
  than 0.5.19 showed, which waited for the PC. A device that was signed out or removed hides them in
  every tab once it hears so, until it is let in again.
