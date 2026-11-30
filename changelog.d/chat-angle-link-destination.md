### Fixed
- A chat link whose address is wrapped in angle brackets, as Codex writes a path with a space in it
  (`[report.md](</home/u/My Project/report.md>)`), now opens that file instead of showing as text,
  and `[x](<a.md>)` no longer opens a path with the brackets in it. A link to a Windows path that
  starts with a drive (`C:\work\a.md`, `C:/work/a.md`) opens that file too, instead of showing only
  its label.
