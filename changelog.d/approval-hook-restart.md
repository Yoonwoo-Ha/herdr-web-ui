### Fixed
- On Linux and macOS, an agent started before Ovis restarted is heard again after the restart: its
  approval cards show and an agent's child in a terminal (OmO above all) ends its turns, where its
  hook used to go unanswered until the agent itself was started again. Agents started by a build
  before this one are not taken up.
