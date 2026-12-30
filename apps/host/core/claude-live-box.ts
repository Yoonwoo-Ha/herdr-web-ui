import { isAgentAtRest } from "../../../packages/protocol/agent-status.ts";
import type { HerdrPane } from "../../../packages/protocol/protocol.ts";
import { displayWidth, firstGraphemeWidth, secretPrompt } from "../../../packages/protocol/secret-prompt.ts";
import { CLAUDE_FOLDED_DRAFT_MESSAGE } from "../../../packages/protocol/submit-outcome.ts";
import { withCheck } from "../herdr/channel.ts";
import { HerdrError, paneRead, paneScrollInfo } from "../herdr/client.ts";
import { claudeGeneration, claudeWriteTarget, localClaude } from "../agents/claude/claude-selection.ts";
import { type Writer, inputController } from "../terminal/input-ledger.ts";
import type { PasteWatch } from "./paste-watch.ts";
import { capabilities } from "../runtime/capabilities.ts";
import { claudeProcesses } from "../agents/claude/transcript-claude.ts";
import { paneProcessRoots } from "../panes/transcript-paths.ts";
import { claudeForegroundWaiting, claudeRestoredPaste } from "../agents/claude/claude-store.ts";
import { claudeBoxRows, claudeClearableDraft, claudeDraftRows, claudeReaderPast, claudeReaderPrompt, claudeInputBoxContent, claudeInputDraft, foldedPlaceholder, claudeInputEmpty, claudeFoldedPasteMatches, claudePasteCut, claudePasteMatches, claudeRestoredDraft, claudeRewindOpen, claudeSendAnywayBox, historyEndShowsLive, sameAnsiBottom, samePlainBottom, viewportShowsLive } from "../agents/claude/claude-input.ts";
import { heldCandidate, lastChatSubmitted } from "../panes/command-sends.ts";
import { parseInteractivePrompt } from "../panes/prompt-read.ts";
import { registry } from "../dialogs/registry.ts";
import { CLAUDE_REWIND_OPEN_MESSAGE } from "../dialogs/claude.ts";
import type { PendingIdentity } from "../panes/pending-input.ts";
import { claudeBox, claudeBoxHolds, claudeBoxWords, claudeTallRead, type ClaudeInput } from "./claude-box.ts";
import { type ClaudeBox, claudeCheckSays, type ClaudeInputLook, claudeLookSays, type ClaudeRedraw, RedrawWait } from "./claude-redraw.ts";
import { withFinalConfirm } from "./target-guard.ts";
import { maskedPrompt } from "./masked-prompt.ts";

const CLAUDE_INPUT_DRAFT_MESSAGE = "Claude Code's input box is not empty (a draft, bash mode, or a box that could not be read); send or clear it in the terminal, then send this message";

export const claudeRefusalMessage = (live: string): string => {
  const content = claudeInputBoxContent(live);
  return content !== null && foldedPlaceholder(content, true) ? CLAUDE_FOLDED_DRAFT_MESSAGE : CLAUDE_INPUT_DRAFT_MESSAGE;
};

export class InputDraftError extends HerdrError {
  readonly draft: string | null;
  constructor(draft: string | null, readonly identity?: PendingIdentity, readonly box: string | null = null, message = CLAUDE_INPUT_DRAFT_MESSAGE) {
    super("input_draft", message);
    withCheck(this, "input-draft");
    this.draft = draft;
  }
}

export class ClaudeBoxMovedError extends InputDraftError {}

const RESTORED_CLEAR_GAP_MS = 200;

const RESTORED_CLEAR_SETTLE_MS = 300;

const RESTORED_CLEAR_RESERVE_MS = 2_000;

/**
 * hc's terminal.read joins soft wraps, but the ANSI paint keeps physical rows. A fresh
 * Claude often still shows a launch command wider than the pane. Account for extra
 * rows only above the box, at the full rule width, preserving every word and hard break.
 */
