### Added
- Settings > Agents has **Lead agents** (off by default, under Let agents call other agents): an agent
  you start on this PC may open OmO agents that edit files and run commands as you in a git checkout,
  give them their own workspace and `TMPDIR`/`DORI_*` variables, keep giving them work for up to a day,
  read the reports they send back, and take them back after it restarts. Its agents keep running when
  its own pane closes.
- Agent tools: `agent_model` reads the models and reasoning levels a child offers and picks one, and a
  task for an OmO child may be several lines.
