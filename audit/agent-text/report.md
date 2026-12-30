# Ovis agent text audit

**C won under the preregistered rule on both tasks.** The extra text improved the median by one point on each task. The full set never improved on the domain set. All 12 text-bearing runs scored 10. The six minimal runs ranged from 0 to 10, so the median conceals a real downside.

| Task, out of 10 | A · full | B · domain | C · minimal | Medians A / B / C |
| --- | --- | --- | --- | --- |
| [Relay starvation, #8445](../../scripts/agent-text-ablation/relay/results.json) | 10, 10, 10 | 10, 10, 10 | 10, 9, 8 | 10 / 10 / 9 |
| [Worker prompt decisions](../../scripts/agent-text-ablation/prompts/results.json) | 10, 10, 10 | 10, 10, 10 | 9, 0, 10 | 10 / 10 / 9 |

For each task A needed a median at least two above **both** smaller sets. Otherwise B needed at least two above C. Ties favored less text. These were separate decisions. The [relay plan](../../scripts/agent-text-ablation/relay/plan.json) and [worker plan](../../scripts/agent-text-ablation/prompts/plan.json) have timestamped input hashes in the adjacent registration files. No run was excluded.

## What changed the result

- **Relay.** All six A/B runs read the scheduling section of `docs/relay.md`. Two C implementations served a download after 62,128 interactive wire bytes. The [existing test](../../packages/mux/relay-mux-engine.test.ts) requires 65,536 and caught both across three routes. One also lost a judge point for blocking terminals when the bulk budget was full. The permanent tests now vary terminal writes between 1 and 4 KiB and check actual wire cost for small frames. The original broken engine passed 4/8 probe groups and the fixed reference passed 8/8.
- **Worker prompts.** All three A runs read the workspace skill and orchestration guide. All three B runs read the condensed guide. All C runs read the existing eval parser, the parallel review example and prompt types, then tried an absent skill path. The common source still carried domain clues. One produced no edit, scoring zero. Another allowed folder trust without hands-off consent. The [policy tests](../../apps/cli/worker-prompts.test.ts) check both permissions, prompt provenance and 5,000 mixed decisions. The CLI now derives the offline orchestration table from the same [typed rules](../../apps/cli/worker-prompts.ts). This classifier never grants live permissions.

## Exposure and blinding

The baseline was `a865cb055890aea5946f21a999fddf5b6689844b`. There was no tracked AGENTS.md or Cursor rule. Every run had a clean, history-free checkout, a fresh CLI context, Read and Edit only and no installed skills or MCP servers. The relay task restored the pre-fix engine and withheld the solution tests in every arm. The prompt task added the same typed stub in every arm. Per-task fingerprints of all other file paths, modes and blobs agree.

| Material | A | B | C |
| --- | --- | --- | --- |
| Available text | [483 files](../../scripts/agent-text-ablation/relay/files.txt), 1,580,858 bytes | Relay section and mux verifier README, 15,259 bytes, or coordinator guide, 2,320 bytes | 0 |
| Added system context for relay / prompts, bytes | 2,842 / 2,753 | 142 / 81 | 0 / 0 |
| Successful guidance reads, per run | Relay 2,764–3,837 bytes or worker 19,586 | Relay 2,764–2,765 or worker 2,320 | 0 |

A supplied an index and the two shipped skills' front matter. B supplied its index. Bodies were optional. **480 of 483** paths received no successful Read. This includes the setup skill, all six verifier READMEs, the other six SDK guides, CONTRIBUTING and both review configurations. The [inventory](inventory.tsv) gives counts for every file. A tool-free control also opened `.coderabbit.yaml` at CLI startup. Its OS opens are separate from requested reads. Tool results were checked against source text and system calls. The audit initially stopped on startup opens and resumed with the same outputs after these were accounted for. Raw conversations stay out of the repository.

Each Sonnet 5.6 submission earned up to eight points from probes against compiled JavaScript. A fresh tool-free Opus 5.6 session awarded two binary points using only anonymized code changes and built artifacts. The [relay](relay-ablation.zip) and [worker](prompts-ablation.zip) archives contain the blind packets and builds. The latter preserves the exact B fixture and original registered runner for comparison. The unchanged stub received zero by rule and also failed every probe and both judge criteria on replay.

## Scope and enforcement

[Claims](claims.tsv) and [specs](specs.tsv) locate 434 related claim groups using inclusive baseline line ranges in 56 complete files and selected generated prompts in eight source files. R repeats code, E is mechanically checkable and J requires judgment. Evidence names the implementation or check, including partial targets. File sizes repeat per group. Use the inventory for totals. Release history, legal and community text, executable models and fixtures are marked separately.

- Removed six verifier READMEs and the duplicate review rule map. [Recording pins](../../scripts/record-verified.ts) now requires successful checks and unchanged source. [Workflow tests](../../scripts/privileged-jobs-workflow.test.ts) cover PR privileges and shell interpolation. [Terminal tests](../../apps/web/client/terminal/connection.test.ts) cover ordered byte delivery and read-only states.
- Removed CodeRabbit's custom prose and guideline imports. [Configured reviewer exposure](../../scripts/agent-text-audit.test.ts) fell from 9,367 bytes to zero, including 8,105 bytes of potentially imported CONTRIBUTING content. This is a configuration measure. The experiment did not run CodeRabbit.
- Preserved public installation and interoperability guides, executable examples, and the two product skills installed by [Ovis](../../apps/host/services/agent-skills.ts). Both manifests and the remaining six reference files total 19,262 bytes, down from 71,573 across nine files. [Skill evals](../../scripts/skill-evals.ts) validate command flags, SDK names, literal JSON arguments and typed scenarios. All seven CLI guide names still work.

Three samples per condition cannot establish equivalence or isolate the effect of a single file. The results apply to these tasks and this harness. The coding tasks did not exercise live installations, every browser/IME combination, third-party review behavior or every endpoint. Existing public material was trimmed for duplication and accuracy independently of whether a coding worker opened it.

Run `python3 scripts/agent-text-ablation/score.py` from a checkout containing the baseline to verify the recorded hashes, classifications, sessions, exposures and scores offline. Append `--inventory` to refresh the byte table. The two replay programs call models only during fresh solving and grading.
