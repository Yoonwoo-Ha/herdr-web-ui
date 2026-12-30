### Added
- An agent can attach a file to a web page by itself, as your CV to an application, with `browser.give_files`. It
  works in the browser of Ovis and in your own Chrome, where the files may have 32 MB together. You see the names of the
  files over the page. Keys, `.env` files and Ovis's own records are never given.

### Fixed
- A file that you pick for a page in your own Chrome gets there. Before this, Ovis said that the page did not get it.
