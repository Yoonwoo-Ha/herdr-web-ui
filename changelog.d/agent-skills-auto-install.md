### Added
- Ovis installs its agent skills (ovis-workspace and ovis-setup) where coding agents read them,
  `~/.agents/skills` and, where Claude Code is set up, its skills folder, and keeps them current with
  the running version on every start and after an update, each copy stamped with that version. A copy
  you edited, linked or put there yourself is left as it is, and an older Ovis on the same PC leaves a
  newer copy alone. Settings → Agents shows each skill's installed version beside this Ovis's, with
  Install or Update and Remove, and `ovis skill status|install|remove` does the same in a terminal. A
  removal holds for every Ovis on the PC until you install them again.