function hcWrappedAboveClaudeBox(colors: string, live: string, boxRows: number | null): boolean {
  if (boxRows === null || !samePlainBottom(colors, live, boxRows)) return false;
  const rows = (screen: string) => Bun.stripANSI(screen).trimEnd().split(/\r?\n/).map(row => row.trimEnd());
  const plain = rows(live), painted = rows(colors);
  if (painted.length <= plain.length) return false;
  const width = displayWidth(plain.at(-boxRows)!);
  const start = painted.length - boxRows;
  let at = 0;
  for (const line of plain.slice(0, -boxRows)) {
    let offset = 0;
    for (;;) {
      if (at >= start) return false;
      const row = painted[at++]!;
      if (!line.startsWith(row, offset)) return false;
      offset += row.length;
      if (offset === line.length) break;
      // The paint trims trailing spaces. Restore only spaces present in the joined line
      // up to the margin. A two-column grapheme wraps with one column still free.
      let left = width - displayWidth(row);
      while (left > 0 && line[offset] === " ") { offset++; left--; }
      if (left !== 0 && !(left === 1 && firstGraphemeWidth(line.slice(offset)) === 2)) return false;
    }
  }
  return at === start;
}

/**
 * herdr reports Claude Code idle with its rewind dialog up, which shows no input box: on a Summarize row the message
 * and its Enter would go to the add-context field and summarize the conversation. Any other dialog Claude draws in the
 * box's place (`/model`'s list, `/add-dir`'s confirmation, an approval or a question no reader made out) is told by
 * Claude's own PID record, which says what it waits on: nothing is typed into it either, by the first read or the last.
 * `reads` collects each plain read, also of a box that moved and is thrown for.
 */
export async function claudeBoxReads(paneId: string, reads: string[] = []): Promise<[string, string | null]> {
  const before = await claudePlainRead(paneId, reads);
  if (!claudeInputDraft(before, null)) return [before, null];
  const scrollBefore = await paneScrollInfo(paneId);
  // a viewport scrolled into the history (any client's scroll is every client's) shows no live box:
  // the history's last rows do, colors included, so Claude's grey suggestion is still told from a draft
  if (scrollBefore !== null && scrollBefore.offset_from_bottom > 0) {
    const recent = async (): Promise<string> => (await paneRead({ paneId, source: "recent", format: "ansi", lines: scrollBefore.viewport_rows })).text;
    const colors = await recent();
    const live = await claudePlainRead(paneId, reads);
    // read again last, after the live screen: equal words do not prove equal colors (a suggestion
    // accepted with Tab keeps its words), so any change across the reads refuses as a draft does.
    const colorsAfter = await recent();
    if (historyEndShowsLive(colors, colorsAfter, [before, live])) return [live, colors];
    if (claudeRewindOpen(Bun.stripANSI(colorsAfter))) throw new HerdrError("rewind_dialog_open", CLAUDE_REWIND_OPEN_MESSAGE);
    throw new ClaudeBoxMovedError(null, undefined, claudeSendAnywayBox(live), claudeRefusalMessage(live));
  }
  const colors = (await paneRead({ paneId, source: "visible", format: "ansi" })).text;
  const scrollAfter = await paneScrollInfo(paneId);
  const live = await claudePlainRead(paneId, reads);
  if (viewportShowsLive(scrollBefore, scrollAfter, colors, before, live)) return [live, colors];
  // the colored and the plain reads lay out the rows above the box apart (#4321): its colors count from its top rule
  // down, and only if a colored read taken last, after the live one, is the same, colors included: a suggestion
  // accepted with Tab keeps its words and changes only its colors
  const boxRows = claudeBoxRows(live);
  if (!viewportShowsLive(scrollBefore, scrollAfter, colors, before, live, boxRows)
    && !(scrollBefore === null && scrollAfter === null && capabilities().attach === "hc"
      && samePlainBottom(before, live, boxRows) && hcWrappedAboveClaudeBox(colors, live, boxRows))) return [live, null];
  const colorsAfter = (await paneRead({ paneId, source: "visible", format: "ansi" })).text;
  return [live, sameAnsiBottom(colorsAfter, colors, boxRows) ? colors : null];
}

