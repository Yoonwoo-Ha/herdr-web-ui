/** So long after a press the clipboard's place is taken. A browser lets a page do that only soon after one: Chrome for five seconds, Safari for two. */
const HELD_MS = 1_500, AGAIN_MS = 100;

/** Copies a text that is still to come; the browser holds the place for it. */
export type Write = (late: Promise<string>) => Promise<void>;
const ask: Write = async (late) => navigator.clipboard.write([new ClipboardItem({ "text/plain": late.then((text) => new Blob([text], { type: "text/plain" })) })]);
/** So many copies of this page wait for their text: Safari and Firefox give them up for the next one. */
let coming = 0;
function awaited(late: Promise<string>): Promise<string> {
  const came = (): void => { coming -= 1; };
  coming += 1;
  void late.then(came, came);
  return late;
}
export const write: Write = (late) => ask(awaited(late));

/** The place for what the mouse marks: letting go of its button counts as no press, however long it was held. */
export class Place {
  #waits: ReturnType<typeof setTimeout> | undefined;
  #given: { write: Write; leave: () => void } | null = null;
  #pressed = false;
  readonly #over = new AbortController();

  constructor(host: HTMLElement) {
    const { signal } = this.#over;
    host.addEventListener("mousedown", ({ button, isTrusted }) => { if (button === 0 && isTrusted) { this.#pressed = true; this.#hold(HELD_MS); } }, { capture: true, signal });
    // a copy with the keys in the midst of it takes the place, and is a press of its own
    host.addEventListener("copy", () => { if (this.#given) this.#hold(0); }, { capture: true, signal });
    // what was marked is copied first, and a second press may come before that
    window.addEventListener("mouseup", ({ button }) => {
      if (button !== 0) return;
      this.#pressed = false;
      clearTimeout(this.#waits);
      const given = this.#given;
      setTimeout(() => { if (this.#given === given) this.#given = null; given?.leave(); });
    }, { signal });
    window.addEventListener("blur", ({ target }) => { if (target === window) { this.#pressed = false; this.#leave(); } }, { signal });
  }
  close(): void { this.#over.abort(); this.#pressed = false; this.#leave(); }
  /** This press is already known to need a late copy: take the place before the browser's grace runs out. */
  now(): void { if (this.#pressed && !this.#given) this.#hold(0); }
  /** For the one copy that comes now; null where the button was held for no longer than any other, or the browser gives no place. */
  take(): Write | null {
    this.#pressed = false;
    clearTimeout(this.#waits);
    const given = this.#given;
    this.#given = null;
    return given && given.write;
  }

  #leave(): void {
    clearTimeout(this.#waits);
    this.#given?.leave();
    this.#given = null;
  }
  #hold(ms: number): void {
    this.#leave();
    this.#waits = setTimeout(() => {
      if (coming > 0) return this.#hold(AGAIN_MS);
      let give!: (late: Promise<string>) => void, leave!: () => void;
      const done = ask(new Promise((resolve, reject) => { give = resolve; leave = () => reject(new Error("nothing marked")); }));
      const given = this.#given = { write: (late: Promise<string>) => { give(awaited(late)); return done; }, leave };
      // refused at once: it is asked again, or copied another way, when there is something
      done.catch(() => { if (this.#given === given) this.#given = null; });
    }, ms);
  }
}
