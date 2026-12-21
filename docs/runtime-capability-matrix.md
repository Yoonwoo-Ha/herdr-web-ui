# Runtime capability matrix

Ovis supports everyday terminal and Chat workflows on both runtimes. On supported fresh PCs
the installer prefers `herdr-core`. Existing herdr installations keep their runtime and agents
keep their native launch and recovery behavior. Moving is optional. The server checks the
operations the runtime supports, and each viewer uses the features its connection advertises.

## Current capabilities

| Capability | herdr TUI | herdr-core | Migration meaning |
|---|---|---|---|
| Live terminal | PTY attach through `herdr terminal attach` | hc attach stream | The terminal remains live, but history and viewport behavior differ |
| Agent discovery | Runtime detects the foreground job | Runtime passes through agent reports | Agents without a confirmed state appear under **Status unknown** |
| Start and resume | Open the created terminal for an unconfirmed launch and keep a refused first message | Same | Check the pane before retrying |
| Approvals and alerts | The runtime detects waits. Ovis also checks live Claude and Codex prompts | Ovis supplements agent reports with verified prompts | A wait can hold a send. A missing report never authorizes one |
| Phone reading | The live viewport is shared. Reading mode offers a searchable copy of up to 2,000 recent lines | Each viewer searches and selects its own loaded output when the connection advertises `terminal-history` | Copies only change on refresh. Core viewers can follow live output independently |
| Model choice | Agent controls when supported, otherwise Open Terminal when the agent requires it | Same, with guarded native commands on supported hosts | A terminal link types nothing. A model change must be confirmed by the agent |
| Herdr plugins | Available through herdr's plugin API | Refused by the core adapter | Warn before migration |
| Pins and finish labels | Ovis keeps its local preferences | Core terminal labels can be shared with other core clients | Migration improves cross-client sharing |
| hc machines and machine jobs | Use the terminal for manual jobs | Job controls require the core to advertise run, get, read and kill | SDK waits leave running jobs intact |
| Worktrees | Supported through herdr | Supported by Ovis's core adapter on the local core | Keep this row aligned with the implementation |

## Migration rules

- A running command or active agent is a blocker for immediate migration. The existing move waits
  for it and shows the pane that holds the work.
- An agent whose conversation cannot be safely ended and reopened is a blocker. The person must
  handle it in the terminal first.
- Scrollback, shell processes and hand-set shell variables are warnings because they do not move.
- The preview explains plugin availability, per-device history and how agent status can change.
- Windows and a Herdr app-owned core keep the existing unavailable responses. They are not moved by
  the TUI migration flow.

## Validation

The same checks apply to both runtimes. Test new launches, resumes, rejected first messages
and the terminal fallback. For prompts, check one notification per asking, no duplicate
answers and unchanged delivery authority. For a move, check changed terminals, conversations,
holders, rollback and interrupted recovery. The runtime and prompt suites run in
`apps/host/herdr-core/runtime.test.ts` and `apps/host/core/card-waiting-hub.test.ts`.

Run the phone checks with `bun scripts/terminal-tap-click-demo-regression.ts` and
`bun scripts/core-history-scroll-demo-regression.ts`. Use
`bun run check run --build bun scripts/pane-find-regression.ts` for the shared viewport
and use the [typing benchmark](benchmark.md) in isolated sessions.

## Implementation sources

- Runtime capability declarations live in `apps/host/runtime/capabilities.ts`.
- The move plan and journal live in `apps/host/services/machines/runtime-move-*`.
- The browser preview is `apps/web/src/components/RuntimeMove.tsx` and
  `apps/web/src/components/RuntimeMoveViews.tsx`.
- The core adapter's supported calls live in `apps/host/herdr-core/core-wire-answers.ts`.