/**
 * One plain read of Claude's live screen, added to `reads` when it shows anything new. Throws while the rewind dialog, or
 * a dialog Claude's own record names, stands in the box's place.
 */
async function claudePlainRead(paneId: string, reads: string[]): Promise<string> {
  const screen = (await paneRead({ paneId, source: "detection", format: "text" })).text;
  if (screen === reads.at(-1)) return screen;
  reads.push(screen);
  if (claudeRewindOpen(screen)) throw new HerdrError("rewind_dialog_open", CLAUDE_REWIND_OPEN_MESSAGE);
  await refuseClaudeDialog(paneId, screen);
  return screen;
}

/**
 * Refuses a send to a screen that shows no Claude input box while Claude's PID record says it waits on a dialog. A
 * lookup that fails says nothing: the send goes on as it did without this check, and no write was tried. herdr's
 * detection read of a short pane reaches up into the history above the live screen (herdr 0.9.5): a box drawn there,
 * not within the viewport's rows from the bottom, is an older one, and the record is read.
 */
async function refuseClaudeDialog(paneId: string, screen: string): Promise<void> {
  const waiting = await claudeDialogOver(paneId, screen);
  if (waiting !== null) throw new ClaudeDialogRefusal(`Claude Code is waiting in the terminal (${waiting}); answer or close it there, then send`);
}

/** What Claude's PID record says it waits on while `screen` shows no input box. Null: a box, no such word, or no record. */
async function claudeDialogOver(paneId: string, screen: string): Promise<string | null> {
  if (await claudeBoxLive(paneId, screen)) return null;
  return claudeProcesses(paneId).then((processes) => claudeForegroundWaiting(processes), () => null);
}

/**
 * Whether Claude's screen now shows a dialog a send would be refused for (ClaudeDialogRefusal). herdr calls the one a new
 * Claude opens with, as its offer to make auto mode the default, idle. A screen that cannot be read shows none.
 */
export async function claudeDialogOpen(paneId: string): Promise<boolean> {
  const screen = await paneRead({ paneId, source: "detection", format: "text" }).catch(() => null);
  return screen !== null && await claudeDialogOver(paneId, screen.text) !== null;
}

/** Whether `screen` shows Claude's input box within the viewport's rows from the bottom (refuseClaudeDialog). */
async function claudeBoxLive(paneId: string, screen: string): Promise<boolean> {
  if (claudeInputBoxContent(screen) === null) return false;
  const rows = (await paneScrollInfo(paneId).catch(() => null))?.viewport_rows;
  // claudeBoxRows counts to the last row with text: the blank rows under it are on the live screen too
  const lines = Bun.stripANSI(screen).split(/\r?\n/);
  let blank = 0;
  while (blank < lines.length && lines[lines.length - 1 - blank]!.trim() === "") blank++;
  return rows === undefined || (claudeBoxRows(screen) ?? 0) + blank <= rows;
}

/**
 * Whether the dialog a send was refused for (ClaudeDialogRefusal) has closed: Claude draws its input box at the live
 * bottom again, where the dialog was, and a send goes on whatever the PID record says. A record that names no dialog is
 * no proof: one that cannot be read says so too. Rejects when the screen cannot be read.
 */
export async function claudeDialogClosed(paneId: string): Promise<boolean> {
  return claudeBoxLive(paneId, (await paneRead({ paneId, source: "detection", format: "text" })).text);
}

/**
 * `agent_blocked` for a dialog Claude's PID record names (refuseClaudeDialog). herdr reports Claude at rest under it and
 * says nothing when it closes, so a queued message refused for it is tried again once the dialog has closed.
 */
export class ClaudeDialogRefusal extends HerdrError {
  constructor(message: string) { super("agent_blocked", message); }
}

/** How often a queued message refused for a Claude dialog reads the screen again. */
export const CLAUDE_DIALOG_POLL_MS = 2_000;
/** How long that message reads it before it is left to the pane's next status event. */
export const CLAUDE_DIALOG_WAIT_MS = 10 * 60_000;

