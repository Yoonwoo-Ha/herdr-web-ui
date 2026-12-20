import { type Client, connectionOf, send } from "./connections.ts";
import { ATTACH_HELD_MESSAGE } from "./terminal-process.ts";
import { paneAgentOf } from "../panes/pane-agent.ts";
import type { TerminalSighting } from "./terminals.ts";
import type { ClientMessage } from "../../../packages/protocol/protocol.ts";
import { isMouseReport, isTerminalReply, typingGuards } from "../terminal/input-guard.ts";
import { HerdrError, paneRead } from "../herdr/client.ts";
import { typingLeases } from "../terminal/typing-lease.ts";
import { ovisWriter, typingOf, type Writer, admitted, inputController } from "../terminal/input-ledger.ts";
import { secretPrompt, validSecret } from "../../../packages/protocol/secret-prompt.ts";
import { insertTextProblem } from "../../../packages/protocol/terminal-insert.ts";
import { mirrorInput, needsMirrorPaste } from "../terminal/mirror-input.ts";
import { WindowsControl } from "../terminal/windows-control.ts";
import { CoreAttachSession, CURSOR_KEY, CURSOR_KEY_NAMES } from "../herdr-core/attach-session.ts";

/** Keys that may wait to join one `pane.send_keys` while herdr answers the one before (a held arrow repeats ~30/s). */
const MAX_WAITING_KEYS = 256;
const REPLY_RE = /^\x1b(?:\[[\x30-\x3f]*[\x20-\x2f]*[\x40-\x7e]|\][^\x07\x1b]*(?:\x07|\x1b\\)|P[^\x1b]*\x1b\\)$/;
const INSERT_DEADLINE_MS = 45_000;

type Frame<T extends ClientMessage["type"]> = Extract<ClientMessage, { type: T }>;
type Receipt = (ok: boolean, code?: string) => void;
const NO_RECEIPT: Receipt = () => {};

function attachedReceipt(core: CoreAttachSession | null, receipt: Receipt, failed: () => void): void {
  if (receipt === NO_RECEIPT) return;
  if (!core) receipt(true);
  else void core.confirmInput().then(ok => { if (ok) receipt(true); else failed(); });
}

