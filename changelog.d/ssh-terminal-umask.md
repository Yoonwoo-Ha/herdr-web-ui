### Fixed
- Terminals on a PC connected over SSH use the account's own umask when Ovis started herdr there,
  instead of 077, which made every new file and folder readable by the owner alone. A herdr started
  before this update keeps 077 until it restarts.
