### Fixed
- The `/` menu of a Devin that runs with a home folder of its own takes the skills of a project from up to that folder,
  and no longer from up to the home folder of Ovis.
- The `/` menu of an OpenCode whose settings folder was moved with `XDG_CONFIG_HOME` has the commands and skills from
  there again, also where Ovis itself runs without that.
