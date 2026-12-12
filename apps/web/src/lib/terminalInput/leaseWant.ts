/**
 * One terminal's want of its pane's typing lease (leaseDemand.ts), as the screen shows it:
 * - A key's echo is proven only by what that key must change: a line ended (Enter, Ctrl+C, any key not guessed as an
 *   edit) by a new prompt drawn from output received after the key, once the line editor stopped as many times as such
 *   keys are still outstanding (with two Enters in flight, the first one's prompt is not the second one's); an edit by
 *   the guessed line having nothing left awaiting its echo. Output that merely came after the key proves nothing: it may
 *   be an older key's echo, and so may output that arrived before the key but was parsed after it.
 * - A prompt asks for the lease ahead of its first key only if it is one this terminal saw the line editor echo at (a
 *   line confirmed there, on the same screen lifetime: bracketed paste going on alone does not show a program echoes),
 *   and only when it first shows: parsed, live (not a replay or a paint), in the view that has the keyboard's focus and
 *   is not scrolled back, on a screen open to guesses, with prediction on. A prompt that did not qualify then never asks
 *   later. Its hold belongs to that prompt: the first key there uses it up, and the next prompt, a composition or any
 *   other drop retires it, whether or not anything replaces it.
 */
import type { LeaseWant } from "./leaseDemand.ts";
import type { PredictLease, PredictScreen } from "./predict.ts";

const promptLeftOf = (screen: PredictScreen, at: { readonly x: number; readonly y: number }): string =>
  screen.row(at.y).slice(0, at.x).map((cell) => cell.text || " ").join("");

export class TerminalWant implements LeaseWant {
  /**
   * The latest key's echo still to show: an edit's, or the end of a line, with the receive number when the latest such key
   * went, how many are outstanding, and the line editor's stops when the first of them went.
   */
  private awaiting: { readonly line: true; readonly after: number; readonly count: number; readonly ends: number } | { readonly line: false } | null = null;
  /** the last prompt (lineEditorStarted) judged, by a frame or by a key typed at it */
  private promptSeen = 0;
  /** the prompt (lineEditorStarted) whose unused hold this terminal has, or null */
  private hold: number | null = null;
  /** the prompt a line was confirmed at, on the screen's lifetime then */
  private recognized: { readonly prompt: string; readonly lifetime: number } | null = null;
  private gone = false;

  constructor(private readonly screen: PredictScreen) {}

  eligible(of: object, prompt: boolean): boolean {
    const screen = this.screen;
    if (this.gone || screen.lease() !== of || screen.mode() === "off" || !screen.open()) return false;
    return !prompt || (this.hold !== null && this.hold === screen.lineEditorStarted() && screen.focused() && screen.lineEditor()
      && screen.cursor() !== null);
  }

  /**
   * A key went to the pane under `lease` (`line`: one that ends the line rather than editing it; `asks`: one that may ask
   * for the lease or renew it). It uses up the prompt's hold, and the wait for its echo follows it.
   */
  sent(lease: PredictLease, line: boolean, asks: boolean): void {
    this.hold = null;
    this.promptSeen = this.screen.lineEditorStarted();
    const prior = this.awaiting?.line === true ? this.awaiting : null;
    this.awaiting = line
      ? { line, after: this.screen.received(), count: (prior?.count ?? 0) + 1, ends: prior?.ends ?? this.screen.lineEditorEnds() }
      : { line };
    lease.typing(this, asks);
  }

  /** a guessed line was seen echoed at `prompt`: the line editor there echoes */
  confirmed(prompt: string): void {
    this.recognized = { prompt, lifetime: this.screen.lifetime() };
  }

  /** no line starts at the prompt shown now: its unused hold goes (the lease lets it go when it next looks) */
  retire(): void {
    this.hold = null;
  }

  /**
   * Each frame, once the guesses were judged: `settled` says the live guessed line has nothing awaiting its echo, `at` is
   * the cursor on the live view (null scrolled back), and a prompt counts only if drawn after `promptAfter`.
   */
  tend(lease: PredictLease, at: { readonly x: number; readonly y: number } | null, settled: boolean, promptAfter: number): void {
    const screen = this.screen;
    const awaiting = this.awaiting;
    if (awaiting !== null && (awaiting.line
      ? screen.lineEditorStarted() > awaiting.after && screen.lineEditorEnds() - awaiting.ends >= awaiting.count
      : settled)) {
      this.awaiting = null;
      lease.echoed(this);
    }
    const started = screen.lineEditorStarted();
    if (started !== this.promptSeen) {
      this.promptSeen = started;
      this.hold = null;
      if (started > promptAfter && screen.parsed() >= screen.received() && at !== null && this.knows(at)) {
        this.hold = started;
        if (this.eligible(lease, true)) {
          lease.prompted(this);
          return;
        }
        this.hold = null;
      }
    }
    lease.recheck();
  }

  /** another pane: nothing seen on this one counts there, and the prompt shown now is judged already */
  reset(): void {
    this.awaiting = null;
    this.recognized = null;
    this.hold = null;
    this.promptSeen = this.screen.lineEditorStarted();
  }

  /** the terminal goes: it wants nothing any more */
  dispose(): void {
    this.gone = true;
    this.screen.lease()?.recheck();
  }

  private knows(at: { readonly x: number; readonly y: number }): boolean {
    const recognized = this.recognized;
    return recognized !== null && recognized.lifetime === this.screen.lifetime() && promptLeftOf(this.screen, at) === recognized.prompt;
  }
}
