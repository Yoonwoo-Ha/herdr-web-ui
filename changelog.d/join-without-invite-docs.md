### Changed
- Setting up a new PC no longer sends you to make an invite, which no Ovis app makes any more: the
  agent setup guide, the ovis-setup skill and INSTALL.md add the PC with your account id and a
  sign-in on any device. `ovis join` and the installers' `--join-file` stay for an invite line you
  already have, and their messages now point to `ovis login` (or `--add --account <id>`) instead of
  asking for a new invite.