export const CLEAR_BLOCKED_MESSAGE = "The terminal is waiting for an answer; its draft was not cleared";

/** Refuses a clear over what `screen` asks in the terminal: a masked prompt, or a card of Claude's. */
export function refuseClearOverCard(paneId: string, screen: string, cols?: number): void {
  if (secretPrompt(screen, cols) !== null || parseInteractivePrompt("claude", screen, null, true, [], heldCandidate(paneId)) !== null || registry.waits("claude", screen)) {
    throw new HerdrError("agent_blocked", CLEAR_BLOCKED_MESSAGE);
  }
}

/** The guard or the last look at the box refused a key: `cancelled` says that it never went, on either runtime. */
export const keyRefused = (error: unknown): boolean => error instanceof HerdrError && error.code === "cancelled";

/**
 * Claude puts the chat's last message back as typed text when the send right after it is cancelled.
 * Two Esc presses empty that copy; Ctrl+C would arm "press Ctrl-C again to exit".
 * An `automatic` send (a queued message, whether the drain or its own request types it) refuses over that copy too: the user stopped
 * that send, and the composer gets it back only from its next prompt read, seconds after the drain.
 * `authorize` throws once the sender may no longer send: it is asked before each Esc, and again
 * right before herdr is written to. A send with less than RESTORED_CLEAR_RESERVE_MS left before its
 * `deadline` clears nothing: it would erase the copy, then time out without sending. The Esc presses are `writer`'s, the
 * send's own (a queued message's pending writer, a composer send's connection).
 */
export async function freeClaudeBox(writer: Writer, paneId: string, working: boolean, authorize: () => void, deadline: number, automatic = false, sent = lastChatSubmitted(paneId),
  target = localClaude("claude") ? claudeWriteTarget(paneId, claudeGeneration(paneId)) : undefined, withheld = false): Promise<void> {
  let refused: unknown;
  const allowed = (): boolean => { try { authorize(); return target?.current() !== false; } catch (error) { refused = error; return false; } };
  const writerRefusal = () => writer.kind === "ovis" ? writer.targetGuard?.refusal?.() : undefined;
  /** After a refused key: throws what is there now, unless the box is empty all the same, as after an Esc pressed there right before ours. */
  const unlessEmpty = async (error: unknown): Promise<void> => {
    const known = refused ?? writerRefusal();
    if (known !== undefined || !keyRefused(error)) throw known ?? error;
    if (target?.selected() === false) throw withCheck(new HerdrError("pending_target_changed", "Claude's conversation changed. Continue in the terminal."), "claude-selection-changed");
    const now = await claudeBoxReads(paneId);
    refuseClearOverCard(paneId, now[0]);
    // a message to take back may have been sent there instead: that is not said to be taken back
    if (!withheld && claudeInputEmpty(...now)) return;
    throw new InputDraftError(claudeClearableDraft(...now), undefined, claudeSendAnywayBox(now[0]), claudeRefusalMessage(now[0]));
  };
  let [live, colors] = await claudeBoxReads(paneId);
  // A working Claude still shows the chat's last message for a moment after its Enter, and can put its own grey words there
  // between the two reads, which then prove nothing. Only those are looked at again: a known draft is refused at once.
  if (working) await new RedrawWait().passes(async () => {
    const left = sent !== null && (claudePasteMatches(live, sent) || claudeFoldedPasteMatches(live, sent));
    if (!claudeInputDraft(live, colors) || !(left || (colors === null && claudeBox(live, null, undefined) === "words"))) return "ready";
    [live, colors] = await claudeBoxReads(paneId);
    return "redrawing";
  }, () => allowed() && Date.now() < deadline);
  if (refused !== undefined) throw refused;
  if (!claudeInputDraft(live, colors)) return;
  const box = claudeDraftRows(live);
  const typed = claudeRestoredDraft(live, colors, sent, true) !== null;
  if (box === null || working || automatic || (!typed && (withheld || !await restoredPaste(paneId, live, sent)))) {
    throw new InputDraftError(claudeClearableDraft(live, colors), undefined, claudeSendAnywayBox(live), claudeRefusalMessage(live));
  }
  const confirm = target ? () => target.confirm(() => claudeInputReady(paneId, undefined, { restored: box })).catch(() => false) : undefined;
  // Claude's records were read meanwhile: the box they were checked for must still be the one the Esc presses clear
  if (!typed) {
    const [now] = await claudeBoxReads(paneId);
    if (claudeDraftRows(now) !== box) throw new InputDraftError(null, undefined, claudeSendAnywayBox(now), claudeRefusalMessage(now));
  }
  if (deadline - Date.now() < RESTORED_CLEAR_RESERVE_MS) throw new HerdrError("submit_timeout", "Too little time was left to clear Claude Code's input box and send; nothing was typed");
  // the read proved the box holds the copy: a lone Esc on an EMPTY box would open Claude's
  // rewind dialog instead
  const esc = withFinalConfirm(writer, confirm);
  // hc holds a key sent by name until nobody has typed for 3 s, and this look is long past by then: there it goes at once.
  // Not as the person's typing: hc would hold a command or a named key right after it for those 3 s too
  const way = capabilities().attach === "hc" ? { automatic: true, direct: true } : {};
  /** False: refused over a box that is empty by now. */
  const press = async (): Promise<boolean> => {
    authorize();
    try { await inputController.sendKeys(esc.writer, paneId, ["esc"], { guard: allowed, confirm: esc.confirm, ...way }); } catch (error) { await unlessEmpty(error); return false; }
    return true;
  };
  if (!await press()) return;
  // fixed wait: Claude Code takes the second Esc only after a gap
  await Bun.sleep(RESTORED_CLEAR_GAP_MS);
  if (!await press()) return;
  // fixed wait: the box redraws after the two Esc presses before it reads empty
  await Bun.sleep(RESTORED_CLEAR_SETTLE_MS);
  if (claudeInputDraft(...await claudeBoxReads(paneId))) throw new HerdrError("input_draft", CLAUDE_INPUT_DRAFT_MESSAGE);
}

