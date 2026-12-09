# Terminal input

libghostty runs the terminal (Ovis draws its rows, `src/lib/ghostty/`) and herdr owns the PTY. Keys,
composition and the mouse go through `src/lib/terminalInput/`, adapted from xterm.js's input code.
The screen is rendered from the attach stream.

## Input modes and drafts

The terminal takes input two ways: Direct typing, the default, and Input line, a line edited before
it is sent.

The input line keeps its unsent text per `paneStorageId(machineId, paneId)`, including across
lens changes and reloads. Storage refusal falls back to memory for view changes. Pending sends
are shared across mounts, so switching modes cannot submit the same pending line twice. A late
acknowledgement removes only an unchanged sent prefix; replacement text stays even if it happens
to equal the text sent before it. Editing remains available while disconnected; sending does not.
Passwords use the separate non-persistent secret-input path.

The terminal's inputs (the input line and the helper textarea of direct typing) turn off
autocorrect, autocapitalize and spell-check and set `autocomplete="off"`, which asks an Android
keyboard for no suggestion strip; a keyboard may ignore the request. The chat composer keeps its
suggestions.

Chat Send during work asks a `pending-input` bridge to retain an identified message until the
current response ends. The bridge checks its original connection, attachment, agent and visible
prompt before input and Enter, and each automatic next message waits for evidence that the
preceding turn started and finished. It never sends native Tab and then resends that text. A page
left for another address ends its connection at `pagehide`, also when the browser keeps it for
Back, and its queue is lost like any closed connection's. Connection loss, actual pane detachment
and observe mode pause the pending list; reconnect or reload cannot rearm it. Losing a pane lease
permanently cancels its in-flight send. A queue request that finds no agent in front of the pane is
refused and nothing is typed there. The checks read the pane's live screen, not a viewport scrolled
into its history, and leave a model list alone, since Enter there saves a default. An uncertain
delivery never retries automatically. Secret input stays outside this path. Send now delivers
through the same paste-and-Enter path, except to a working Codex that Ovis started on its own
server: a plain message (no command, mention, `$skill` or path) goes as that server's `turn/steer`,
and is typed only when no steer went (`server/core/pending.ts`).

