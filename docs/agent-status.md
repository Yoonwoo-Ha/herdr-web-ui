# How Ovis checks agent status

Start with the pane on the selected PC. A status answers what the occupant is doing.
A [session binding](../packages/protocol/live-session.ts) identifies a particular conversation.
Every targeted action still needs its own live checks. Terminal input and output keep flowing
while Chat looks for a conversation.

## Choose the right observation

| Question | Use | What it establishes |
| --- | --- | --- |
| What did the runtime report? | [herdr events](../apps/host/herdr-host/collector.ts) or [herdr-core](../packages/hc/core-model.ts) | The program, its status and any available report time |
| Has this turn finished? | [CompletionTracker](../apps/host/panes/completion.ts) | The current turn, including unread finishes and verified failures |
| Does an unread finish survive a bridge restart? | [CompletionFile](../apps/host/panes/completion-file.ts) | The same runtime and no evidence of a different terminal, agent or conversation |
| What can a watcher see? | `passiveSnapshot()` | A read-only roster with current questions and applicable display evidence |
| What should a client show? | `clientSnapshot()`, [paneStatus](../packages/protocol/agent-status.ts) | The pane badge, before local read markers, Copilot samples and the sidebar's brief working hold |
| What should trigger a notification? | [alertStatus](../packages/protocol/notify-policy.ts) | Background waits keep the turn running. A question takes precedence. |
| May the queue check for delivery? | `deliverySnapshot()`, [PendingInputs](../apps/host/panes/pending-input.ts), the agent's live input checks | A ready observation is one prerequisite. The turn gate, current target, prompt and write lease must all permit the send. |

The [status hub](../apps/host/core/status.ts) connects the
[three views](../apps/host/core/status-views.ts) to one
[SessionManager](../apps/host/core/session-manager.ts). A passive read never advances a turn,
mutates the queue or launches an agent. A status event updates the queue before the hub
publishes the result.

[StatusFailures](../apps/host/core/status-failures.ts) can read a completion and send an alert.
It has no queue. A display-only failure reuses the current finish counter.
If a question or background work holds a failure alert, the hub checks the turn again
when the wait ends. A replacement question keeps priority. A new turn cancels the old alert.
On a remote PC the initial roster establishes the [failure alert baseline](../apps/host/services/machines/remote-failures.ts).
Only a live event advances that baseline for the same conversation. A refresh can show
a new failure before the event arrives without consuming its alert. A repeated frame
carrying only a plan or context update cannot repeat the alert.

## Status vocabulary

| Observation | Pane badge | Queue interpretation |
| --- | --- | --- |
| `working` | Working | A turn is running. Agent-specific native queue and steering checks still apply. |
| `blocked` | Needs you | A question or permission request needs a response. |
| `idle` | Ready | Eligible for a fresh delivery check. |
| `done` | Done | At rest with an unread finish. Reading it changes the local badge. |
| `unknown`, missing or unrecognized report | Unknown | No evidence of readiness. |
| Rest with `background_wait` | Background | The turn can resume on its own. A user can still interact with the prompt. Reusing it for another task waits. |
| `idle` with `turn_failed` | Failed | A failure notice alone cannot release input. A passive observer leaves worker reuse on hold until the failure clears. |

The browser can still be showing work when the host has already seen a rest.
In that interval a follow-up can reach the host as a queue request. If OpenCode's
editor holds a draft, the queued text stays available in the held row. Clearing
the terminal later does not resend it. A refused immediate send leaves the text
in the composer. Check the [queue receipt](../apps/host/core/pending-agent-only.test.ts)
to distinguish the two outcomes.

Use the [shared predicates](../packages/protocol/agent-status.ts) for busy and resting states.
A negative answer to one leaves the other undecided. The badge gives precedence to active
work and questions, then a background wait, then an idle failure. Across panes the attention
order is blocked, failed, done, working, waiting, idle, unknown. Group summaries on the wire
use the pane words. The UI applies each viewer's badge rules before aggregating.

Legacy herdr can report the literal `unknown` at the end of work by the same agent. The
completion tracker recognizes this transition and can follow a provider handoff through
`unknown`. Herdr-core uses the program's OSC 7501 report, the terminal's turn count and
`herdr.seen`. Removing a report there cannot establish a finish. Future words in the open
wire vocabulary never count as the legacy transition.

At launch there may be no preceding work. In the isolated Codex 0.177.3 launch check,
herdr 0.9.3 still reported `unknown` after the first prompt appeared. With the same
configuration herdr 0.9.5 reported `idle`. When a fresh launch lacks a status report,
inspect the terminal. The presence of an empty editor alone cannot release the queue.

