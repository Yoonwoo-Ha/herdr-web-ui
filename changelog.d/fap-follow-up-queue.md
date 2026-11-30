### Added
- An agent's message to its child while the child's turn runs no longer fails as busy: as the FAP
  spec says for `delivery: auto` and `follow_up`, it waits behind that turn and goes when the turn
  ends, oldest first, up to eight per child. An unkeyed `auto` send to an attached FAP agent that
  can steer steers the running turn instead. Its receipt and watch name the queued turn from the
  start.
### Fixed
- An attached FAP agent's late frame (one naming another turn by `turn_id`, or one written before
  it acknowledged the prompt) no longer ends or fills the turn after it.