Direct input arriving before readiness or during a disconnect is held for explicit Send/Discard.
The promise is scoped to what the app knows: keys typed while it knows the link is down are never
sent by themselves. It knows when the terminal's connection has ended, or when the browser reports
its network gone (on any path but a direct local connection to a server on this device: a server on
this device reached through the relay is held too), until the connection answers again with the
network back. A connection that stalls while the browser still reports a network and the socket
stays open is known to be down only when its liveness probe goes unanswered; keys typed while the
probe waits for its answer are held. `HerdrSocket.takesKey` in `src/lib/ws.ts` holds the rule and
the probe timing. A key typed while the link is known down, or queued before then and not yet sent,
stays in the draft; keys queued behind a held one stay with it, Enter included. A file's path counts
as typed at the pick, drop or paste that started its upload. Text an input method, dictation or a
paste lets out later (a composition's commit, a key reported as 229) counts as typed when it began
(its `compositionstart` or `paste`). Known limit: text that comes with no start event (Safari's
dictation as a `beforeinput` replacement, a lone key reported as 229) counts as typed when it comes
out.

An IME may commit several code points at once, so printable chunks (including emoji) are retained.
Control sequences are left out, never saved for later execution, and not counted: the terminal's
own answers to a program (cursor position, focus, mouse) arrive the same way. Send transmits the
held text alone, without an Enter typed meanwhile. The draft holds 1,024 characters; text past that
is left out whole and the notice says some input was left out. No draft is replayed on reconnect.
Send tapped during a composition finishes the word first; a keyboard that does not commit in time
gets the tap withdrawn, and a word that commits empty sends nothing, not a bare Enter.

The key bar waits only for a direct-typing composition, so a key cannot overtake its pending
commit; a composition in the input line leaves the key bar live. A key bar key, or a hardware
arrow, Home, Tab, Esc or Ctrl key, empties the helper textarea as Enter does, so a keyboard's later
correction only reaches text typed since the cursor moved.

Direct typing and arrow buttons send logical key chords; herdr encodes them for the PTY's keyboard
protocol. Home/End, Page and Delete/Insert keys use CSI navigation through the attach stream
because herdr's RPC key parser lacks those names. Paste, IME commits and terminal reports pass
through unchanged. The input line and chat composer send their text as typed.

On macOS, Cmd+Left and Cmd+Right in direct typing send Ctrl+A and Ctrl+E, after any pending IME
text. Ctrl+Left and Ctrl+Right are sent unchanged on every platform, so a program in the pane that
binds them (tmux, an editor) still receives them; Option+Left and Option+Right move by word.

## Readiness and failures

A server advertising `input-ready` sends `{type:"input-ready", pane_id}` only after the attach's
initial output has passed refusal detection, or when an existing ready attachment is joined.
`ready:false` revokes readiness when that attachment ends or retries. A mirrored attachment uses
the existing RPC input path. Legacy unattached mirror input remains serialized with submits.
Clients talking to an older bridge use its first output, after capabilities are known, as the
compatibility signal. A screen frame alone does not establish readiness on a new bridge.

A client that joins an attachment whose stream ended after it was ready (the replacement attach has
not taken yet) first gets `{type:"output-recovering", pane_id}`, then the retained replay, and no
`input-ready`. The client treats that replay as the screen from before: it does not present it as
the pane's current screen (so it does not count as reading the agent's finish) or read the agent's
input row from it, until the next attach takes (`input-ready`) and new output arrives. The replay's
output credit is still acknowledged as usual. The wait belongs to that pane: another pane's output
is its own; a reconnect drops it, and so does a terminal that leaves the pane (herdr could not
restore it), as a rejoin is told again while the attachment still recovers. A replaced terminal of
the same pane keeps it until its new attach answers: `output-recovering` again (the replay that
follows it is still the screen from before), or a replay without it, which joined an attachment
that recovered meanwhile and is the current screen. Queued input still waits for `input-ready`.

`input_not_ready` reports a rejected PTY input. `input_failed` reports an RPC or local sidecar
write failure; the UI displays it outside the terminal stream. These are not acknowledgements
that the application consumed individual keystrokes. Failed input is never automatically retried.

## Native input methods

Synthetic composition events exercise event handling, not a real Samsung, Gboard or iOS IME.
Validate rapid Hangul, final-consonant movement, Enter, Backspace, dictation, keyboard-app round
trips and pane changes on those keyboards before claiming universal IME compatibility.

`scripts/terminal-ime-diagnostic.ts` traces a native IME on an owned pane: open the printed URL,
type with the OS input method, and compare the intended text with every boundary it records (DOM
events, outgoing frames, received bytes), since all of them can agree on already-corrupted input.
Do not adopt an input workaround from an unrelated IME issue without matching its event sequence.
When bytes are corrupted downstream, check the spawned session's locale first; do not replace a
locale the user configured.

### Android emulator check

`scripts/android-ime-regression.ts` taps Gboard's on-screen keys through ADB and compares the raw
bytes an owned herdr workspace receives, with a plain textarea as the control. It refuses
physical-device serials and any emulator whose screen is not 1080×2400 at 420 dpi; the caller
owns the emulator's startup and shutdown. Boot such an emulator, choose Korean two-bulsik in Gboard and let its language model finish downloading (a plain textarea
that produces only compatibility jamo is a fixture failure, not an app defect), enable Chrome
command-line support, build the app, then run:

```sh
ANDROID_IME_SERIAL=emulator-5580 \
ANDROID_ADB=/path/to/android-sdk/platform-tools/adb \
UI_EVIDENCE_DIR=/path/to/evidence \
bun scripts/android-ime-regression.ts
```
