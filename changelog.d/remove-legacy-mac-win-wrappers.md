### Removed
- Retired the legacy Ovis for Mac app (`app/mac`) and Ovis for Windows setup app (`app/windows`) and
  their release workflows in favor of the desktop app. Installed copies keep working and their server
  keeps updating; `/Ovis.exe` now downloads the desktop installer, and `/Ovis.dmg` opens the home page,
  whose download button picks the build for the Mac's CPU.
- Removed the legacy `herdrweb.dev` root redirect stubs from `site/` while keeping `site/demo/`.
