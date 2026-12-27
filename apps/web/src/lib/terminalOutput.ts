import { terminalText } from "../../../../packages/protocol/terminal-zstd.ts";
import { modifyOtherKeysLevel } from "../../../../packages/terminal/keys.ts";
import { parseOsc52 } from "./osc52.ts";
import { reserveOsc52Copy, type Osc52Reservation } from "../../../../next/bridge/lib/osc52Clipboard.ts";
import { hasNativeClipboardWrite, writeOsc52Clipboard } from "../../../../next/bridge/lib/clipboard.ts";
import { createSecretScreen, throttledReads } from "../../../../packages/terminal/secretScreen.ts";
import { screenRows, terminalScreen } from "../../../../packages/terminal/terminalScreen.ts";
import type { TerminalMount, Disposable, OutputMode } from "./terminalMountContext.ts";

/**
 * Build-time constant: on only in the browser lane's demo build (lib/crashProbe.ts). Read it through
 * `typeof`: fixture bundles built with Bun.build (scripts/chat-history-fixture.tsx) do not define it.
 */
declare const __HERDR_TEST_HOOKS__: boolean;

/** a herdr-core stream's screen is read for a masked prompt at most this often (secretScreen.ts throttledReads) */
const PROMPT_READ_GAP_MS = 50;

/** A readiness change revokes queued frames as proof of the current screen. They still parse for masked prompts. */
export function createOutputRecovery(invalidateArrowModes: () => void) {
  let lifetime = 0;
  let pending: { pane: string; retainedReplay: boolean; rejoined: boolean } | null = null;
  const ready = (pane: string): void => {
    if (pending?.pane !== pane) return;
    invalidateArrowModes();
    pending = null;
    lifetime++;
  };
  return {
    get active() { return pending !== null; },
    get lifetime() { return lifetime; },
    current: (pane: string | null, frameLifetime: number) => frameLifetime === lifetime && (pending?.pane ?? null) !== pane,
    start(pane: string, reason: "output-recovering" | "input-ready") {
      invalidateArrowModes();
      pending = { pane, retainedReplay: reason === "output-recovering", rejoined: false };
      lifetime++;
    },
    ready,
    retire(pane: string | null) {
      if (pending?.pane === pane) pending.rejoined = true;
      else pending = null;
    },
    replay(pane: string) {
      if (pending?.pane !== pane) return;
      // The replay promised by output-recovering is the old screen. An unannounced replay on rejoin is current.
      if (pending.retainedReplay) pending.retainedReplay = false;
      else if (pending.rejoined) ready(pane);
    },
  };
}

/**
 * The pane's output on its way into the terminal, made inside the terminal mount's effect: frames written one at a time,
 * which frame is being parsed (a replay, a hidden tab's view, retired output), the program's OSC 52 copies and its queries,
 * and the masked prompt read from the screen.
 */
