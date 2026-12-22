### Fixed
- A task given to another agent ends when that agent's process is gone from its open tab (killed, crashed
  or quit), with the reason `task_worker_gone`. It read `working` for up to two hours, and on Herdr a
  killed Claude Code read as a turn that had finished. An agent the person starts again in the same
  conversation within 30 seconds keeps its task.
