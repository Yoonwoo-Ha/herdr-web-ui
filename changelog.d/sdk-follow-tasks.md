### Added
- `ovis sdk follow TASK_ID...` is one command that waits for the tasks an agent handed out. It returns when one
  of them reports, ends, dies or shows a new prompt, or when Ovis restarted, and says what to do next. Run again
  after it was cut off, it misses nothing. The `ovis-workspace` skill and `ovis sdk guide orchestration` name it
  as the way to wait.
