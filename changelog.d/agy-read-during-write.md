### Fixed
- An Agy chat shows "The conversation could not be read" less often while Agy writes during a read: a ledger
  that changed while its read prefix was checked is checked again, and a database copy that met an in-place
  write is taken again, a few times each. (by @Yoonwoo-Ha)
