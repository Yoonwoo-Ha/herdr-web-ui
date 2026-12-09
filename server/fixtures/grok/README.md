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