export function createInputLane({ TYPED_SETTLE_MS, KEY_SETTLE_MS, clients, sight, poke, terminalAttach, terminalAttachKnown, captureLifetime, mayType, authorizeSocket }: {
  TYPED_SETTLE_MS: number;
  KEY_SETTLE_MS: number;
  clients: Set<Client>;
  sight: (client: Client, paneId: string) => TerminalSighting;
  poke: (paneId: string) => void;
  terminalAttach: () => Promise<boolean>;
  terminalAttachKnown: () => boolean | null;
  /** the herdr this host talks to now: the returned check turns false once it is replaced */
  captureLifetime: () => () => boolean;
  mayType: (client: Client) => boolean;
  authorizeSocket: (client: Client) => void;
}) {
  const paneQueues = new Map<string, Promise<unknown>>();
  const lastTyped = new Map<string, number>();
  const typedInto = new Map<string, number>();
  const personTyped = (paneId: string): void => {
    const count = (typedInto.get(paneId) ?? 0) + 1;
    typedInto.delete(paneId);
    typedInto.set(paneId, count);
    if (typedInto.size > 256) typedInto.delete(typedInto.keys().next().value!);
  };
  /** panes whose last pty keystroke ended in an ESC, which herdr holds ~150ms: a key waits TYPED_SETTLE_MS there */
  const typedEscape = new Set<string>();
  const waitingKeys = new Map<string, { keys: string[]; receipts: Receipt[]; client: unknown; origin: unknown; pty: unknown; claim: unknown; roles: number; run: Promise<unknown> | null; sent: boolean }>();

  /**
   * The answer to an `input` or `keys` frame with an `id` (features "input-receipt", "keys-receipt"): ok once what it
   * carried reached hc on the live attach, was written to the PTY host or was handed to herdr, or refused with why.
   * A connection that has ended is told nothing. Answers are matched by id, not ordered: a refusal on arrival
   * (observe mode, a full key batch, a pane not ready) can overtake an earlier frame still waiting its turn.
   */
  function receiptFor(client: Client, message: Frame<"input"> | Frame<"keys">): Receipt {
    const { id, pane_id } = message;
    if (id === undefined || !Number.isSafeInteger(id)) return NO_RECEIPT;
    return (ok, code) => {
      if (clients.has(client)) send(client, { type: "input-result", id, pane_id, ok, ...(code ? { code } : {}) });
    };
  }


  function serialize<T>(paneId: string, task: () => T | Promise<T>): Promise<T> {
    const run = (paneQueues.get(paneId) ?? Promise.resolve()).catch(() => {}).then(task);
    paneQueues.set(paneId, run);
    run.catch(() => {}).finally(() => { if (paneQueues.get(paneId) === run) paneQueues.delete(paneId); });
    return run;
  }

  /**
   * The pane's turns now waiting at the write gate, for another connection's typing lease (typing-lease.ts): one at a
   * time runs per pane, so one here is the turn at the queue's head.
   */
  const atGate = new Map<string, number>();
  /** `work` in the pane's turn, once the write gate admits `writer`: the wait counted in `atGate`. */
  function gated<T>(paneId: string, writer: Writer, work: () => Promise<T>): Promise<T> {
    atGate.set(paneId, (atGate.get(paneId) ?? 0) + 1);
    let waiting = true;
    const admittedNow = (): undefined => {
      if (!waiting) return undefined;
      waiting = false;
      const left = (atGate.get(paneId) ?? 1) - 1;
      if (left > 0) atGate.set(paneId, left); else atGate.delete(paneId);
      return undefined;
    };
    return admitted<T>(paneId, writer, admittedNow, work).finally(admittedNow);
  }
  /** Each connection's input waiting its turn on a pane: the holder of a typing lease skips the queue only while it has none. */
  const queuedBy = new Map<string, Map<Client, number>>();
  function queueAs<T>(client: Client, paneId: string, task: () => T | Promise<T>): Promise<T> {
    const counts = queuedBy.get(paneId) ?? new Map<Client, number>();
    queuedBy.set(paneId, counts);
    counts.set(client, (counts.get(client) ?? 0) + 1);
    const run = serialize(paneId, task);
    void run.finally(() => {
      const left = (counts.get(client) ?? 1) - 1;
      if (left > 0) counts.set(client, left); else counts.delete(client);
      if (counts.size === 0 && queuedBy.get(paneId) === counts) queuedBy.delete(paneId);
    }).catch(() => {});
    return run;
  }

  function typedIntoPty(paneId: string, text: string): void {
    lastTyped.set(paneId, Date.now());
    if (text.endsWith("\x1b")) typedEscape.add(paneId); else typedEscape.delete(paneId);
    if (lastTyped.size > 64) {
      for (const [pane, at] of lastTyped) if (Date.now() - at > TYPED_SETTLE_MS) { lastTyped.delete(pane); typedEscape.delete(pane); }
    }
  }

  async function settleAfterTyping(paneId: string): Promise<void> {
    const settle = typedEscape.has(paneId) ? TYPED_SETTLE_MS : KEY_SETTLE_MS;
    const typed = Date.now() - (lastTyped.get(paneId) ?? 0);
    // fixed wait: a pty keystroke on its way through the sidecar and the attach says nothing when it lands
    if (typed < settle) await Bun.sleep(settle - typed);
  }

  const inputFrames = {
    input(client: Client, message: Frame<"input">): void {
      const receipt = receiptFor(client, message);
      if (connectionOf(client).mode === "observe") {
        send(client, { type: "error", code: "read_only", message: "this connection is in observe mode" });
        receipt(false, "read_only");
        return;
      }
      // typing goes straight through the pty, unless a composer message is still in
      // flight: then it waits its turn and goes the message's own way (send_text), since
      // the pty holds a lone ESC ~150ms and a Stop would overtake nothing
      // typing reaches an attached pane only, queued or not
      const sighting = sight(client, message.pane_id);
      const seen = sighting.facts();
      const inputFailed = () => {
        if (clients.has(client)) send(client, { type: "error", code: "input_failed", message: "Terminal input could not be confirmed. Check the terminal before typing again.", pane_id: message.pane_id });
        receipt(false, "input_failed");
      };
      // without a pty (Windows: no terminal, or a mirrored one) typing, the key bar's Enter,
      // Stop and arrows go through herdr itself, each in its turn behind a message in flight.
      // The turn is taken before herdr is asked what it can do: a message sent while
      // that answer is on its way must not overtake the typing.
      if (seen.mirror || (!seen.attached && terminalAttachKnown() !== true)) {
        // an attach this client is not a member of owns this pane's screen, and typing
        // here would reach past it — the same refusal the pty branch below makes. A
        // pane with no attachment at all is left as it was: that is the key bar, and
        // an older bridge's composer send, neither of which attaches first.
        if (seen.attached && !seen.member) {
          send(client, { type: "error", code: "input_not_ready", message: "Terminal input is not ready. Nothing was sent.", pane_id: message.pane_id });
          receipt(false, "input_not_ready");
          return;
        }
        const text = message.text;
        // typed into the attach it saw, or into none: one left meanwhile (even attached again) takes none of it
        const roles = connectionOf(client).roles;
        // checked again right before herdr is written to: its connect is awaited (#545)
        // and into the same attach, or still none: one made while this waited is someone else's (#732)
        let current = () => true;
        // and into the herdr the turn began with: a replacement during any await below takes none of it
        const allowed = () => current() && mayType(client) && connectionOf(client).roles === roles && typingGuards.herdrTyping(sighting.facts());
        void serialize(message.pane_id, async () => {
          current = captureLifetime();
          if (await terminalAttach()) {
            // a mirror kept from a herdr that has since been replaced by one that attaches directly: typing through it
            // would reach the replacement, so it is refused, and the person is told how to get a working terminal back
            if (seen.mirror) {
              if (clients.has(client)) send(client, { type: "error", code: "input_not_ready", message: "This terminal's server changed since it was opened. Close and reopen the pane to keep typing. Nothing was sent.", pane_id: message.pane_id });
              receipt(false, "input_not_ready");
              return;
            }
            inputFailed();
            return;
          }
          const shaped = await mirrorInput(text, () => paneAgentOf(message.pane_id));
          if (!current() || !typingGuards.herdrTyping(sighting.facts())) { inputFailed(); return; }
          // nothing typed outlives its connection
          if (!clients.has(client)) return;
          authorizeSocket(client);
          await inputController.sendText(typingOf(client.data.connectionId), message.pane_id, shaped, { guard: allowed });
          personTyped(message.pane_id);
          receipt(true);
          poke(message.pane_id);
        }).catch(inputFailed);
        return;
      }
      // another web bridge has this pane's terminal: nothing typed here reaches it
      if (!seen.member || !seen.ready || seen.held) {
        send(client, { type: "error", code: "input_not_ready", message: "Terminal input is not ready. Nothing was sent.", pane_id: message.pane_id });
        receipt(false, "input_not_ready");
        return;
      }
      const stop = message.stop === true && message.text === "\u001b";
      // the viewer's terminal answering a query (a herdr-core attach's own, or the program's) is no one
      // typing: it goes to the attach it answers, which takes out what was its own; typed through herdr
      // behind queued input, the program would read those answers as keystrokes. Tagged by a client, so
      // only what one answer looks like: a single CSI report, OSC reply or DCS string, nothing around it.
      const reply = !stop && message.automatic === true && REPLY_RE.test(message.text);
      const session = sighting.pty instanceof CoreAttachSession ? sighting.pty : null;
      const coreAttach = message.automatic === true ? null : session;
      const cursorKey = coreAttach !== null ? CURSOR_KEY.exec(message.text) : null;
      // the attach's cursor mode may be older than the program's while hc's stream is paused: the key goes as hc's named
      // key then, which hc encodes from its own screen, in its turn behind what was typed before it
      const namedKey = () => (cursorKey !== null && !coreAttach!.cursorModeCurrent ? CURSOR_KEY_NAMES[cursorKey[1]!]! : null);
      const windowsControl = sighting.pty instanceof WindowsControl;
      const shapePaste = windowsControl && message.automatic !== true && needsMirrorPaste(message.text);
      const own = typingOf(client.data.connectionId);
      // a typing lease's holder asked to give it back types on at once: what waits in the pane's turn is another's write
      // waiting for that very ack. Its own input already queued keeps its place, and what follows it too
      const holderGoesOn = typingLeases.revoking(message.pane_id, client.data.connectionId) && atGate.has(message.pane_id)
        && !queuedBy.get(message.pane_id)?.has(client);
      // straight into the attach, unless something waits its turn; typing that another connection's typing lease holds
      // back waits in the pane's turn too (typing-lease.ts), at the gate, and then goes as it would have
      const direct = !((paneQueues.has(message.pane_id) && !reply && !holderGoesOn) || stop || namedKey() !== null || shapePaste);
      if (!direct || !typingLeases.opens(message.pane_id, own)) {
        const text = message.text;
        // a click or a wheel (a click replayed behind a held arrow) is the attach's own mouse:
        // herdr encodes it for the program's mouse mode, send_text would type its bytes (#667).
        // The terminal's answers to its attach's questions go to that attach too, or they are typed (#2816):
        // only what the browser's terminal made itself, so a paste of the same bytes is still typed
        // A lone cursor key typed into a herdr-core attach goes there too, which sends it in the form the program reads
        // when its turn comes, not the one the viewer's terminal believed in when it was pressed
        const viaAttach = windowsControl || cursorKey !== null || isMouseReport(text) || (message.automatic === true && isTerminalReply(text));
        // What a person types into a herdr-core attach while keys or other input wait their turn goes into that attach
        // too, as they wrote it: a person's named keys go there, and the typing behind them stays on the one stream with
        // them, never read for the viewer terminal's replies (ESC [ I in a paste is the person's, no focus-in)
        const literalAttach = coreAttach !== null && !stop && !viaAttach ? coreAttach : null;
        // typed into the attach it saw: one that ended meanwhile (and was attached again) takes none of it
        const roles = connectionOf(client).roles;
        const allowed = () => mayType(client) && connectionOf(client).roles === roles && typingGuards.queuedTyping(sighting.facts());
        void queueAs(client, message.pane_id, () => gated(message.pane_id, own, async () => {
          if (stop || namedKey() !== null) await settleAfterTyping(message.pane_id);
          const shaped = shapePaste ? await mirrorInput(text, () => paneAgentOf(message.pane_id)) : text;
          if (!typingGuards.queuedTyping(sighting.facts())) { inputFailed(); return; }
          // nothing typed outlives its connection
          if (!clients.has(client)) return;
          authorizeSocket(client);
          if (direct) {
            if (!allowed() || !sighting.write(text, message.automatic === true)) { inputFailed(); return; }
            typedIntoPty(message.pane_id, text);
            if (message.automatic !== true && !isMouseReport(text)) personTyped(message.pane_id);
            attachedReceipt(session, receipt, inputFailed);
            return;
          }
          const named = namedKey();
          if (named !== null) {
            sighting.markInput?.();
            await inputController.sendKeys(own, message.pane_id, [named], { guard: allowed });
            personTyped(message.pane_id);
            receipt(true);
            poke(message.pane_id);
            return;
          }
          if (literalAttach !== null) {
            if (!allowed() || !inputController.typeLiteral(own, message.pane_id, literalAttach, text)) { inputFailed(); return; }
            sighting.markInput?.();
            typedIntoPty(message.pane_id, text);
            personTyped(message.pane_id);
            attachedReceipt(session, receipt, inputFailed);
            return;
          }
          if (viaAttach) {
            if (!allowed() || !sighting.write(shaped, message.automatic === true)) { inputFailed(); return; }
            typedIntoPty(message.pane_id, text);
            if (cursorKey !== null || (windowsControl && message.automatic !== true && !isMouseReport(text))) personTyped(message.pane_id);
            attachedReceipt(session, receipt, inputFailed);
            return;
          }
          sighting.markInput?.();
          await inputController.sendText(own, message.pane_id, text, { guard: allowed });
          personTyped(message.pane_id);
          receipt(true);
          if (stop) typedIntoPty(message.pane_id, text);
        })).catch(inputFailed);
      } else {
        if (!sighting.write(message.text, message.automatic === true)) { inputFailed(); return; }
        typedIntoPty(message.pane_id, message.text);
        if (message.automatic !== true && !isMouseReport(message.text)) personTyped(message.pane_id);
        attachedReceipt(session, receipt, inputFailed);
      }
      return;
    },
    async keys(client: Client, message: Frame<"keys">): Promise<void> {
      const receipt = receiptFor(client, message);
      if (connectionOf(client).mode === "observe") {
        send(client, { type: "error", code: "read_only", message: "this connection is in observe mode" });
        receipt(false, "read_only");
        return;
      }
      // Terminal chords belong to the attachment that accepted them, just like input.
      // Unattached RPC keys retain their existing path (including native Windows).
      const sighting = sight(client, message.pane_id);
      const seen = sighting.facts();
      const roles = connectionOf(client).roles;
      if (seen.currentHeld) {
        send(client, { type: "error", code: "attach_held", message: ATTACH_HELD_MESSAGE, pane_id: message.pane_id });
        receipt(false, "attach_held");
        return;
      }
      // an attach still being looked up: its chord has no attachment to belong to yet, and must
      // not take the unattached RPC path around the claim it will be checked against
      if (!seen.origin && seen.claimed) {
        send(client, { type: "error", code: "input_not_ready", message: "Terminal input is not ready. Nothing was sent.", pane_id: message.pane_id });
        receipt(false, "input_not_ready");
        return;
      }
      const waiting = waitingKeys.get(message.pane_id);
      if (waiting && !waiting.sent && waiting.client === client && waiting.origin === sighting.origin && waiting.pty === sighting.pty && waiting.claim === sighting.claim
        && waiting.roles === roles
        && waiting.run !== null && paneQueues.get(message.pane_id) === waiting.run) {
        if (waiting.keys.length + message.keys.length > MAX_WAITING_KEYS) {
          send(client, { type: "error", code: "input_failed", message: "Terminal input could not be confirmed. Check the terminal before typing again.", pane_id: message.pane_id });
          receipt(false, "input_failed");
          return;
        }
        waiting.keys.push(...message.keys);
        if (receipt !== NO_RECEIPT) waiting.receipts.push(receipt);
        return;
      }
      const batch = { keys: [...message.keys], receipts: receipt === NO_RECEIPT ? [] : [receipt], client: client as unknown, origin: sighting.origin, pty: sighting.pty, claim: sighting.claim, roles, run: null as Promise<unknown> | null, sent: false };
      // On herdr-core the keys go as the person's own keystrokes through their attach, in the keyboard modes the
      // program set, behind their typing on the same stream: hc's `terminal.keys` would hold them until nobody has
      // typed for ~3 s (#6311). null: modes that may be stale, or a key left to herdr's RPC as before
      const coreAttach = sighting.pty instanceof CoreAttachSession ? sighting.pty : null;
      const typedKeys = () => coreAttach?.encodeKeys(batch.keys) ?? null;
      // every frame the batch took is answered with its outcome, once
      const settle: Receipt = (ok, code) => { for (const answer of batch.receipts.splice(0)) answer(ok, code); };
      const failed = () => {
        if (clients.has(client)) send(client, { type: "error", code: "input_failed", message: "Terminal input could not be confirmed. Check the terminal before typing again.", pane_id: message.pane_id });
        settle(false, "input_failed");
      };
      const run = queueAs(client, message.pane_id, () => gated(message.pane_id, typingOf(client.data.connectionId), async () => { try {
        // A key goes through herdr's RPC, around the attach pty that typing just went into: it
        // waits for that typing as a composer message does, or it overtakes it (a lone ESC is
        // held there ~150ms). The checks below run after the wait. Keys typed into the attach need none.
        if (seen.origin && !seen.mirror && typedKeys() === null) await settleAfterTyping(message.pane_id);
        // the attach this chord was pressed in is gone (left, replaced, or left and joined again).
        // `input_failed`, as queued typing answers: `input_not_ready` makes the client drop the
        // pane's readiness, and the attach it holds by now has already been told it is ready
        const facts = sighting.facts();
        if (facts.origin && (!facts.sameAttachment || !facts.samePty || !facts.sameClaim || !facts.member)) {
          failed();
          return;
        }
        if (facts.origin && !facts.ready) {
          if (clients.has(client)) send(client, { type: "error", code: "input_not_ready", message: "Terminal input is not ready. Nothing was sent.", pane_id: message.pane_id });
          settle(false, "input_not_ready");
          return;
        }
        if (facts.currentHeld) {
          send(client, { type: "error", code: "attach_held", message: ATTACH_HELD_MESSAGE, pane_id: message.pane_id });
          settle(false, "attach_held");
          return;
        }
        // a key pressed by a connection that has gone since is not pressed
        if (!clients.has(client)) return;
        authorizeSocket(client);
        const allowed = () => mayType(client) && connectionOf(client).roles === roles && typingGuards.keys(sighting.facts());
        batch.sent = true;
        const bytes = typedKeys();
        if (coreAttach !== null && bytes !== null) {
          if (!allowed() || !inputController.typeLiteral(typingOf(client.data.connectionId), message.pane_id, coreAttach, bytes)) {
            failed();
            return;
          }
          sighting.markInput?.();
          typedIntoPty(message.pane_id, bytes);
          personTyped(message.pane_id);
          if (batch.receipts.length) attachedReceipt(coreAttach, settle, failed);
          poke(message.pane_id);
          return;
        }
        try {
          sighting.markInput?.();
          await inputController.sendKeys(typingOf(client.data.connectionId), message.pane_id, batch.keys, { guard: allowed });
          personTyped(message.pane_id);
        } catch (error) {
          if (!(error instanceof HerdrError && error.code === "cancelled")) throw error;
          failed();
          return;
        }
        settle(true);
        poke(message.pane_id);
      } catch (error) {
        // refused at its turn (authorizeSocket's read_only, a herdr error): each frame of the batch is told why
        settle(false, error instanceof HerdrError ? error.code : "input_failed");
        throw error;
      } finally {
        batch.sent = true;
        if (waitingKeys.get(message.pane_id) === batch) waitingKeys.delete(message.pane_id);
      } }));
      batch.run = run;
      waitingKeys.set(message.pane_id, batch);
      await run;
      return;
    },
    async secret(client: Client, message: Frame<"secret">): Promise<void> {
      // Refuse busy panes instead of retaining the secret behind another send.
      const result = (ok: boolean, code?: string) => send(client, {
        type: "secret-result", id: message.id, pane_id: message.pane_id, ok, ...(code ? { code } : {}),
      });
      try {
        if (!Number.isSafeInteger(message.id) || typeof message.pane_id !== "string"
          || typeof message.prompt !== "string" || secretPrompt(message.prompt) !== message.prompt || !validSecret(message.secret, message.prompt)) {
          result(false, "invalid_secret"); return;
        }
        if (connectionOf(client).mode === "observe") { result(false, "read_only"); return; }
        // the attach this secret was sent from: leaving it (even joining again) takes the secret back,
        // and so do a new pty or role: a live handoff or a switch away and back during the screen read (#589)
        const sighting = sight(client, message.pane_id);
        const seen = sighting.facts();
        if (!seen.member) { result(false, "not_attached"); return; }
        // Mirrored cleanup uses Backspace on Windows too: only printable ASCII erases reliably.
        if (seen.mirror && /[^\x20-\x7e]/.test(message.secret)) { result(false, "invalid_secret"); return; }
        if (!seen.ready || seen.held) { result(false, "input_not_ready"); return; }
        if (paneQueues.has(message.pane_id)) { result(false, "pane_busy"); return; }
        const roles = connectionOf(client).roles;
        await serialize(message.pane_id, () => gated(message.pane_id, typingOf(client.data.connectionId), async () => {
          // A viewport scrolled into history can still show an old password prompt.
          // Validate the live screen before typing a secret into the current program.
          const screen = await paneRead({ paneId: message.pane_id, source: "detection", format: "text" });
          if (connectionOf(client).closing || connectionOf(client).mode === "observe" || connectionOf(client).roles !== roles) { result(false, "read_only"); return; }
          authorizeSocket(client);
          const facts = sighting.facts();
          if (!facts.member || !facts.sameAttachment || !facts.sameClaim) { result(false, "not_attached"); return; }
          if (!facts.ready || facts.held || !facts.samePty) { result(false, "input_not_ready"); return; }
          if (secretPrompt(screen.text, facts.cols) !== message.prompt) { result(false, "prompt_changed"); return; }
          if (facts.mirror) {
            // A mirrored pane has no pty to type into: the secret is herdr's text, then the
            // Enter key (a `\r` inside the text is not Enter to every shell). Both are awaited,
            // so a send herdr refused is answered as failed, not as entered.
            const allowed = () => mayType(client) && connectionOf(client).roles === roles && typingGuards.mirrorSecret(sighting.facts());
            try {
              // no passphrase (validSecret): the Enter key alone
              if (message.secret) await inputController.sendText(typingOf(client.data.connectionId), message.pane_id, message.secret, { guard: allowed });
            } catch (error) {
              if (error instanceof HerdrError && error.code === "cancelled") { result(false, "not_attached"); return; }
              throw error;
            }
            try {
              // Typing finished; recheck authority after the Enter RPC connects (#900).
              await inputController.sendKeys(typingOf(client.data.connectionId), message.pane_id, ["Enter"], { guard: allowed });
            } catch (error) {
              if (!(error instanceof HerdrError && error.code === "cancelled")) throw error;
              // Cleanup is deliberately unguarded: do not leave the secret for another Enter.
              // Raw-mode readers may receive these bytes without erasing their own buffer.
              await inputController.sendKeys(typingOf(client.data.connectionId), message.pane_id, Array(message.secret.length).fill("Backspace"));
              result(false, connectionOf(client).closing || connectionOf(client).roles !== roles
                ? "read_only" : "not_attached");
              return;
            }
          } else {
            // Direct attach keystrokes: no agent transcript, RPC payload or delayed Enter.
            if (!sighting.write(`${message.secret}\r`)) { result(false, "input_not_ready"); return; }
          }
          personTyped(message.pane_id);
          result(true);
        }));
      } catch {
        // Never forward an exception that might include submitted bytes.
        result(false, "secret_failed");
      } finally { message.secret = ""; }
      return;
    },
    /**
     * The terminal's input line typed without Enter: herdr's `pane.send_text`, awaited, so the
     * answer says herdr has the bytes (never that the program ran them). It takes the pane's turn
     * like queued typing, behind a message in flight and the last pty keystroke, and the sender's
     * attach, session, claim and role are checked again at every step after an await, and once more
     * by herdr's own guard right before the write. No Enter, key, terminator, focus or take-over
     * follows it, and nothing of it outlives the connection or is tried again.
     */
    async insert(client: Client, message: Frame<"insert">): Promise<void> {
      const result = (ok: boolean, code?: string, text?: string) => {
        if (clients.has(client)) send(client, { type: "insert-result", id: message.id, pane_id: message.pane_id, ok, ...(code ? { code, message: text } : {}) });
      };
      if (!Number.isSafeInteger(message.id) || typeof message.pane_id !== "string" || !message.pane_id) {
        send(client, { type: "error", code: "invalid_insert", message: "id must be an integer and pane_id a string" });
        return;
      }
      const problem = insertTextProblem(message.text);
      if (problem) { result(false, problem.code, problem.message); return; }
      if (connectionOf(client).mode === "observe") { result(false, "read_only", "this connection is in observe mode"); return; }
      const sighting = sight(client, message.pane_id);
      const seen = sighting.facts();
      if (!seen.member) { result(false, "not_attached", "This connection has no terminal attached for the pane; nothing was typed"); return; }
      if (seen.held) { result(false, "attach_held", ATTACH_HELD_MESSAGE); return; }
      if (!seen.ready) { result(false, "input_not_ready", "Terminal input is not ready. Nothing was sent."); return; }
      const roles = connectionOf(client).roles;
      const arrivedAt = Date.now();
      const standing = (): string | null => {
        if (!clients.has(client) || connectionOf(client).closing || connectionOf(client).roles !== roles || connectionOf(client).mode === "observe") return "read_only";
        const facts = sighting.facts();
        if (!facts.member || !facts.sameAttachment || !facts.sameClaim) return "not_attached";
        if (facts.held) return "attach_held";
        if (!facts.ready || !facts.samePty) return "input_not_ready";
        if (Date.now() - arrivedAt > INSERT_DEADLINE_MS) return "insert_timeout";
        return null;
      };
      const refuse = (code: string): void => result(false, code, code === "insert_timeout" ? "The text waited too long behind earlier input; nothing was typed"
        : code === "attach_held" ? ATTACH_HELD_MESSAGE : code === "read_only" ? "This connection may no longer type into the pane; nothing was typed"
        : "The pane's terminal changed before the text was typed; nothing was typed");
      await queueAs(client, message.pane_id, async () => {
        try {
          if (!seen.mirror) await settleAfterTyping(message.pane_id);
          // the look at the screen runs once the pane's write gate admitted the text, held until it is typed: a typing
          // lease's holder could bring up a password prompt meanwhile (apps/host/terminal/input-ledger.ts)
          await gated(message.pane_id, ovisWriter("composer", client.data.connectionId), async () => {
          let lost = standing();
          if (lost) { refuse(lost); return; }
          // the live screen, not a scrolled-up one: a password prompt takes no pasted text
          const screen = await paneRead({ paneId: message.pane_id, source: "detection", format: "text" }).catch(() => null);
          if (screen === null) { result(false, "pane_read_failed", "The pane's screen could not be read; nothing was typed"); return; }
          lost = standing();
          if (lost) { refuse(lost); return; }
          if (secretPrompt(screen.text, sighting.facts().cols) !== null) { result(false, "secret_prompt", "The terminal is asking for a password; nothing was typed"); return; }
          authorizeSocket(client);
          const allowed = () => mayType(client) && standing() === null && typingGuards.queuedTyping(sighting.facts());
          try {
            // one line, no line break and no escape (insertTextProblem): typed as it came, on an attach or a mirror
            sighting.markInput?.();
            await inputController.sendText(ovisWriter("composer", client.data.connectionId), message.pane_id, message.text, { guard: allowed });
            personTyped(message.pane_id);
          } catch (error) {
            if (error instanceof HerdrError && error.code === "cancelled") { refuse(standing() ?? "not_attached"); return; }
            throw error;
          }
          poke(message.pane_id);
          result(true);
          });
        } catch {
          result(false, "insert_failed", "The terminal did not confirm the text. Check it before inserting again.");
        }
      });
      return;
    },
  };

  return { serialize, laneBusy: (paneId: string) => paneQueues.has(paneId), settleAfterTyping, lastTyped, typedInto: (paneId: string): number => typedInto.get(paneId) ?? 0, personTyped, inputFrames };
}