/** Whether the screen alone shows Claude's live prompt: its box, or the prompt of a Claude without one, with nothing behind it. */
async function visibleClaudePrompt(paneId: string, screen: string): Promise<boolean> {
  return (claudeReaderPrompt(screen) === "❯" || (claudeInputBoxContent(screen)?.startsWith("❯") === true && await claudeBoxLive(paneId, screen)))
    && (await paneRead({ paneId, source: "detection", format: "text" })).text === screen;
}

export const claudeNotReady = (): HerdrError => new HerdrError("agent_not_ready", "Wait for Claude to finish starting before sending.");

export async function claudeInputFault(pane: HerdrPane): Promise<HerdrError | undefined> {
  if (pane.agent_status === "blocked") return new HerdrError("agent_blocked", "Claude is waiting for an answer in the terminal.");
  if (pane.agent_status === "working" || isAgentAtRest(pane.agent_status)) return undefined;
  // Claude 2.1.284 and 2.1.286 can leave hc at unknown even after drawing their input box.
  if (pane.agent_status === "unknown" && capabilities().agents === "reported") {
    const screen = (await paneRead({ paneId: pane.pane_id, source: "detection", format: "text" })).text;
    if (await visibleClaudePrompt(pane.pane_id, screen)) return undefined;
  }
  return claudeNotReady();
}

export async function claudeInputReady(paneId: string, cols: number | undefined, expected?: ClaudeInput): Promise<boolean> {
  return (await claudeInputLook(paneId, cols, expected)).says === "ready";
}

/**
 * The two halves of withFinalConfirm for a queued message's paste (`pasted` null) and its Enter, each of which waits for
 * Claude to finish drawing while `still` lets it. `refusedAt` names a write they refused, for the log.
 */
