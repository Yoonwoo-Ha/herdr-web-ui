### Changed
- Plan limits read Antigravity's quota from its own CLI (`agy --print /usage`) only. Ovis no longer
  reads Antigravity's sign-in from the keyring or its token file, nor asks Google's quota service
  with it, as Antigravity's terms let only its own CLI use that sign-in. Its limits are no longer
  named by the account's email, Linux no longer needs `secret-tool` for them, and an Antigravity
  meter you had hidden shows once more after the update: hide it again to keep it hidden. One
  Antigravity meter stands for whichever Google account the CLI is signed in to.
