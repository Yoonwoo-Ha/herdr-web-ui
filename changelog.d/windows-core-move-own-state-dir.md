### Fixed
- On Windows, the installer now moves a herdr plugin switched to herdr-core in Settings to herdr-core
  also when the plugin's settings name their own `OVIS_STATE_DIR` or `PORT`. Before, it kept the
  plugin and kept asking to switch in Settings.
