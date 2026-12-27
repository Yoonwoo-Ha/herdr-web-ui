### Fixed
- On a Mac without git the new screens say so. Before this a clone was offered there, and failed with
  a line in English. With herdr-core, Ovis no longer starts git every few seconds on such a Mac,
  which can bring up macOS's window that offers to install the developer tools.
- Work at the address of a repository no longer clones to the wrong PC: for a PC that was added with
  `hc machine add` it was looked up and cloned on the PC that Ovis runs on. The form now says that
  this does not work on such a PC yet.
