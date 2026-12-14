/** What the page showed at one moment: the current pane's rows, the selected tab and how many guessed cells it drew. */
export interface Shown {
  readonly at: number;
  readonly rows: readonly string[];
  readonly tab: string;
  readonly predicted: number;
  readonly renderer: string | null;
}

export interface SpeedProbe {
  /** `performance.now()` of the last keydown the page saw */
  keydownAt: number;
  /** each answered request that opened a tab: when it was sent and the pane and tab it made */
  readonly created: { at: number; pane: string; tab: string }[];
  reset(): void;
  /**
   * When the frame that first showed what `test` asks for, at or after `since`, had been produced: the start of the
   * animation frame after it. The frame's own script runs before it is drawn, so its start leaves the drawing out.
   */
  shown(test: (shown: Shown) => boolean, since: number, timeoutMs: number): Promise<number>;
  now(): Shown;
}

declare global {
  interface Window { __ovisBench: SpeedProbe }
}

/**
 * Runs in the page before the app loads. It records every frame the terminal draws (the app's own `ovis-ghostty-drew`
 * event) with the current pane's rows, so a measurement reads when a frame was drawn after the fact instead of racing
 * it, and it notes each tab the page opens. It changes nothing the app does.
 */
export function installSpeedProbe(): void {
  const frames: { shown: Shown; produced: Promise<number> }[] = [];
  const waiting = new Set<(shown: Shown) => void>();
  const nextFrame = (): Promise<number> => new Promise<number>((resolve) => requestAnimationFrame(() => resolve(performance.now())));
  const now = (): Shown => {
    const pane = document.querySelector(".pane-frame.is-current .pane-terminal");
    return {
      at: performance.now(),
      rows: [...(pane ?? document).querySelectorAll(".pane-frame.is-current .ghostty-row")].map((row) => row.textContent ?? ""),
      tab: document.querySelector('[role="tab"][aria-selected="true"]')?.getAttribute("data-tab-id") ?? "",
      predicted: pane?.querySelectorAll(".ghostty-predicted").length ?? 0,
      renderer: pane?.getAttribute("data-renderer-kind") ?? null,
    };
  };
  const tell = (shown: Shown): void => { for (const waiter of [...waiting]) waiter(shown); };
  // a pane kept alive under another tab is shown again without a new terminal frame: while something waits, every
  // animation frame is looked at too
  const watch = (): void => {
    if (waiting.size === 0) return;
    tell(now());
    requestAnimationFrame(watch);
  };
  const probe: SpeedProbe = {
    keydownAt: 0,
    created: [],
    reset() { frames.length = 0; probe.created.length = 0; },
    shown(test, since, timeoutMs) {
      const recorded = frames.find((frame) => frame.shown.at >= since && test(frame.shown));
      if (recorded) return recorded.produced;
      return new Promise<number>((resolve, reject) => {
        const waiter = (shown: Shown): void => {
          if (!test(shown)) return;
          waiting.delete(waiter);
          clearTimeout(limit);
          void nextFrame().then(resolve);
        };
        const limit = setTimeout(() => {
          waiting.delete(waiter);
          reject(new Error(`the page did not show it within ${timeoutMs} ms: ${JSON.stringify(now().rows.filter((row) => row.trim() !== "").slice(-3))}`));
        }, timeoutMs);
        waiting.add(waiter);
        requestAnimationFrame(watch);
      });
    },
    now,
  };
  window.__ovisBench = probe;
  window.addEventListener("keydown", () => { probe.keydownAt = performance.now(); }, true);
  document.addEventListener("ovis-ghostty-drew", () => {
    const shown = now();
    frames.push({ shown, produced: nextFrame() });
    tell(shown);
  }, true);
  window.fetch = new Proxy(window.fetch, {
    apply(target, self, args: Parameters<typeof fetch>) {
      const [input] = args;
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const at = performance.now();
      const answered = Reflect.apply(target, self, args) as Promise<Response>;
      if (url.includes("/api/tab/create")) {
        // the copy is taken before the app reads the answer, and a failed request is the app's to report
        void answered.then((response) => response.ok ? response.clone().json() as Promise<{ pane_id?: string; tab_id?: string }> : null)
          .then((made) => { if (made?.pane_id) probe.created.push({ at, pane: made.pane_id, tab: made.tab_id ?? "" }); })
          .catch(() => undefined);
      }
      return answered;
    },
  });
}
