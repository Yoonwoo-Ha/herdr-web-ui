# Control an agent in an Ovis pane

Use `sessions` for an agent already running in a terminal. Chat and Terminal address the same
pane. Reading the conversation or opening its terminal does not restart the agent. The SDK needs
an Ovis host and no separate agent service.

## Find a live agent

`ovis sdk` asks the address `ovis status` reports, and sends the environment's `OVIS_TOKEN` or
`OVIS_DEVICE_TOKEN` there only after that address answers as an Ovis (`host_unverified` otherwise).
With neither set, as in the terminals Ovis starts, it sends the `OVIS_TOKEN` of that Ovis's own settings file, and
only to the server this account started, on this computer's loopback. A host named by `OVIS_URL` or `--url` is never sent
the settings' token.
For any other host (for example an Ovis whose port is set only in its own service environment), set
`OVIS_URL`, with the usual `OVIS_TOKEN` or `OVIS_DEVICE_TOKEN`, or pass `--url`. `OVIS_URL` and
`--url` always win. A `--url` on another origin than `OVIS_URL` takes no token from the environment:
name it with `--token-env OVIS_TOKEN` or `--device-token-env OVIS_DEVICE_TOKEN`.
Use the pane ID from the list in subsequent commands. Add `--machine-id` to target a connected PC.

```sh
ovis sdk call sessions.list
ovis sdk call sessions.read --pane-id w1:p1 --prompts 3
ovis sdk call sessions.commands --pane-id w1:p1
ovis sdk call sessions.model --pane-id w1:p1
```

The list uses the sidebar's agent selection rules and a passive roster read. An ordinary shell
stays in `terminals.list`. A pane ID always addresses its current occupant, even after a session
switch. A saved conversation has its own ID.

Each row keeps the host's original `status` and provides `displayStatus` for the
pane badge. A failed turn can report `idle`, and a turn with background
work left can report `done`. Their badges are `failed` and `waiting`. A status alone cannot
identify the conversation or authorize a send.

Use the SDK in a Bun script in this workspace to read both views of one pane.

```ts
import { createNativeClient } from "@ovis/sdk/core"

const pc = createNativeClient({ url: process.env.OVIS_URL!, token: process.env.OVIS_TOKEN })
const live = pc.sessions.get("w1:p1")
console.log(await live.read({ prompts: 3 }))
console.log((await live.terminal.read()).text)
```

Pass a machine ID as the second argument to `createNativeClient` for another PC. The full
`createOvisClient` also exposes `client.sessions` and `client.machine(id).sessions`.
Close each stream you open with `pc.events()` when you finish reading.

## Send a message or change a setting

Use `live.commands()` to find the commands and skills the agent offers.
Send the agent's own syntax with `live.send(message)`. Some commands need interaction in
Terminal. Model and effort changes use the pane's existing Chat controls.

```sh
ovis sdk call sessions.send --pane-id w1:p1 --message 'Review the last commit'
ovis sdk call sessions.set_model --pane-id w1:p1 --model MODEL_ID
ovis sdk call sessions.set_reasoning --pane-id w1:p1 --effort EFFORT_ID
```

Choose IDs from `sessions.model`. Check `applied` on the reply. A host without model control
for that pane asks you to use Terminal. A send requires the host's agent-only submit feature.
The host refuses the message if the agent has left the pane for a shell. The receipt confirms
submission. Read the conversation for the answer. If you get `outcome_unknown`, inspect the
pane before trying again.

## Keep a selection across a delay

If a person chooses a pane before a send, pass the selected row's `target`. The SDK checks
the machine and pane. The host checks the runtime, terminal and verified conversation again
after waiting for input. For an agent it cannot verify itself, that is the conversation the
runtime reported. A target is a check against a stale selection. It grants no access.

```ts
const row = (await pc.sessions.list()).find(item => item.paneId === "w1:p1")
if (!row?.target) throw new Error("No confirmed conversation for this pane")
const selected = pc.sessions.get(row.paneId)
await selected.send("Review the last commit", { target: row.target })
```

A missing runtime identity or an unconfirmed session gives `target: null`. This includes
terminals where the runtime only knows the last conversation it saw. When the host knows why
it can offer no target, the row's `targetRefusal` gives a `code` and a `message`; otherwise
it is `null`. Show the message to the person choosing, and use Terminal for that pane. A targeted send requires
the `session-target` feature and a driver that can address the selected conversation directly.
Examples include a Codex turn on a verified thread and commands bound to a specific session.

For Claude Code, Pi and Antigravity, the host decides the target itself. For Claude Code, it checks the
foreground process against its current session record. For Pi, the running extension must
confirm the selected branch of a saved session file, or, before the first message, the file it is about to
save its new session in. A target read before that first message stays good after it. For Antigravity the host checks the
foreground owner and the current conversation visit before the paste and Enter. A hook report or a file path alone is
not enough, so an older host gives these agents no target. Neither does a pane on a
herdr-core machine bridge, a machine this PC's core reaches (`hc machine add`): its
processes run there, where this host cannot look. The row's `session` still
shows only what the runtime reported, and it can be empty beside a target. Treat the binding
as opaque. The host checks the selection again before the paste and before Enter. A switch
the host sees invalidates the old target, even after a return to the same conversation in
the same terminal and process. The terminal applies the bytes to the pane, so a switch in
the moment between that last check and the write is not seen. Read the conversation to
confirm where a message landed. If Enter was withheld, inspect Terminal for an unsent draft
before doing anything else.

If the host or driver cannot enforce the target, the SDK returns `session_target_unsupported`
without typing into the pane. Do not automatically retry without the target. If the target
has changed, list sessions again and ask the user to pick. A send without a target addresses
the current agent.

For a model picker, pass the `binding` returned by `model()` with the chosen model or effort.
The CLI and MCP tools take the same optional `target` and `binding` fields. In the CLI,
`--target` takes the complete JSON target from `sessions.list` and `--binding` takes the string
from `sessions.model`. Keep each with the selection that produced it.

```ts
const choices = await selected.model()
const next = choices.models.find(choice => choice.id !== choices.current.model)
if (next && choices.binding) {
	const result = await selected.setModel(next.id, { binding: choices.binding })
	console.log(result.applied)
}
```

A stale pick fails with HTTP 409. Refresh the choices before trying again. Older clients
can still submit a model or effort without a binding.

## Identify a local Codex conversation

On Linux and macOS, the first local Codex launch or resume through Ovis adds
`thread-id` to the built-in status line in `$CODEX_HOME/config.toml`. The default
folder is `~/.codex`. Ovis keeps your other items and skips an empty list or a
custom provider. Anyone who sees that terminal can see the ID, including outside Ovis.

