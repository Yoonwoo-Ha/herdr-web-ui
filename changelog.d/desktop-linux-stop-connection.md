### Fixed
- When you remove the Linux desktop app's `.deb` package, the uninstaller checks the connected
  herdr-core server before asking it to stop. If another session takes over the socket, its
  terminals keep running. Without Python 3, the uninstaller gives you manual steps instead.