export function claudePasteDrawn(target: ReturnType<typeof claudeWriteTarget>, redraw: ClaudeRedraw, paneId: string, cols: () => number | undefined, pasted: string | null, still: () => boolean, watch: PasteWatch) {
  let look: ClaudeInputLook | "target" = "target";
  return {
    refusedAt: (): string => `claude-${pasted === null ? "paste" : "enter"}-${look === "ready" ? "target" : look}`,
    confirm: (): Promise<boolean> => {
      look = "target";
      if (pasted === null) watch.start();
      return target.confirm(async () => {
        look = "refused";
        look = (await claudeInputLook(paneId, cols(), pasted === null ? undefined : { pasted, watch }, false, redraw)).says;
        return look === "ready";
      }).catch(() => false);
    },
    ask: (whole: () => Promise<boolean>): Promise<boolean> =>
      redraw.passes(async () => claudeCheckSays(await whole(), look === "target" ? "refused" : look, target.rewritten()), still),
  };
}

/**
 * One look at Claude's box: reads the screen, tells what each read shows and leaves the answer to claudeLookSays. `redraw`
 * is the send's own, which looks again after a redraw. `needsBox`: only a `❯` box on the live screen, or the empty
 * prompt of a Claude without one, can take the paste. `box` is what the last read showed. Throws for a dialog or the
 * rewind list (claudePlainRead).
 */
export async function claudeInputLook(paneId: string, cols: number | undefined, expected?: ClaudeInput, needsBox = false, redraw?: ClaudeRedraw): Promise<{ says: ClaudeInputLook; box: ClaudeBox }> {
  const reads: string[] = [];
  const [live, colors] = await claudeBoxReads(paneId, reads).catch((error: unknown): [null, null] => {
    if (redraw && error instanceof ClaudeBoxMovedError) return [null, null];
    throw error;
  });
  const own = expected && "pasted" in expected && !expected.over ? expected : undefined;
  const tall = live !== null && own?.watch ? await claudeTallRead(paneId, live, own.pasted, own.watch) : undefined;
  const screen = await claudePlainRead(paneId, reads);
  // the colours were read with `live`, and say nothing about a read that shows another box
  const asLive = (read: string): boolean => live !== null && samePlainBottom(live, read, claudeBoxRows(read));
  const prompt = claudeReaderPrompt(screen);
  const settled = asLive(screen) && claudeBoxWords(screen) !== "" && (!needsBox
    || (((expected ? prompt !== null : prompt === "❯") || !!tall || await claudeBoxLive(paneId, screen)) && await claudePlainRead(paneId, reads) === screen));

  const pasted = expected && "pasted" in expected ? expected.pasted : undefined;
  const shown = reads.map((read) => {
    const its = asLive(read) ? colors : null;
    const words = (own && claudePasteCut(read, own.pasted)?.words) ?? claudeBoxWords(read, redraw?.past);
    // a prompt without a box is read without its colours
    const unknown = its === null && (claudeInputDraft(read, null) || (words !== "❯" && claudeReaderPrompt(read) !== null));
    return { words, typed: unknown ? null : claudeInputDraft(read, its), box: maskedPrompt(read, cols) ? "waits" as const : claudeBox(read, its, pasted) };
  });
  const last = shown.at(-1)!;
  if (pasted !== undefined) for (const { words, typed } of shown) redraw?.shows(words, typed);
  const says = claudeLookSays({
    at: pasted === undefined ? "paste" : "Enter",
    over: expected !== undefined && (!("pasted" in expected) || !!expected.over),
    reads: shown.map(({ box }) => box),
    settled,
    typed: last.typed,
    holds: expected !== undefined && claudeBoxHolds(screen, colors, expected, redraw, tall),
    again: redraw?.waited === true,
  });
  if (redraw && !expected && says === "ready") {
    redraw.untyped(last.words);
    redraw.past = claudeReaderPast(screen);
  }
  return { says, box: last.box };
}

/** The chat's own last message, which Claude put back folded into one paste placeholder, by Claude's own records (#3563). */
async function restoredPaste(paneId: string, live: string, sent: string | null): Promise<boolean> {
  const box = claudeInputBoxContent(live);
  if (sent === null || box === null || !foldedPlaceholder(box, true)) return false;
  return claudeRestoredPaste((await paneProcessRoots(paneId, "claude")).processes?.foreground_processes ?? [], box, sent);
}