To skip automatic setup, start the Ovis host with `OVIS_CODEX_THREAD_ID=0`.
To change the footer yourself, run `/statusline` in Codex. Ovis records the first
setup in `$CODEX_HOME/.ovis-thread-id-v1` so it won't undo your choice.
If you save `config.toml` at the instant Ovis replaces it, Ovis keeps the displaced
file as `$CODEX_HOME/.ovis-config-<uuid>.bak`. Compare it with `config.toml` to
recover any settings you changed.

On Windows, Ovis cannot confirm which conversation a local Codex terminal shows, so
`sessions.list()` gives it no target. Its row has `targetRefusal.code` `platform_unsupported`.
An Antigravity terminal on Windows has the same code: Chat can read its conversation there, but
Ovis cannot confirm where a message would go.
On Linux and macOS the code is `codex_target_off` on herdr-core without
[`OVIS_CODEX_SHELL=1`](#follow-codex-in-an-interactive-shell), and `codex_herdr_unsupported` on Herdr. There a Codex gets
a target from its first prompt on when Herdr's Codex integration is installed, but a message bound to it is
refused with `session_target_unsupported`: use Terminal.
Run `/statusline` in local Codex and enable `thread-id` to show the ID.
For a shared local Codex server, Chat resolves the configured ID against the loaded
thread before looking at message text. It checks the terminal, process and thread
again after reading a page. If the identity changes, Chat discards the page.
With `/side` open, Chat checks which editor has focus. A new thread
may have no saved history until the first message.

If the full ID takes up too much space, Codex 0.178.0 supports a custom MCP status line.
On the machine running Codex, register the optional provider once with

```sh
codex mcp add ovis_footer -- ovis mcp --codex-statusline
```

Start a new local Codex session. Run `/statusline`, open **Choose a status line
provider**, select **Ovis Chat** and press Esc to leave the menu. This replaces the built-in footer with a short
`ov#` marker that changes every few seconds. To switch back, select **Default status
line** in the same menu. To remove the registration, run `codex mcp remove ovis_footer`.

Codex sends its status snapshot to the local provider over standard input. The provider
uses only the thread ID and time to generate the marker. It stores no snapshots, opens
no Ovis connection and exposes no SDK actions. The marker expires within six seconds
of generation if updates stop.

Both options help Chat read the conversation. They provide no target for sending
messages or answering approvals. If the footer disappears or a switch is in progress,
check Terminal. You can also [read a loaded conversation by ID](guide.md#faq).

## Follow Codex in an interactive shell

Set `OVIS_CODEX_SHELL=1` in the environment of the Ovis host to try direct Codex launches.
Open a new local Bash or zsh terminal on herdr-core and run `codex`. Existing shells keep their
original setup. Ovis leaves the user's startup files, aliases, and shell functions alone.
An unsupported Codex version, an unrecognized argument, a redirected command, or a shell
that replaces the startup hook can still run Codex without this integration.

For a supported launch, the terminal runs a private Codex app server and a local helper.
The helper observes which conversation the terminal actually selects, including after
`/new` and `/resume`. It keeps the current thread ID and a selection token in the launch's
private temporary directory. It stores no prompts or replies there. The launcher removes
that directory when the terminal program exits.

To reconnect after a restart, keep the same Ovis state directory and leave
`OVIS_CODEX_SHELL=1` enabled. Ovis keeps its shell identity in `shell/codex-host` so that
an older release can rewrite the shell hook without changing that identity. Ovis checks
the running terminal and the helper's selection again before it reconnects.

Fetch a new `target` from `sessions.list()` after each reconnect or conversation switch,
even when the thread ID stays the same. Discard old choices, fetch the current prompt, and
confirm the intended recipient before sending again. If the host cannot confirm the
selection, use Terminal. A visible transcript alone cannot authorize a targeted send.

## Answer a question in Chat

Run `ovis sdk call sessions.prompt --pane-id w1:p1` to read the current card.
Show the question and its options to the person making the choice. When they choose
an option, pass its zero-based index and the ID of the card they saw.

```ts
async function choose(promptId: string, optionIndex: number) {
    await live.answer({ prompt_id: promptId, option_index: optionIndex })
}
```

The CLI and MCP take the same fields inside `answer`. For example, this call sends
the second option. Replace `CARD_ID` with the ID from `prompt.id`.

```sh
ovis sdk call sessions.answer --pane-id w1:p1 --answer '{"prompt_id":"CARD_ID","option_index":1}'
```

On `prompt_changed`, fetch the new card and ask for a fresh choice. On
`outcome_unknown`, inspect the pane before taking any further action. Both prompt tools
require a driving client. Use Terminal when the agent displays an unsupported menu.

## Watch one pane

`live.events()` observes the selected PC and pane. It starts with a snapshot. A missing
pane appears as `null`. When the host supports detached watches, the stream also receives
conversation and prompt changes without attaching a terminal. After a `missed` event,
use the next snapshot and read the conversation again. A move refreshes the original
address. Select the new pane ID to follow the move. If the socket closes during recovery,
the stream raises `resync_failed`. A close before the first snapshot raises
`snapshot_failed`. A buffered status with no reliable order relative to a snapshot
counts as missed. The stream also reports a gap when a known terminal, runtime or
conversation changes while frames are buffered. It ignores malformed status frames
and lower finish counters within the same finish epoch. If the host ends the prompt watch, the stream raises
`prompt_watch_ended`. Reselect the session, reopen its stream and read the current prompt.

```ts
await using events = live.events({ signal: AbortSignal.timeout(30_000) })
for await (const event of events) {
	if (event.kind === "snapshot" && !event.pane) break
	if (event.kind === "frame" && event.frame.type === "conversation-changed") {
		console.log(await live.read({ prompts: 1 }))
	}
}
```

Closing a machine handle stops its own event streams. Closing the full client also stops
the streams on child handles.

## Resume a saved session

```sh
ovis sdk call sessions.history --workspace-id w1 --agent codex
ovis sdk call sessions.resume --workspace-id w1 --agent codex --session-id SESSION_ID
```

Pick a row with resume data. For Claude Code, pass the source pane to history and use
`--pane-id` and `--store-key` from that row's `resume.source` for resume. The SDK checks the
listing again. It returns a matching open pane or requests a new tab using the listed launch
arguments. On a new tab, check `agent_started` and `error`. Resume leaves the original pane open.

## Open and drive a web page

`browser.open` shows any http(s) address as a browser panel, beside the agent's pane by default. `place` puts it
beside a new pane split off that pane (`"split"`), in a new tab of its workspace (`"tab"`), or beside a pane or the
focused pane of a tab it names (`{ "paneId" }`, `{ "tabId" }`). The answer names the panel and the tab and pane it
stands beside, in that pane's own panel. A page on a PC's `localhost` is framed by each window that shows it; any
other site opens on this PC and is drawn by the agent browser while an agent drives it. Where another agent drives the page at
that address, whoever asks gets a page of its own.

`browser.control` starts driving the page for an agent in a pane of this PC, from this PC itself; the panel shows what the
agent does. Nobody asks for a turn there. The person has the page as soon as they press, type or scroll in it. The agent has
it again once they leave it alone, 10 seconds after a press, 20 after a letter and 3 after a scroll, or as soon as they say
something to it in its pane: a message, an answer to what it asks in its own words, or Enter in its terminal. To allow it
something says nothing. A question that the page asks them, as a dialog, is theirs to answer before that.

While the person has the page the agent can neither act on it nor learn what is on it, and `browser.state` says who holds it
and nothing else. `browser.read`, `browser.screenshot`, `browser.wait` and `browser.collect` wait until they have left it
alone, for up to 25 seconds; the same call waits on. Every other call fails with `browser_control_paused`, one that was
under way too. Once they have done something there, such a call fails with `browser_page_used`, one time, unless the agent
has looked at the page since: it is to read what they have done before it goes on. A call that was done just before they
began answers `done`, with `url` and `title` empty. After a scroll alone, only a press by the coordinates of an earlier
screenshot fails. That keeps out whoever asks as an agent does: a program on this PC that forges a window's request, on the
new screens' connection to the page too, is not told apart from a window.

The agent browser keeps one profile in Ovis's state folder, so sign-ins last from one control to the next; `fresh` gives a
control an empty profile of its own. It does not take over the account of the computer either, as Edge would by itself in a new
profile. A sign-in that its site keeps only until the browser closes lasts until Ovis is started again.

With `own` (`true`, or the one they named: `"chrome"`, `"aside"`), `browser.control` drives the page in the person's own
Chrome or Aside instead, where they are signed in: on this PC, or on another one that it reaches over SSH. Chrome may be
there on macOS or Linux, Aside on macOS alone. They connect it once in the Browser settings of the new Ovis, with Microsoft's
Playwright Extension from Chrome's store. Ovis then asks them whether that agent may work there, once for each conversation
and once more after Ovis was started again. After their **Yes, always** no agent asks for that browser any more. No agent can
connect a Chrome. The call waits for their answer for about 25 seconds and then fails with `browser_own_asked`: the same call
waits on. Their no is `browser_own_refused`, no Chrome connected `browser_own_none`, one that does not answer, as its
computer sleeps, `browser_own_away`, one that they have paused for agents `browser_own_paused`, and an Ovis on Windows, which
cannot do this, `browser_own_unsupported`. The agent gets the tabs that Ovis opened for it in a window of its own, no
cookies, no files of that computer and no `cdp`. Every site opens there that this Chrome gets to, also one of a private
network, but not Ovis itself, on any PC of theirs (`browser_own_address`): an agent could say its own "yes" there. One of
which that is seen only once it is there closes, and `browser_control_ended` says so. So does a page that Chrome warns of, as
one whose certificate is wrong: only the person gets past that.

`browser.tabs` tells which tabs the person has open there themselves, each with its `id`, `title` and `url`, those first that
they looked at last. `browser.control` with that `id` as `tab` has the agent work in a copy of one: with what was typed
there, its scroll, its history and the sign-in that a site keeps for one tab. Their own tab stays as it is. Only Ovis's own
extension does this; without it both fail with `browser_own_tabs`, and with `browser_own_tab_gone` once that tab is closed.
Who has not let the agent in yet is asked first, as for a page.

Before each call for such a page, and once more before its answer goes out, Ovis looks which conversation is in the agent's pane.
After a `/clear` or a `/new` it is another one: the page closes, the call fails with `browser_control_ended`, and that conversation
has to ask for itself. Where Ovis cannot tell an agent's conversations apart, as with OpenCode, and with Codex unless Herdr's hook
for it is installed, their yes holds for one turn of that agent. In a later turn the first call that does something on the page, reads
it or hands it over asks them again: it waits as `browser.control` does, with the page as it was, and may fail with
`browser_own_asked`. `browser.state` says of such a page who holds it, and the rest only with the `controlKey` while their yes holds.
Neither that nor `browser.end` asks anybody: `url` and `title` are empty then, as they are in the answer of a call that was done just
as that yes ended.

A `/clear` or a `/new` counts from when Ovis sees it, which is not always as it is sent: with Claude Code and Pi as the new
conversation begins, and with Codex and that hook as its first words are sent. Where conversations cannot be told apart it counts as
it is typed in Ovis, and as the next turn begins where it came another way, as from this SDK or from Herdr's own window. A program
that the conversation before has left running can call until then.

**Take back** beside the conversation in those settings ends it at once and closes its tab, unless the person has that page: then
it stays theirs. **Disconnect** ends it for every conversation and closes all that Ovis has open there. Tabs that are left, as that
computer did not answer, are the person's to close. What the agent does there is done as the person: whatever a site lets them do
without asking again, it lets the agent do.

`browser.end` gives up the control and closes nothing: the page stays open in its panel for the person. The agent that had
it goes on there as it left it, with a `browser.control` in the same conversation. Where Ovis cannot tell that it is the
same one, for any other agent, and with `fresh` then or now, that opens a new page at the panel's address, with nothing of
what was written in the one before. A page that a person opened, or used while no agent had it, is theirs to leave to the
agents: whichever starts a control of it goes on there. `browser.list` names one that they opened beside an agent's pane as
soon as they say something to that agent while the page stands in front, and never before. `browser.close` closes a page and
its panel.

A page that nobody uses for three hours is closed, so that it takes no more memory and processor: its control ends, the
panel stays, and `browser.control` opens it again at the panel's address. Sign-ins stay, except with `fresh`. What stood in a
form is gone. A page stays open for as long as a person has it or is to have it, a window of Ovis shows it, its agent works,
asks something or waits for work of its own, or it saves a file, and hours in which the PC sleeps do not count. Each call
begins the three hours anew. A page that a person opened stays until they close it, unless an agent has done something there.

A PC keeps eight panels. One more takes the place of the one that nobody has used for the longest time, ten minutes at least: a
panel with no page open, or a page that its agent has given up with `browser.end`. Where there is none, `browser.open` fails with
`browser_panels_full`.

`browser.read` tells the page's text and, in `snapshot`, one line for each control with its `@eN` ref, name, value, state and
address: those of the page, of its open shadow roots and of the frames that it shows, each under its site. What stands in a field
for a password, a code or a card is never told, only that there is something (`filled`). `visible` leaves out what is not in
view, and `elements` adds each control as an object with its CSS selector. `captcha` names who asks there whether somebody is
a person, which Ovis neither answers nor avoids.

`browser.click`, `browser.type`, `browser.hover` and `browser.select` wait up to five seconds for their element to be there,
seen, free and of use, and fail with a sentence that says which it was not. What moves is pressed where it comes to rest. An
action then waits for the page that it leads to, up to 15 seconds for it to come and 5 more for what belongs to it: `loading`
says that this is not there in whole yet. `browser.wait` waits for `text`, a `selector` or a part of the `url`, or with `gone`
until that has gone, for up to 25 seconds. `browser.collect` gathers what a list repeats by the `fields` that
are named, and scrolls on for more until it has its `limit`, was scrolled as often as `scrolls` says, or gets no more (`end`). Two items whose
fields are all the same are one: name a field that tells them apart, as their link, where each of them counts.

`browser.select` chooses one option of a native `<select>`, named by `selector` or by `ref` with its `snapshotId`, and by
exactly one of the option's `value`, its whole visible `label` or its `index`. No menu opens for it, so it works alike in
the agent browser and with `own`, and the page hears `input` and `change`. `browser.read` tells the `options` of each list,
though not with `accessibility`, whose refs take no `index`: that is good only for the list as the latest such read found
it. It tells up to 50 of one and with the rest counted in `more_options`; a read with that list's `selector` tells more. In
a list that takes several (`multiple`) the option replaces those that were chosen. A list that is hidden, covered or
disabled, an option that is disabled, and a label that several options have are refused with `browser_action_failed` and a
sentence that says which it is. Pages that insist on input of the browser itself (`isTrusted`) may ignore it, and the call
fails where the page puts another option back within a moment.

A page may open windows of its own, as for a sign-in with another account. The newest stands in front of the page until it
closes: the panel shows it, every call reads and drives it, and what the calls answer says `window: true`. Whoever has the
page has its windows, up to five at a time. `browser.close_window` closes the one in front and leads back to the page, as the
person's own button does.

A page may open a dialog: an `alert`, a `confirm` or a `prompt` of a script, or the question whether it may be left though
something written there may be lost (`leave`). The page stands still until whoever has it answers, however long that takes.
The call that the dialog opened on answers with it, as `browser.state` does, and leaves undone what it had left to do, as the
rest of a long text: `dialog` has its `id`, its `kind`, the site it is `from` and what it `says`, in the page's words.
`browser.answer_dialog` answers it by that `id`, with `accept` and for a prompt `text`. Until then any other call that would
act on the page or read it fails with `browser_dialog_open`, and so does a new connection of a tool. A person who has the
page is shown the dialog and answers it themselves.

A field of the page, or of a window of it, may ask for a file, as one for a CV does. The call that it asked on answers with
`file`, as `browser.state` does: the site it is `from`, the kinds that it `takes`, and whether that may be `many` or a whole
`folder`. It asks on though a window comes in front of it or a dialog opens. `browser.give_files` gives it files of
this PC, by the `id` of that `file` and their whole `paths`, up to 20 where it takes `many`. It gives none that Ovis does not
show a person either, as keys, `.env` and its own records, and the person sees the names of those that were given. In the
person's own Chrome, which may be on another computer, what is in the files goes there: they may have 32 MB together. Many
sites upload a file as soon as they have it, so an agent gives only what its task calls for, and never one because a page asks
for it in its text. A tool gives none through `cdp`. An agent that does not have the file hands the page over, and in the new
Ovis screens the person picks one on their own device or on this PC.
The page does not stand still meanwhile, and whoever goes on with something else there leaves the field without one. Once the
agent has the page again it can read what the person put into it, a file too.

A file that a page saves goes into this PC's folder for downloads: `~/Downloads`, or on Linux the one that its desktop has
for them. It has its own name there, or one beside it where that is taken, whoever has the page and also with `fresh`. The new
Ovis screens say so to the person in one line, and nothing opens or runs it. A file may have 2 GB, and ten may come between
two things that somebody does in the page. What a page saves in the person's own Chrome goes where that puts its files, on its
computer. An address that leads to a file fails with `browser_leads_to_file` in `browser.navigate`: the file is saved, and the
page stays where it was.

`browser.hand_over` gives the page to the person for what is theirs to do there, with a `reason`: one line of plain text of
up to 160 characters, without an address. The page waits for the person then, however long they leave it alone. The agent has it
again when one of these happens:

- They give it back with the button in the panel. Closing the page ends the control.
- They say something to the agent in its pane. The page is the agent's with its next call there, as `browser.read`, and not
  before: only the agent can tell whether they said that they are done, or asked something. `browser.state` only tells who
  has the page, and does not count as such a call.
- They sign in. Where the page asked for a password or a code and does so no more, it goes back by itself once they leave it
  alone. No page shows whether somebody has looked at an order or approves of it, so nothing else goes back by itself.

Meanwhile the agent's pane waits for them as with a question: in the list, in its count and in their devices' alerts, which
show the reason and never the page's address or title. While it works on what they said to it since, it shows as working,
and it waits for them again once that turn is over. Where Ovis knows no agent in that pane, as beside a script, only the
pane itself shows it. `ovis sdk follow PANEL_ID` waits for the page without a limit, and in a program `browser.state` with
`after`, the `seq` of the last answer, for up to 25 seconds: while the person has the page nothing is told of what they do
there, not even that something changed.

An agent is told to hand over each sign-in, code and password. The last press that pays, sends an application, posts or
deletes is its own where the task asks for just that, and where the task leaves that open it asks first. Whoever would rather
do that press turns on **I press the last button myself** in the Browser settings of the new Ovis, for this PC:
`browser.control` then answers in its `handOver` that it is the person's. That is a rule the agents are told, not a lock: Ovis
does not know which press pays, and stops none.

```sh
ovis sdk call browser.open --input '{"paneId":"w1:p1","url":"https://example.com/","place":"split"}'
ovis sdk call browser.control --input '{"panelId":"bp_...","paneId":"w1:p1"}'
ovis sdk call browser.read --input '{"panelId":"bp_...","controlKey":"..."}'
ovis sdk call browser.hand_over --input '{"panelId":"bp_...","controlKey":"...","reason":"Sign in, please"}'
ovis sdk follow bp_...
```

The `browser.control` answer's `cdp` is the same page's Chrome DevTools Protocol, a WebSocket on this PC's loopback
that takes the control's key in the `x-ovis-browser-key` header, for Playwright's
`chromium.connectOverCDP(url, { headers })` and other tools that speak it (`driver.cdp` in the SDK, with the header
filled in). The tool sees one browser that holds that one page and the windows that it opens: its cookie reads are refused
and the cookies requests carry are left out of the network events it hears (a script it runs in the page still sees what
`document.cookie` shows), it sends no file, opens no page of its own and does not size this one: it is 1280x800, or as large
as the window that shows it to the person. A page that a window stands in front of gets no input: the tool drives the window,
or closes it first. It answers a dialog as in any Chrome, unless somebody has done so already. A window that the page opens
waits for the tool as it does there, and for each of several, so that they hear also what the window asks at once, but for
five seconds at most. Chrome does not hold a window that a press with Ctrl or the middle button opens: what the first script
of its page asks may come before the tool is ready there, which then waits for good. `browser.state` says what is asked.
While the person has the page, as they press or type there, every command fails with `browser_control_paused`, reads too, and no
event comes. The connection closes once the page is the agent's again, and the tool connects anew; it also closes when the control
ends. A scroll of theirs does nothing in a page that a tool is connected to while its agent is at work.

The ovis-workspace skill's [browser guide](../skills/ovis-workspace/references/browser.md) walks an agent through it, refusals included.
Ovis installs that skill for the agents on its PC and keeps it current with the running version
([Keeping the skill at hand](agent-setup.md#keeping-the-skill-at-hand), `ovis skill status`).

## Start a worker in a visible tab

For an agent that runs inside Ovis, `sessions.self` matches its terminal or pane ID and
the current folder on the local PC. It refuses an ambiguous match or a different folder.
Run this from the original folder on the same host as the calling agent.

```ts
const own = await pc.sessions.self({
    terminalId: process.env.HC_TERMINAL_ID,
    paneId: process.env.HERDR_PANE_ID,
    cwd: process.cwd(),
})
const key = crypto.randomUUID()
const task = await pc.tasks.start({
    from: own.paneId, agent: "claude", label: "Review", key,
    prompt: "Review the current diff. Do not edit. Report the checks you ran.",
})
const latest = await pc.tasks.wait(task.id, { waitMs: 60000 })
console.log(latest.state, latest.report)
```

In a shell, one command waits for any number of tasks:

```sh
ovis sdk follow TASK_ID ANOTHER_TASK_ID
```

It returns when one of them reports, ends, or shows a prompt it has not named yet, with one short text per task and the
next step. The ID of a [web page's panel](#open-and-drive-a-web-page) among them waits until the person gives that page back
or closes it. It has no time limit unless you pass `--timeout <seconds>`. It keeps nothing, so a run that was cut off is only run
again. The command it prints for the next wait has a mark on each ID that was told (`ID:mark`), so a prompt that is still
open does not end the next wait at once. A plain ID is always told again, never missed.

While Ovis restarts the command goes on trying for two minutes, or for its `--timeout`. Then it says that Ovis restarted, and the next run follows
those workers by their panes: until a report, a prompt, a rest without a report, or an agent that is gone.

Keep the key before starting. A reply lost to a restart of Ovis is [asked for again](#when-ovis-restarts-under-a-call)
by itself. If the call still fails, submit the identical request with the same
key to the same host using the same identity. A different request with that key is refused.
`tasks.list()` and `tasks.read(id)` recover past tasks. Both the source pane and the new tab run on
the directly connected PC. For a worker already open, use [tasks.assign](#reuse-a-worker-with-its-current-permissions).

By default, `tasks.start` accepts `codex`, `claude`, `agy` and `pi`. It opens one ordinary tab in the source
workspace. It does not copy another tab's launch choices. The agent starts in the mode saved for it in this PC's
**Settings → Agents**. The same holds for `sessions.spawn` and for an `agent` in `workspaces.create`,
`workspaces.create_tab` and `workspaces.worktrees_create`, with or without `args` for the model, effort, folders,
conversation or prompt. Any other option in `args`, such as a permission mode or a list of allowed tools, is the
call's own choice: the agent then starts exactly as `args` say, without the saved mode. The saved mode is the one
shared between this PC's browsers: with none saved, the agent starts at its own default.

Once the host can confirm the target conversation and the runtime shows the agent ready for a message, it sends the
prompt through the normal delegation path. Herdr can show a new agent as `unknown` for seconds
after its prompt is drawn. The task stays `opening` meanwhile.
A short instruction appended to the prompt tells the worker to report the result.
If the tab, agent or runtime changes before that, or the tab shows another conversation than the one
first confirmed, the task ends in `needs_terminal`. Inspect the tab in Terminal. The host never
retries by sending to an unbound occupant.

A new agent can stop first at a question only a person may answer, such as folder trust or a
sign-in. The task then stays `opening` with `waiting: true`, and its `reason` is `task_folder_trust`
for Antigravity's trust prompt or `task_target_unconfirmed` for anything else that keeps the
conversation unconfirmed, for a question a new Claude Code opens with, or for a confirmed agent that is not shown
ready after 10 seconds.
A wait already open returns at once. Ask the person to answer in that tab. The host answers nothing.
Once the same process in the same tab shows a verified conversation at rest, the host sends the
prompt, once, under the same task ID. While that agent works on what the person asked it there,
`waiting` is `false` and the task has no `reason`: nobody is needed, and the prompt follows when it rests.
While the host cannot tell which process runs there, it sends nothing, and after 10 seconds it asks
for the person again with `task_target_unconfirmed`. Do not start
or assign the task again during the wait: `tasks.assign` to that tab is refused as `task_worker_busy`
until the prompt is sent. The host follows the tab for 30 minutes, then ends the task in `needs_terminal`.
`tasks.cancel` ends it sooner. Neither sends anything, so you can then select that tab again and give
its verified target a new `tasks.assign` with a new key. The wait also ends if the caller
loses access (`task_access`), and a host restart ends it as `unknown`.

If a Codex task returns `needs_terminal` with a `codex_*` reason or `platform_unsupported`,
nothing was sent. Choose another agent or follow the host's [runtime and version
diagnostic](../apps/host/core/session-targets.ts). Check `to` before looking for a tab.

Each wait returns on a question, report or end state, or after at most 60 seconds. A timeout
returns the latest state. Use `taskNeedsAttention` from `@ovis/sdk/core` to decide when to stop
waiting. A question needs the person, or a coordinator they told to run without them. Folder trust needs the person
unless they also named trust (`ovis sdk guide orchestration`). While `waiting` is true every wait returns at once, so pause
between reads. A task released with `tasks.cancel(id, { by: own.paneId })`
can still be running. Cancellation never closes a tab.

The worker can submit one result using its own pane ID.

```sh
ovis sdk call tasks.report --input '{"id":"TASK_ID","by":"WORKER_PANE","outcome":"completed","summary":"Ran 12 tests","artifacts":["reports/check.txt"]}'
```

A finished turn without a report is inconclusive. Read the conversation and check the
[task state](../packages/protocol/native-task.ts). Never repeat an uncertain delivery.
A late report can still complete a task. The host [tracks worker identity](../apps/host/core/native-tasks.ts)
across restarts and refuses a replacement conversation.

The report can say `completed`, `blocked` or `failed`. It accompanies the turn state, even
when the agent cannot prove the turn ended. It is a claim to verify. Ovis checks the
worker's conversation again and treats `by` as a cooperative caller identifier. It never
opens or uploads reported paths. Review files with the existing workspace-scoped file tools.

Only the conversation that got the task can report it, in the terminal it was sent to. That still holds after the Ovis host
restarted or the tab moved to another tab or workspace, also where the worker names its pane by the ID it had before. Ovis
knows it by the session ID of Claude Code and Codex, by the session file and branch of Pi, and by Antigravity's own
conversation file. Another conversation or agent in that pane is refused, and so is every worker after Herdr or
herdr-core itself was replaced by a new server. The refusal says what the worker does with its result. A task that was sent
by an older Ovis can still be refused after a restart or a move.

The host keeps up to 256 task records. Finished tasks expire 24 hours after their last update.
The private journal in the host state folder stores digests of requests and of the workers' conversations, pane IDs, state
and worker reports. Keep credentials out of reports. After a host restart, unfinished native work
is `unknown` with `host_restarted`. Check Terminal before taking another action. Recovery does not start workers.

### Reuse a worker with its current permissions

Open an ordinary Antigravity tab in any workspace of the same PC, for example one worktree per
worker. If you want the agent to run commands
without asking, choose **Run without asking** when launching that tab. Use this only in a
workspace you trust. Auto can still request approval for commands such as `tasks.report`.
Project trust is a separate decision. Select the same running tab for subsequent reviews.
It keeps its conversation, model and permissions. Changing launch settings later leaves the
running process alone.

For each new assignment, verify the same terminal and conversation again. Antigravity can
move from its empty start screen to a saved conversation during the first turn. Use the
selected pane ID and the complete current target from the same `sessions.list` row.

```ts
const worker = (await pc.sessions.list()).find(row => row.paneId === selectedPaneId)
if (worker?.agent !== "agy" || !worker.target
    || !["idle", "done"].includes(worker.displayStatus ?? worker.status)) throw new Error("Check the selected tab in Terminal")
const key = crypto.randomUUID()
const task = await pc.tasks.assign({
    from: own.paneId, to: worker.paneId, agent: worker.agent, target: worker.target, key,
    prompt: "Review the diff without editing.",
})
const next = await pc.tasks.wait(task.id, { waitMs: 60000 })
```

`tasks.assign` checks the existing selection without launching an agent or sending approval keys.
It returns a task ID just like `tasks.start`. Check the task for `needs_terminal` if the worker
is busy or has changed. A background wait or an unresolved failure also prevents reuse.
Reuse the same key and exact request after a lost response. For a plain
reply without a worker report, use [sessions.delegate](#hand-a-task-to-another-agent).

The worker may be in another workspace. It must be a different pane on the PC the delegator runs on,
and it must still be in the workspace it was selected in when the prompt is sent. The task's
`workspaceId` stays the delegator's. For a question before or during a task, respond in the worker
tab and follow the original ID.

### Run two independent reviews

The [parallel reviews example](../scripts/parallel-reviews.ts) plans two independent assignments
for the same agent kind, one for `apps/host` and one for `apps/web/client`. From the root of an
Ovis checkout, preview either plan without contacting a host or spending account usage.

```sh
bun scripts/parallel-reviews.ts codex
bun scripts/parallel-reviews.ts agy
```

Choose `codex`, `claude` or `agy`. Each worker starts its own conversation. To run a plan,
set `OVIS_URL` to this terminal's loopback Ovis origin and append `--live RUN_ID` to the same
command using the preview's `runId`. Live runs can consume account usage. Native workers keep
their own permission settings.

The script prints each task ID, waits once per worker in parallel and returns both results.
It exits nonzero if either report is missing or incomplete. Use the returned IDs to continue
waiting or handle questions. If a start loses its response, check `tasks.list` first and
reuse the exact request and run ID on the same host within the journal retention window.
Review each finding against the diff before integrating changes.

For a larger task tree, pass an existing Ovis task UUID as `parentId` when starting or
assigning a worker. The caller must have initiated the parent or be its assigned worker, and its
pane must still be in the workspace it had in that task. The two may be in different workspaces. Schedule dependencies explicitly and
cancel each task separately. Only one worker should edit a given file at a time.

### Publish a small result

A worker may opt in to uploading bytes for the paths it reports. The host never opens a path
from the report. Include each upload in the original report. The combined limit is 512 KiB
before base64 encoding. Only publish files the person intends to share.

```ts
await pc.tasks.report(taskId, {
    by: workerPaneId, outcome: "completed", summary: "All checks passed",
    artifacts: ["result.txt"], uploads: [{ path: "result.txt", base64: "b2sK" }],
})
const file = await pc.tasks.artifact(taskId, "result.txt")
```

The report contains paths, byte counts and SHA-256 digests. The bytes stay in private storage alongside
the journal until the host prunes the expired task. Retrieve a snapshot from another PC with
`client.machine(id).tasks.artifact(taskId, path)`. The operation requires owner access at the
entry PC. It returns only an explicitly published upload with a matching digest.

## Open a worker on another PC

Select the destination PC and a workspace from that PC. The launch endpoint opens a new tab
in the permission mode saved on that PC. It accepts neither a prompt nor an existing pane as a destination.
The SDK sends an optional prompt on the caller's authorized connection after verifying the
returned selection. This keeps the original access checks on the input path.
The launch answers once the new agent is shown ready, or 10 seconds after its conversation is confirmed.

```ts
const destination = client.machine(machineId)
const worker = await destination.sessions.spawn({
    workspaceId, agent: "claude", label: "Review", prompt: "Review the current diff",
})
if (worker.receipt?.ok) {
    const live = destination.sessions.get(worker.paneId)
    console.log(await live.read({ prompts: 2 }))
}
```

A receipt confirms submission. If `reason` is present, inspect Terminal on that PC.
Never retry a lost launch automatically. The tab may already exist. Use `sessions.list` to
check for changes before following that pane. A remote launch returns a live session.
For persistent task tracking, use `tasks.start` from a pane on the destination PC.

### Coordinate reviews on two PCs

Use [remote-reviews.ts](../scripts/remote-reviews.ts) for two independent native reviews.
Choose both machine IDs from `machines.list`, then look up each workspace on its own PC with
`workspaces.list`. Check that both working copies have the revision and diff you want reviewed.
The script sends instructions only. It does not copy source files or sign-in information between machines.

Preview the two requests offline from an Ovis checkout. Replace the four IDs below with the
selected destinations. The first reviewer checks `apps/host` and the second checks `apps/web/client`.

```sh
bun scripts/remote-reviews.ts claude HOST_PC HOST_WORKSPACE WEB_PC WEB_WORKSPACE
```

To launch, set `OVIS_URL` to the local controlling Ovis origin and append `--live RUN_ID` using
the preview's `runId`. Choose `claude` or `agy`, or `codex` where both are Linux
or macOS PCs that run Ovis on herdr-core with [`OVIS_CODEX_SHELL=1`](#follow-codex-in-an-interactive-shell)
and a Codex version it supports. This starts up to two visible tabs
and can consume account usage. Each PC gets one `sessions.spawn` call. A `submitted` result
confirms the send and leaves the tab open. For a lost response, inspect that PC's tabs.

To inspect both conversations later, use the same command and replace `--live` with `--read`.
The reader checks the machine, workspace, pane, terminal and conversation before and after
reading and matches the original review prompt. It returns a reply when the session is at rest
and the request matches. Check the worker's tab when it needs attention or the target changed.
Each call takes one sample. A reply still needs verification.

The example reserves the run ID before dispatch and saves local receipts under
`~/.local/state/ovis/remote-reviews/RUN_ID/`. Keep that private directory while recovering
the run. A second launch using that ID stops at the reservation, including after a disconnect.
Use a fresh ID only for a new assignment. These sessions do not create Ovis task records.

## Run a command on a connected PC

`machines.exec` runs a short command via herdr-core. Name the specific PC, an absolute folder
on it, and the program and arguments separately. It starts no interactive session. It requires
owner access at the entry PC and a connection that can drive the destination. It runs with the
core user's permissions. Only give this tool to a trusted agent. MCP requires the exact name
`machines.exec` in `--only`, even when `machines.*` is present.

```sh
ovis sdk call machines.exec --input '{"machineId":"builder","cwd":"/work/repo","argv":["git","status","--short"],"timeoutSeconds":15}'
```

The full client can bound concurrency across a list of selected machines.

```ts
const results = await client.machines.fanout(["builder", "test-pc"], (machine, _id, signal) =>
    machine.exec({ cwd: "/work/repo", argv: ["bun", "run", "test"], timeoutSeconds: 60, signal }),
    { concurrency: 2 })
```

Inspect `code`, `signal`, `timedOut`, `truncated`, `stdout` and `stderr` for each completed call.
Output is UTF-8. A nonzero program exit is still a fulfilled call. The default timeout is 30
seconds and the maximum is 60. An interrupted connection may leave a command running.
For `outcome_unknown`, inspect the machine before retrying.

## Keep a command running after the caller leaves

`jobs.start` runs a program in a separate herdr-core terminal on the selected PC. The core
owns the process. Disconnecting, cancelling a wait and closing the SDK leave the program
running. Keep a fresh key for each launch and use the same key with identical arguments to
recover a lost reply. Reusing the key for a different request fails.

```ts
const builder = client.machine(machineId)
const job = await builder.spawn({ key, argv: ["bun", "run", "build"], cwd })
console.log(job.id)
const result = await job.wait({ waitMs: 60000 })
console.log(result.state, result.code, result.signal, result.truncated)
```

```sh
ovis sdk call jobs.list --input '{"machineId":"builder"}'
ovis sdk call jobs.read --input '{"machineId":"builder","id":"JOB_ID"}'
ovis sdk call jobs.wait --input '{"machineId":"builder","id":"JOB_ID","waitMs":60000}'
ovis sdk call jobs.cancel --input '{"machineId":"builder","id":"JOB_ID"}'
```

Use `await builder.jobs.waitAll([buildId, testId], { waitMs: 5000, signal })` to check up to
eight jobs on the same PC in parallel. Duplicate IDs share a wait. Results stay in input order,
and a job can still be running at the deadline. A failed request rejects the batch. You can
check the same IDs again without spawning new jobs. Cancelling a wait leaves the jobs running.
On a PC without job support, `exec_unsupported` leaves the terminal untouched.

`jobs.list` shows the most recently observed states. After reconnecting, use
`builder.jobs.get(jobId)` to read status, output, wait or cancel. Each wait lasts up to 60
seconds. A finished job reports the program's exit status. The output combines both streams
in a terminal snapshot, limited to 500 history lines and 16,384 characters. Keep secrets out
of command arguments and output. The private journal records a command digest and the final
output tail on observation. A host restart marks unfinished jobs unknown until the next
read can confirm their core and terminal identity. Ovis never relaunches them automatically.

The journal holds up to 128 jobs. Finished results expire from lookups after 24 hours.
Use `jobs.read` to refresh running entries or retry a missing final output. If a terminal has
disappeared or its identity changed, check Terminal before acting. When the original core
confirms a terminal is missing, its row can be reclaimed at capacity. A private marker
reserves the old key so a late retry cannot run the job again. Cancellation ends only a matching job process.
The underlying terminal history follows herdr-core's own retention policy.

### Agent guides and verification

`ovis sdk guide` lists the guides available offline. Use `ovis sdk guide machines` for
command examples and `ovis sdk guide recovery` for a lost response. MCP grants for
`sessions.spawn`, `tasks.assign`, `tasks.artifact` and each `jobs.*` tool require the exact tool names in `--only`.

`bun scripts/native-agents-live.ts` checks each task operation with each agent on both runtimes. On its
own it reports local prerequisites without launching agents. With `--live` it starts a disposable host
for each runtime and prints one JSON line per cell. The top of the script says what the test PC needs.
The cells of an agent that is missing or signed out are `unsupported`: they never ran, and the command can
still exit 0. Read the cells and the `summary` line, not only the exit code.

The `handoffs` mode of the same script has one agent delegate to another, for a single ordered pair or the complete set.
On a disposable test PC with signed-in Claude Code, Codex and Antigravity, set
`OVIS_MATRIX_URL` to a dedicated loopback Ovis origin with no terminals or tasks.
Configure its own CLI and skills to use that host. Set `OVIS_MATRIX_TOKEN` only for a host
that requires it. Running with `--live` uses the accounts and creates a workspace for each
of nine ordered pairs unless a single pair was selected. A failure stops the run. The caller must ask the worker to read a fresh challenge and collect
its report. A case passes only when the report and the caller's output file both match.
The script leaves its temporary workspaces and logs for inspection. Dispose of the test host
afterward. A missing login or an unconfirmed conversation can require human attention.

## When Ovis restarts under a call

Ovis restarts with every update and is away for some seconds. A call that loses it waits for it at the same address, for
up to 30 seconds, and is sent again once an Ovis answers there. It never tries another address or port, and stops waiting
when another program answers there. This holds for the SDK, `ovis sdk call` and `ovis mcp`.

| Call | After a lost connection |
| --- | --- |
| Every read | Sent again. |
| `tasks.start`, `tasks.assign`, `jobs.start` | Sent again. Ovis writes the key down before it answers, and takes it once, also after a restart. |
| `tasks.report` | Sent again. The same report on the same task is taken once. |
| `sessions.delegate` | Never sent again: Ovis keeps its key in memory and forgets it when it restarts. |
| Every other write | Never sent again. |

A write that is not sent again fails at once. Its message says that it was not sent, when the address refused the
connection, or that its outcome is not known, with the read that shows it. The kinds and codes of errors are the same with
and without the wait: `unreachable` or `outcome_unknown`.

A shell that may not open network connections, as in Codex's default sandbox, is no restart: every call fails at once with
`forbidden` and `network_forbidden`, and nothing was sent. Run that one command again with approval, outside the sandbox.
`ovis status` says `unknown` there, not `down`.

The two commands say in one line on stderr that they wait, and print nothing more on stdout. `--restart-wait SECONDS` sets
the time for both, and `0` gives the error at once. In a program:

```ts
const client = createOvisClient({ url, restartWaitMs: 10_000, onRestartWait: ({ url }) => console.error(`waiting for ${url}`) })
```

`restartWaitMs: 0` turns the wait off. An aborted `signal` ends it. A client with a `transport` of its own has no wait
unless that transport has a `restart`.

## Hand a task to another agent

An agent in an Ovis pane can give a task to the agent in another open pane. Pass your own pane as `from`, the
target pane as `to`, and a key of your own. The host both panes run on makes the task whole: it pins the target's
conversation, sends the task once as a Chat send bound to that conversation, and answers once that send ended. A
`target` from `sessions.list` is optional: with one, a pane that shows another conversation by now is refused
(`pending_target_changed`). For a new agent, open its tab first (`tabs.create`) and delegate once
`sessions.list` confirms its target.

```ts
const task = await pc.sessions.delegate({ from: "w1:p1", to: "w1:p2", message: "Add a test for parse()", key: crypto.randomUUID() })
const [now] = await pc.sessions.delegations({ id: task.id, since: task.updated_at, waitMs: 60_000 })
await pc.sessions.cancelDelegation(task.id, { by: "w1:p1", takeBack: true })
```

The host knows panes by their terminals, which herdr keeps when it moves a pane. The same key with the same request,
from the same delegating terminal, answers that task and never sends again, also after a lost answer, a
conversation switch or a move of either pane since. It remembers a key for 24 hours after its task ended (at most
4096 keys, the oldest going first); another request under it is refused (`delegation_key_reused`). A task back to
its delegator, directly or through other panes, is refused by terminal too (`delegation_loop`).

The task's `state` follows that send's own task receipt: `sent`, `accepted`, `working`, then `done`, `failed`,
`cancelled`, `released` or `unknown`. Codex names its turn, so its task ends as the turn does. Claude Code, Pi and Antigravity
name none: their task follows the pane's status, and ends `unknown` when that turn is over. Read the target's
conversation for the result. `waiting` means the target asks its person something. A task left without a change
ends `unknown` after ten minutes (two hours while it runs); a target pane that closes or exits ends its tasks, and so does
an agent whose process ended in its open pane and was not started again within 30 seconds.

Only Codex, Claude Code, Antigravity and Pi take a task: their plain Chat text can be bound to one conversation. Any other pane
(OpenCode or a shell), or one with no confirmed conversation, is refused before anything is sent
(`delegation_target_required`): use its Terminal.

The send carries the asker's own access: a device revoked, or no longer allowed to drive, before the paste or Enter
types nothing. A delegator that closes before its task was typed takes the task along (`cancelled`).

A cancel never touches the target. A task not typed yet is stopped where it is (`cancelled`: nothing was typed).
A task already typed is `released`: the delegator stops waiting on it, while the target goes on; its person, or the
target agent itself, ends that turn in its terminal. A cancel that lands between the paste and Enter may leave the
text in the target's input box: the task then ends `unknown`.

A delegated task restricts no input to either pane: a person, another agent or a script may still type, answer or
send there. Only the delegator's pane (`by`) or a person's page may cancel a task (`delegation_not_delegator`); the
SDK names itself to the host with the `x-ovis-client` header, and `from` and `by` are panes the caller names
itself, so this check keeps honest agents apart and proves nothing. Both panes' Chat list the task, with
Cancel until it is over, once the person turned on **Settings → Appearance → More settings → Chat → Show delegated tasks** (off by default). A task is made and cancelled only on the PC both panes run on: a machine-scoped client
(`createNativeClient(..., machineId)`) reads another PC's tasks, and its delegate and cancel are refused
(`delegation_remote_unsupported`), also when another PC passes them on. Right before a task is recorded or cancelled
the host checks the caller's access again (a device revoked or made watch only meanwhile changes nothing:
`delegation_access`) and that the delegating pane is still open (`delegation_closed`). The host keeps tasks in memory,
and runs nothing while there is none.

## Connect another tool

`ovis mcp --stdio --only 'sessions.*'` exposes session tools except the two prompt tools.
Add `--read-only` to expose only `sessions.self`, `sessions.list` and `sessions.read`.
MCP requires each prompt tool by its exact name in `--only`, even when a wildcard
matches. To let a client show questions and send a person's chosen answer, run

```sh
ovis mcp --stdio --only 'sessions.list,sessions.read,sessions.prompt,sessions.answer'
```

Grant `sessions.answer` only to clients you trust to submit approvals. A prompt ID
identifies the displayed card. It cannot tell the host who made the choice.