The bridge saves unread finishes in `completions.json`. An older file may know only the
pane ID and the runtime, or also the agent. New entries can include the terminal ID and
a digest of the reported agent, conversation kind and value. Selection tokens can change
when the bridge starts again. They apply within one run. A missing session preserves the
last proof until a later report can confirm or reject it. The file contains no transcript
or raw conversation path. It cannot establish that a message was sent.

The `finished` array holds entries for which the bridge has no terminal identity.
Entries tied to a particular terminal live only in `finishedOwners`. An older bridge
can read the array. If it rewrites the file after a downgrade, it discards the
terminal-specific finishes along with their ownership evidence. A later upgrade
cannot assign those finishes to another conversation.

## Which observation wins

1. [HerdrLifetime](../apps/host/herdr-host/herdr-lifetime.ts) scopes the trackers and timers.
   A replacement clears them. A failed read alone provides no evidence of replacement.
2. [CompletionTracker.readRoster](../apps/host/panes/completion.ts) orders collector and client
   reads together. A newer complete answer replaces the older roster, including absences,
   and the list of events that may override it. [StatusRoster](../apps/host/core/status-roster.ts)
   checks the occupant again when an answer is delivered. A later event supersedes just its
   pane. A question's text and clock expire when that report ends, including when another
   question appears during the same read. A close retires the old subscription's reports
   even if the ID is reused.
3. An explicit terminal, agent or conversation change invalidates evidence for that occupant.
   A missing session report preserves the last observation. A first foreground confirmation
   of the same conversation can enrich the report. A second distinct selection of that ID
   starts another visit. This distinction is for [status continuity](../packages/protocol/agent-status.ts)
   only. Recheck the full session binding for actions.
   A status names no conversation, and a new one is learned only from a later read. Once it is,
   what the former conversation asked is no longer notified. If the pane asks now, its question is
   read again before its notification goes out. A question found on the screen and already notified
   may be the new one's own: it is hidden until a read finds it there again, and not notified twice.
   A finish is still notified, named by its place (the pane's own label or its folder, and the
   tab) because it may be either conversation's.
4. [PaneTurn](../apps/host/core/status-turns.ts) keeps hook prompts, late stops and failures
   together. A move transfers the turn. Pending messages and approvals still follow their
   separate target and permission checks. Unfinished screen reads stay at the old address.
   Work queued on that address before a move can date the next finish until the destination
   reports. It cannot reopen the old agent or release a message there.
5. The collector compares observations across a short subscription gap and replays a missed
   transition once, also when a person came to the pane meanwhile: nothing says which was first,
   and a spare alert costs less than a missed one. After an outage of unknown length it
   takes a finish silently: by then it says little, and the sidebar shows it. A question is
   told, because its agent waits until somebody answers. Legacy herdr supplies no shared
   sequence between an event and a snapshot on another connection.
   [QuestionBook](../apps/host/services/notify/question-book.ts) keeps each question that waits
   and the devices that have not heard of it in the state folder. So a question found after
   an outage, a restart of Ovis or a lost link to a remote PC is told once to each device.
   Whether the pane still waits on the same one is read from the runtime's own count, or
   time, of its last change.
6. The browser checks the occupant again before replaying frames held during a
   [roster read](../apps/web/src/lib/rosterLedger.ts) or a
   [paint](../apps/web/src/lib/snapshot.ts). The sidebar keeps working rows in place
   through a short pause. A confirmed handoff ends that hold and retires the old
   duration. The selection used to compare live rows stays out of saved timestamps.

### Limits of a status report

