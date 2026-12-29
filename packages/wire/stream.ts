/** A PC says something on GET /v1/events every 3 seconds; one this quiet is gone, though nobody was told. */
const SILENT_MS = 8_000;
/**
 * One this quiet is asked once more, beside the stream there is: what it says may only wait behind a large file that comes
 * over the same connection. Whichever speaks first is read on. One that is off is asked so once in a while.
 */
const QUIET_MS = 5_000, BESIDE_MS = 60_000;
/** How much longer a bad network may take until the first word. */
const REACH_MS = 12_000;
/** So long an event may be: whoever sends more without an end is no PC. */
const MOST = 64 * 1024 * 1024;

interface Reader {
  /** It said something, if only that it is still there. */
  word?(): void;
  event(said: unknown): void;
  /** What follows comes from the one that was asked for last, `beside` the one before, which is over. */
  turned?(): void;
  /** It ended, with the answer that was given in its place or without one, and is soon begun again. */
  end(answer: Response | null): void;
}

/** GET /v1/events of a PC, read from its beginning and begun again whenever it ends or falls silent, until it is closed. */
export class Stream {
  #cut = (): void => {};
  /** When it last said something; 0 between two. */
  #heard = 0;
  /** From when on it may be asked beside its stream. */
  #beside = 0;
  #closed = false;
  #goOn = (): void => {};

  constructor(private readonly ask: (signal: AbortSignal, beside: boolean) => Promise<Response>, private readonly reader: Reader, private readonly retryMs = 2_000) { void this.#run(); }

  /** Begins it again at once, unless it spoke just now. `anew`: also then, as the net is another one, and what it spoke over may be dead. */
  wake(anew = false): void {
    if (!anew && Date.now() - this.#heard < SILENT_MS / 2) return;
    this.#beside = 0;
    this.#goOn();
    this.#cut();
  }

  /** Nothing is told any more. */
  close(): void {
    this.#closed = true;
    this.#goOn();
    this.#cut();
  }

  async #run(): Promise<void> {
    /** When it was last begun again without a wait. */
    let at = 0;
    while (!this.#closed) {
      // also a wake that ends the stream spares the wait after it
      const woken = new Promise<void>((resolve) => { this.#goOn = resolve; });
      let live = false;
      const answer = await this.#read(() => { live = true; });
      if (this.#closed) return;
      this.reader.end(answer);
      // one that was cut is mostly there again at once. A second one soon after waits, or a PC that ends each would be asked without a pause
      const now = Date.now(), atOnce = live && now - at > this.retryMs;
      if (atOnce) at = now;
      const retry = setTimeout(this.#goOn, atOnce ? 0 : this.retryMs);
      await woken;
      clearTimeout(retry);
    }
  }

  #read(live: () => void): Promise<Response | null> {
    const lines = new Set<AbortController>();
    let over!: (answer: Response | null) => void;
    const ended = new Promise<Response | null>((resolve) => { over = resolve; });
    /** The one that is read, and whether the PC let one in beside it. */
    let first: AbortController | undefined, isThere = false;
    const keep = (line?: AbortController): void => { for (const other of lines) if (other !== line) { lines.delete(other); other.abort(); } };
    const end = (answer: Response | null): void => {
      clearInterval(silence);
      keep();
      if (isThere) this.#beside = 0;
      this.#heard = 0;
      over(answer);
    };
    const spoke = (line: AbortController): void => {
      keep(line);
      this.#beside = 0;
      this.reader.word?.();
    };
    const listen = async (line: AbortController): Promise<Response | null> => {
      const answer = await this.ask(line.signal, line !== first);
      // a page in its place is no stream either
      if (!answer.ok || !answer.body || answer.headers.get("content-type")?.startsWith("text/html")) return answer;
      // its list may be long
      if (line !== first && lines.has(line)) {
        isThere = true;
        this.#heard = Date.now();
      }
      const reader = answer.body.getReader(), decoder = new TextDecoder();
      for (let text = ""; ;) {
        const { done, value } = await reader.read();
        // so long after the last word it would have been given up by now: the machine slept, and this was on its way before that
        if (done || !lines.has(line) || Date.now() - this.#heard > 2 * SILENT_MS) return null;
        this.#heard = Date.now();
        if (line === first) spoke(line);
        const parts = (text + decoder.decode(value, { stream: true })).split("\n\n");
        text = parts.pop()!;
        if (text.length > MOST) return null;
        for (const part of parts) if (part.startsWith("data: ")) {
          if (line !== first) {
            first = line;
            this.reader.turned?.();
            spoke(line);
          }
          live();
          this.reader.event(JSON.parse(part.slice("data: ".length)));
        }
      }
    };
    const begin = async (): Promise<void> => {
      const line = new AbortController();
      lines.add(line);
      first ??= line;
      const answer = await listen(line).catch((error: unknown) => { if (lines.has(line)) console.warn(error); return null; });
      line.abort();
      // another one may still speak, but not where the PC refused this one
      if (lines.delete(line) && (!lines.size || answer && line === first)) end(answer);
    };
    const silence = setInterval(() => {
      const quiet = Date.now() - this.#heard;
      if (quiet > SILENT_MS) end(null);
      else if (quiet > QUIET_MS && Date.now() > this.#beside) {
        this.#beside = Date.now() + BESIDE_MS;
        void begin();
      }
    }, 1_000);
    this.#heard = Date.now() + REACH_MS;
    this.#cut = () => { if (lines.size) end(null); };
    void begin();
    return ended;
  }
}
