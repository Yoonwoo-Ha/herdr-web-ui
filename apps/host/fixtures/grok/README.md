# Grok native captures

Captured with Grok CLI in an isolated temporary Grok home and a loopback fake model (1.0.50 unless
named). No account credentials or user history were used. Session ids and local paths are normalized and envelope
metadata is removed; text and event ordering are preserved.

- `nested-rewind.jsonl` is the physical log after native conversation-only rewinds to prompt
  indices 1, 1 and 0 with replacement prompts; `native-replay.jsonl` is the final native
  `session/load` replay. The six physical user records reduce to one active user prompt. These
  captures establish rewind and display behavior, not TUI session identity or tool patch semantics.
- `native-tool.jsonl` requests a fictional printf command and records one call and two updates;
  the completion omits rawInput and replaces content. Null updates and diff replacement still use
  synthetic contract fixtures.
- `pictures-1.0.67.jsonl` is a Grok 1.0.67 session that sent an attached picture and read another
  with its file read tool; the test reads each picture back by its digest.
- `unified-2.0.13.json` comes from the Linux Grok 2.0.13 [unified] TUI with a loopback
  chat-completions model. The first prompt called Read on a temporary sample file. The second got
  a text reply. The fixture keeps the SQLite ItemTable manifest and turn model, the prior root,
  and the byte-exact cursorDiskKV blobs reachable through the roots' display turns (base64).
  Model context, environment, and intermediate checkpoints are omitted. The Linux process listed
  its PID and start ticks in active_sessions.json and held a write flock on its session lease.