A previous turn's work and rest can both arrive after a new submission. Without an ordering
token the two events look like the new turn. A slow Enter or an agent holding its own queue
can also separate a report from the message it concerns. The
[turn-gate model](../.claude/skills/verify-turn-gate/README.md#open-finding) keeps examples
of each case. When an agent explicitly identifies the submitted turn, follow that turn to
its end. Never infer a message receipt, a selection or an answer to a permission request
from a badge.

## Agent-specific evidence

Start with the runtime report for every agent. The [agent driver registry](../apps/host/agents/agent-driver.ts)
lists which programs support native prompts, hooks and session controls. Recognizing the
program in front of a terminal says nothing by itself about the current turn. An agent
without a more specific rule keeps the runtime's status, including `unknown`.

| Source | Scope |
| --- | --- |
| [Launch](../apps/host/panes/launched-agents.ts) | Startup paint can look like work followed by a finish. A confirmed prompt ends startup even before the first idle report. |
| [Claude Code](../apps/host/agents/claude/claude-subagent-status.ts) and [Copilot](../apps/host/panes/copilot-activity.ts) | A hook can see a rest before the runtime. A continued transcript cancels that rest. Repeated starts with the same prompt ID count once. Anonymous starts can be distinct. Copilot activity samples affect the badge only. |
| [Codex](../apps/host/agents/codex/codex-turn-ends.ts) | An app server reporting a running turn or its verdict takes precedence over a pending rollout read. Checks are scoped to the turn and known selection. |
| [Command Code](../apps/host/approvals/cmd.ts) | Its extension can announce the beginning and end of a run. The queue still waits for terminal readiness. |
| [OmO, GJC and Letta](../apps/host/agents/common/line-status.ts) | Each supplies its own reducer and discovery rules. A changed roster invalidates unfinished discovery. The hub tracks provider aliases and background work separately. Letta can also signal a pending approval in its title. |
| [Antigravity](../apps/host/agents/agy/agy-status.ts) | While the runtime reports work, the live footer can prove that the prompt has returned. A submission invalidates earlier samples. Failed or ambiguous samples fall back to the runtime. |
| [Prompt cards](../apps/host/panes/card-waits.ts) | A verified on-screen question can show as blocked during work or an unknown status. On herdr, the extra check covers Codex and Claude only. An answer belongs to one asking and one occupant. |
| [OpenCode input](../packages/protocol/opencode-input.ts) | A resting agent can have a draft in its terminal. The live frame identifies a draft even when the viewport is scrolled or a different part of the screen is repainting. |
| [Background tasks](../apps/host/panes/background-wait.ts) | A running count and a wait on the current turn are separate facts. In the [task registry](../packages/protocol/task-agents.ts), Antigravity, Grok and Pi can hold a finish. Kimi and Muse supply a count only. |
| [Plans and context](../apps/host/panes/session-plan.ts) | Both the terminal and selection must match. A lookup that returns after a switch or close cannot replace a newer plan. |

## Updating the contract

[Pane status messages](../packages/protocol/pane-status.ts) replace the wait and failure flags
on every frame. An omitted task count, plan or context keeps its previous value. Zero clears
a count and null clears a plan or context. A core timestamp describes one reported state.
The hub dates changes across PCs using [its own clock](../apps/host/panes/agent-changes.ts).
A failed rest or a background wait can change that time even if herdr still says idle.
Compare finish IDs only for the same pane and finish epoch. A lower counter is stale.
An equal counter can still carry new work.

Add a transition to the [shared tests](../packages/protocol/agent-status.test.ts) and exercise
both full reads and [status deltas](../packages/protocol/pane-status.test.ts). Include an
out-of-order read, a changed selection, a move, a close and a runtime replacement. For a
new agent, test startup, resume and a real prompt without changing its native backend.

| If a status is wrong | First regression test to extend |
| --- | --- |
| Only during a refresh, handoff or move | [Overlapping reads and occupant changes](../apps/host/core/status-consistency.test.ts) |
| In the alert of a pane that changed its conversation | [First alert of a new conversation](../apps/host/core/status-new-conversation.test.ts) |
| When a question is told after an outage, a restart or a lost link | [Questions nobody heard](../apps/host/services/notify/push-questions.test.ts) and the [question-book model](../formal/question-book.tla.ts) |
| In a question or an error alert | [Prompt cards and held failures](../apps/host/core/card-waiting-hub.test.ts) |
| Only on a remote PC | [Machine messages and roster refreshes](../apps/host/services/machines/machines-refresh.test.ts) |
| Only after a browser refresh or a pause | [Roster replay](../apps/web/src/lib/rosterLedger.test.ts) and [sidebar holds](../apps/web/src/lib/sidebarActivity.hook.test.ts) |
| In an SDK event stream | [Replay and resynchronization](../packages/sdk/machine-events.test.ts) |

The [send conformance check](../scripts/send-conformance.ts) measures a terminal paste with
the page attached. It waits for the agent's own record and the prompt to return. Before
clicking Send it checks that the terminal and composer agree on the required state.
Its narrow cases use the width of the actual split.
In Claude Code a space can occupy a column while hidden at a soft wrap. Only the initial
Enter can use an [exact match of the wrapped rows](../apps/host/agents/claude/claude-input.ts).
Clearing a draft or releasing a withheld Enter still requires the stricter check.

Run the relevant host, SDK and UI tests and the repository checks in [CONTRIBUTING](../CONTRIBUTING.md).
Changes to pinned code also have focused procedures for the
[collector](../.claude/skills/verify-status-collector/README.md),
[turn gate](../.claude/skills/verify-turn-gate/README.md) and
[pending lease](../.claude/skills/verify-pending-lease/README.md).
