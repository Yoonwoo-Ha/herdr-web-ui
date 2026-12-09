### Removed
- Agents calling other agents: Ovis FAP, the `ovis agent` command, the agent tools an agent got at
  launch, the ACP keeper that ran the agents they called, and **Settings → Agent calls**. Agents you
  start yourself keep their chat, live replies, cards, model picker and Stop as before. A called agent
  an earlier version left running in its own pane is ended when Ovis next starts, and Ovis removes the
  `acp` and `agent-tools` folders it kept in its state folder. `/api/fap`, `/api/agent-tools/always`,
  `/api/pane/turn/cancel`, `/api/pane/turn/release`, `/api/pane/turn/cancel-children` and the
  `fap-events` message are gone on purpose, an exception to the API only growing: an older app sees
  the feature missing and uses the Stop key as before, and an older PC's agent asking this PC is told
  it does not take agent calls.
