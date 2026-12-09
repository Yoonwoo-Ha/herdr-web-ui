# Recorded skill invocations

One real invocation of a throwaway project skill, `probe-skill` (body `Reply with the single word PROBED.`), from each agent, run with the argument `hello` in a fresh repository. Each file holds only the records of that probe session, copied from the agent's own store; a database store is written as one `{ "table", "row" }` object per line.

Sanitizing:
- Paths under the home directory are rewritten to `/home/u`; the `$TMPDIR` probe paths are left as recorded.
- Inside JSON strings, the letter `s` of any `s`,`k`,`-` sequence is written as the JSON escape `\u0073`, so every line parses to the same value and a plain-text secret scan stays quiet.
- No tokens are present. `devin-tool.jsonl` replaces every `system` message's content with `(system message omitted)`, and `grok-read.jsonl` keeps only the prompt, the `read_file` call on the SKILL.md, the answer and `turn_completed`.

| File | Version | What it shows |
| --- | --- | --- |
| `claude.jsonl` | Claude Code 2.1.301 | typed `/probe-skill hello` |
| `codex.jsonl` | codex-cli 0.162.1 | typed `$probe-skill hello` |
| `omp.jsonl` | omp 18.8.7 | typed `/skill:probe-skill hello` |
| `gjc.jsonl` | gjc 0.18.9 | typed `/skill:probe-skill hello` |
| `opencode.jsonl` | opencode 1.17.15 | `--command probe-skill hello` |
| `devin.jsonl` | Devin CLI 3000.11.3 | typed `/probe-skill hello` |
| `devin-tool.jsonl` | Devin CLI 3000.11.234 | the model calling the `skill` tool |
| `agy.jsonl` | agy 1.2.16 | typed `/probe-skill hello` |
| `agy-read.jsonl` | agy 1.4.12 | the model reading the SKILL.md with `read_file` |
| `grok.jsonl` | grok 1.0.67 | typed `/probe-skill hello` |
| `grok-read.jsonl` | grok 1.0.67 | the model reading the SKILL.md with `read_file` |
| `hermes.txt`, `hermes-bundle.txt` | Hermes Agent 0.21.5 | the messages Hermes' own `build_skill_invocation_message` and `build_bundle_invocation_message` build for `/probe-skill hello` and a two-skill `/probe-bundle hello`, generated offline with no model call |
