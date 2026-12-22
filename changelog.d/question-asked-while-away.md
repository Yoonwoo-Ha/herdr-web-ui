### Fixed
- An alert for an agent's question is no longer lost when Ovis restarts or updates, when the connection to another PC
  drops, or when herdr's events are interrupted. A question that still waits afterwards is told once on each device,
  and not again if you were told before.
- The alert for a question on another PC is now called off when its terminal closes before the alert goes out, and it
  names the right terminal after a move.