export function createTerminalOutput(m: TerminalMount) {
  const { host, term, invalidateArrowModes, recovery } = m;
  const { frameGateRef, heldRef, hyperlinksRef, mirroredRef, modifyOtherKeysRef, noteClipboard, observeRef, osc52AllowedRef, paneRef, presentedRef, retireOutputRef, secretRef, secretNowRef, setSecret, shownRef } = m.deps;
  let osc52: Disposable | null = null;
  let queryReplies: Disposable[] | null = null;
  let osc8: Disposable | null = null;
  let modifyOtherKeysSet: Disposable | null = null;
  let arrowModeWitnesses: Disposable[] | null = null;
  let modifyOtherKeysOff: Disposable | null = null;
  // Output reaches xterm one frame at a time, so the frame being parsed is known: a frame the
  // bridge marked `replay` (the screen from before this attach) is presentation history, and a
  // copy request in it was answered when it was new. The flag holds from the frame's write
  // until its callback; xterm's own parser state says whether a replayed OSC is still open.
  const outputFrames: ({ data: string | Uint8Array; replay: boolean; view?: boolean; done?: (() => void) | undefined; acknowledge?: (() => void) | undefined; mode?: OutputMode | undefined; seq: number } | (() => void) | undefined)[] = [];
  let outputHead = 0;
  let queuedGridActions = 0;
  let writingOutput = false;
  let parsingReplay = false;
  // a hidden tab's view parsed on its return (resume): what it drew is history, and a query in it
  // was answered when it was new, so xterm's replies to it never reach the pane (queryReplies below)
  let parsingView = false;
  let parsingCurrentPtyOutput = false;
  let parsingModeEpoch = 0;
  let parsingModePane: string | null = null;
  let parsingModeGeneration = -1;
  let parsingModeLifetime = -1;
  // Which output the frames belong to: a pane switch or reconnect starts new output, and the
  // frame xterm is parsing then is the old output's (`parsingOwner`), which copies nothing.
  let parsingOwner = 0;
  // A click handed to the program starts a clipboard write that its OSC 52 answer fills in
  // (osc52Clipboard.ts): Safari writes only within the click. One at a time, for that pane's output,
  // and only output that arrived after the click (`after`, a count of frames received) answers it.
  let framesReceived = 0;
  let parsingFrame = 0;
  // the frame an OSC still open at a frame's end began in: an answer starts after the click, not only ends after it
  let oscStartFrame: number | null = null;
  let copyReservation: { pane: string; owner: number; after: number; copy: Osc52Reservation } | null = null;
  const cancelCopy = (): void => {
    copyReservation?.copy.cancel();
    copyReservation = null;
  };
  const reserveCopy = (pane: string): void => {
    cancelCopy();
    const copy = reserveOsc52Copy();
    if (copy) copyReservation = { pane, owner: m.outputOwner, after: framesReceived, copy };
  };
  /** whether a click on the terminal now reaches a program that may copy for it */
  const mayReserveCopy = (): boolean => !hasNativeClipboardWrite() && osc52AllowedRef.current && !observeRef.current && !heldRef.current
    && !term.options.disableStdin && !terminalScreen(term).hasSelection();
  /** the reservation this live copy may fill: still waiting, same pane and output, output from after the click */
  const takeCopy = (origin: number): Osc52Reservation | null => {
    const held = copyReservation;
    // a copy that began before the click is not its answer, and leaves it waiting for that
    if (held && origin <= held.after) return null;
    copyReservation = null;
    if (held && held.copy.pending && held.pane === paneRef.current && held.owner === m.outputOwner
      && !observeRef.current && !terminalScreen(term).hasSelection()) return held.copy;
    held?.copy.cancel();
    return null;
  };
  // a replayed frame, or retired output, ended inside an OSC that may still dispatch as OSC 52 in a
  // later live write
  let replayOscOpen = false;
  const oscMayCopy = (): boolean => {
    const osc = term.oscStringState();
    return osc.open && (!osc.idComplete || osc.id === 52);
  };
  // where each output frame goes into the terminal: the browser scripts' probe counts here, whichever engine parses it
  let writeFrame = (data: string | Uint8Array, callback: () => void): void => term.write(data, callback);
  const writeNextOutput = (): void => {
    let frame = outputFrames[outputHead];
    while (typeof frame === "function") {
      outputFrames[outputHead++] = undefined;
      queuedGridActions--;
      if (!m.disposed) frame();
      frame = outputFrames[outputHead];
    }
    if (!frame || m.disposed) {
      if (outputHead > 0) { outputFrames.length = 0; outputHead = 0; }
      writingOutput = false;
      return;
    }
    outputFrames[outputHead++] = undefined;
    if (outputHead >= outputFrames.length) {
      outputFrames.length = 0;
      outputHead = 0;
    } else if (outputHead > 64 && outputHead * 2 >= outputFrames.length) {
      outputFrames.splice(0, outputHead);
      outputHead = 0;
    }
    writingOutput = true;
    parsingReplay = frame.replay;
    parsingView = frame.view === true;
    parsingFrame = frame.seq;
    const owner = parsingOwner = m.outputOwner;
    const mode = frame.mode;
    parsingCurrentPtyOutput = mode !== undefined && mode.pane === paneRef.current
      && mode.generation === m.outputGeneration && recovery.current(mode.pane, mode.lifetime);
    parsingModeEpoch = m.arrowModeEpoch;
    parsingModePane = mode?.pane ?? null;
    parsingModeGeneration = mode?.generation ?? -1;
    parsingModeLifetime = mode?.lifetime ?? -1;
    writeFrame(frame.data, () => {
      parsingReplay = false;
      parsingView = false;
      parsingCurrentPtyOutput = false;
      if (!m.disposed) {
        if (frame.replay || owner !== m.outputOwner) replayOscOpen = oscMayCopy();
        else if (replayOscOpen && !term.oscStringState().open) replayOscOpen = false;
        oscStartFrame = term.oscStringState().open ? (oscStartFrame ?? frame.seq) : null;
      }
      try {
        acknowledgeFrame(frame);
        frame.done?.();
      } finally {
        writeNextOutput();
      }
    });
  };
  const acknowledgeFrame = (frame: { acknowledge?: (() => void) | undefined }): void => {
    const acknowledge = frame.acknowledge;
    frame.acknowledge = undefined;
    acknowledge?.();
  };
  const onOutputGrid: TerminalMount["onOutputGrid"] = (kind, apply) => {
    if (writingOutput && (kind === "resize" || queuedGridActions > 0)) {
      outputFrames.push(apply);
      queuedGridActions++;
    } else apply();
  };
  const writeOutput = (data: string | Uint8Array, replay = false, done?: () => void, view = false, acknowledge?: () => void, mode?: OutputMode): void => {
    const frame = { data, replay, view, done, acknowledge, mode, seq: ++framesReceived };
    outputFrames.push(frame);
    if (!writingOutput) writeNextOutput();
  };
  // A pane switch resets the parser, and a reconnect replays afresh: frames still queued from
  // before are dropped unwritten (their connection or pane is gone, so they have no ACK to send),
  // and the one xterm is parsing finishes with no clipboard write. Its callback still runs, and
  // its own owner and generation checks keep it off the new output. An OSC the old output left
  // open in xterm is guarded as a replayed one: its callback decides for a frame still parsing.
  // the masked prompt the screen shows now, if any (lib/secretScreen.ts). An attached pane's cursor is the
  // program's; a mirrored pane's repaints carry none, and a pane not known to be attached is read the same way
  const secretScreen = createSecretScreen(term, () => mirroredRef.current === false, { now: () => performance.now(), inputs: (pane) => m.socket.inputCount(pane) });
  // what judges a typed key against the prompt (onData, the keys caught before an attach, typing lost with a
  // connection) runs promptReads.now() first
  const promptReads = throttledReads(PROMPT_READ_GAP_MS);
  // A watched pane's screen is read once each of its frames is parsed (watch-data below), and a key can come after
  // a frame drew a masked prompt but before that read, or take the pane back first, when the read no longer runs:
  // while a watched frame of this output is unread, whatever judges a key also asks whether the screen's text ends in
  // a masked prompt now (secretScreen.peek, which keeps nothing), so a password is never taken for text to hold. The
  // answer judges that key alone: kept nowhere, it cannot outlive the screen it was read from.
  const watchedPrompt = (pane: string | null): boolean => pane !== null && m.unreadWatched?.pane === pane && m.unreadWatched.owner === m.outputOwner && secretScreen.peek() !== null;
  // What the field shows: the prompt, and whether its answer is typed unchecked (HerdrSocket.typesSecret). That
  // changes when the bridge says what it takes, which can come after the prompt was drawn
  const showSecret = (pane: string, prompt: string | null): void => {
    const unchecked = prompt !== null && m.socket.typesSecret(prompt);
    setSecret((previous) => prompt === null ? null
      : previous?.pane === pane && previous.prompt === prompt && previous.unchecked === unchecked ? previous : { pane, prompt, unchecked });
  };
  const retireOutput = (): void => {
    m.outputOwner++;
    m.unreadWatched = null;
    m.unreadyRetainStretch = null;
    invalidateArrowModes();
    outputFrames.length = 0;
    outputHead = 0;
    queuedGridActions = 0;
    cancelCopy();
    recovery.retire(paneRef.current);
    frameGateRef.current.reset();
    if (!writingOutput) replayOscOpen = oscMayCopy();
  };
  // libghostty answers the program's questions itself: only in the live output of the pane shown, never in a replay,
  // a hidden tab's view or output of a pane this terminal left (their questions were answered when they were new)

  // OSC 52: the pane program asked the terminal to set the clipboard - the pty
  // cannot reach the browser clipboard by itself, so xterm hands us the sequence and
  // navigator.clipboard completes the hop (text only; queries are ignored).
  // On unless turned off in Settings -> Terminal -> Clipboard from a pane: vim, tmux and Claude Code
  // copy this way, but any process in the pane, an agent's tool calls included, can plant text the
  // user then pastes somewhere else.
  // Every query xterm answers while parsing (device attributes and status, DECRQM, window reports,
  // DECRQSS, color reports) is taken here while a view is parsed, so its answer is never typed into the pane.
  // OSC 8: a hyperlink this app cannot open (OmO's `omo-panel:` rows) is not drawn as one (#739)
  // modifyOtherKeys (CSI > 4 ; level m): xterm.js has no handler for it, so this one only
  // listens, and Ctrl+Enter is sent as the program asked (see onModifiedEnter)
  const modifyOtherKeys = (final: "m" | "n") => term.parser.registerCsiHandler({ prefix: ">", final }, (params) => {
    modifyOtherKeysRef.current = modifyOtherKeysLevel(modifyOtherKeysRef.current, final, params);
    return false;
  });

  // xterm's public mode flags start at defaults, which are not proof of the attached program's
  // current state. Witness only explicit DECCKM set/reset sequences in this current pty parse.
  const attach = (): void => {
    secretNowRef.current = () => { promptReads.now(); return secretRef.current ?? (watchedPrompt(paneRef.current) ? secretScreen.peek() : null); };
    retireOutputRef.current = retireOutput;
    term.replyGate = () => !parsingReplay && !parsingView && parsingOwner === m.outputOwner;
    if (typeof __HERDR_TEST_HOOKS__ === "boolean" && __HERDR_TEST_HOOKS__) {
      // browser scripts read the parse state and count the output frames written and in flight (never in a release
      // build): at the terminal's door, so the counts are the same whether xterm or libghostty parses the text
      let inFlight = 0;
      let peakInFlight = 0;
      let writes = 0;
      let written = "";
      // holdParsed(true) keeps the callbacks of frames parsed from now on until holdParsed(false): their text is on
      // screen while what runs once a frame is parsed (a watched pane's prompt read) has not run yet, as for a
      // frame still parsing on a slow device
      let heldCallbacks: (() => void)[] | null = null;
      const write = writeFrame;
      writeFrame = (data, callback) => {
        inFlight++;
        writes++;
        written = (written + (typeof data === "string" ? data : terminalText(data))).slice(-4096);
        peakInFlight = Math.max(peakInFlight, inFlight);
        write(data, () => { inFlight--; if (heldCallbacks !== null) heldCallbacks.push(callback); else callback(); });
      };
      Object.assign(host, { holdParsed: (hold: boolean) => {
        if (hold) { heldCallbacks ??= []; return; }
        const waiting = heldCallbacks ?? [];
        heldCallbacks = null;
        for (const callback of waiting) callback();
      } });
      Object.assign(host, { failTerminal: () => term.failForTest() });
      Object.assign(host, { outputProbe: () => ({ ...term.oscStringState(), parsingReplay, replayOscOpen, retired: writingOutput && parsingOwner !== m.outputOwner, queued: outputFrames.length - outputHead - queuedGridActions, inFlight, peakInFlight, writes, written, frameSettled: frameGateRef.current.current,
        history: ((rows) => ({ scrollback: term.options.scrollback ?? 0, length: rows.length, viewportY: rows.viewportY, baseY: rows.baseY }))(screenRows(term)),
        grid: { cols: term.cols, rows: term.rows } }) });
    }
    osc52 = term.parser.registerOscHandler(52, (payload) => {
      const replayed = parsingReplay || replayOscOpen;
      // OSCs do not nest: the replayed one the flag waited for ends here
      replayOscOpen = false;
      const origin = oscStartFrame ?? parsingFrame;
      oscStartFrame = null;
      // a recent tab watched off-screen draws its output but does not set the clipboard unseen
      if (!replayed && parsingOwner === m.outputOwner && osc52AllowedRef.current && presentedRef.current && shownRef.current) {
        const text = parseOsc52(payload);
        if (text !== null) {
          const pane = paneRef.current;
          const owner = m.outputOwner;
          const offer = (): void => {
            if (m.disposed || pane === null || paneRef.current !== pane || m.outputOwner !== owner || !presentedRef.current || !shownRef.current) return;
            if (m.deps.offerClipboardCopy) m.deps.offerClipboardCopy(pane, text);
            else noteClipboard("clipboard write blocked by the browser");
          };
          // a reserved write that fails is not tried again later: that would be a write outside the click
          const reserved = takeCopy(origin);
          const written = writeOsc52Clipboard(text, reserved);
          if (written === undefined) offer();
          else void written.then((copied) => {
            if (copied) noteClipboard("copied to clipboard");
            else offer();
          });
        }
      }
      return true;
    });
    queryReplies = [
      ...([{ final: "c" }, { prefix: ">", final: "c" }, { prefix: "=", final: "c" }, { final: "n" }, { prefix: "?", final: "n" },
        { intermediates: "$", final: "p" }, { prefix: "?", intermediates: "$", final: "p" }, { final: "t" }] as const)
        .map((id) => term.parser.registerCsiHandler(id, () => parsingView)),
      term.parser.registerDcsHandler({ intermediates: "$", final: "q" }, () => parsingView),
      ...[4, 10, 11, 12, 13, 14, 15, 16, 17, 19].map((id) => term.parser.registerOscHandler(id, (payload) => parsingView && payload.includes("?"))),
    ];
    osc8 = term.parser.registerOscHandler(8, (payload) => hyperlinksRef.current.handler(payload));
    modifyOtherKeysSet = modifyOtherKeys("m");
    arrowModeWitnesses = (["h", "l"] as const).map((final) => term.parser.registerCsiHandler({ prefix: "?", final }, (params) => {
      const setsCursorMode = params.some((param) => param === 1);
      if (setsCursorMode && parsingCurrentPtyOutput && parsingOwner === m.outputOwner && parsingModeEpoch === m.arrowModeEpoch
        && parsingModePane === paneRef.current && parsingModeGeneration === m.outputGeneration && recovery.current(parsingModePane, parsingModeLifetime)) {
        m.arrowModeEpoch++;
        parsingModeEpoch = m.arrowModeEpoch;
        m.arrowModeWitness = m.arrowModeEpoch;
      }
      return false;
    }));
    modifyOtherKeysOff = modifyOtherKeys("n");
  };
  const detach = (): void => {
    promptReads.cancel();
    outputFrames.length = 0;
    outputHead = 0;
    queuedGridActions = 0;
    parsingReplay = false;
    parsingCurrentPtyOutput = false;
    replayOscOpen = false;
    retireOutputRef.current = () => {};
    secretNowRef.current = () => secretRef.current;
    osc52?.dispose();
    cancelCopy();
    for (const handler of queryReplies ?? []) handler.dispose();
    for (const handler of arrowModeWitnesses ?? []) handler.dispose();
    osc8?.dispose();
    modifyOtherKeysSet?.dispose();
    modifyOtherKeysOff?.dispose();
  };
  return { attach, detach, secretScreen, promptReads, cancelCopy, reserveCopy, mayReserveCopy, onOutputGrid, writeOutput, watchedPrompt, showSecret, retireOutput };
}
