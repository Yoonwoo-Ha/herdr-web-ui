// The render bench's page: N real terminals in a 16:9 grid, made with the app's own options (packages/terminal/index.ts) and
// fed through write() as the attach stream feeds them. It uses only the terminal's constructor, open, fit, write and
// onRender, so the same file measures the base revision too (render-bench.yml copies it there).
import { GhosttyTerminal } from "../../packages/terminal/ghostty/terminal.ts";

export interface StreamResult {
  readonly stride: number;
  readonly frames: number;
  readonly frameP95: number;
  readonly slowFramePct: number;
  readonly writes: number;
  readonly writesPct: number;
  readonly framesPct: number;
  /** from the last tick until every pane drew the end marker */
  readonly drainMs: number;
  readonly rendererKind: string;
}

declare global {
  interface Window {
    renderBench?: {
      setup(panes: number): Promise<void>;
      stream(seconds: number, stride: number): Promise<StreamResult>;
    };
  }
}

const TICK_MS = 16;
const terms: { host: HTMLElement; term: GhosttyTerminal }[] = [];
const frame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

function engineShows(term: GhosttyTerminal, marker: string): boolean {
  const rows = term.buffer.active;
  for (let y = rows.baseY; y < rows.baseY + term.rows; y++) if (rows.getLine(y)?.translateToString(true).includes(marker)) return true;
  return false;
}

// every pane's own drawn frame whose engine rows hold the marker: no DOM text is read
function allDrew(marker: string, deadlineMs: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const waiting = new Set(terms);
    const subscriptions = terms.map((pane) => pane.term.onRender(() => {
      if (!waiting.has(pane) || !engineShows(pane.term, marker)) return;
      waiting.delete(pane);
      if (waiting.size === 0) done();
    }));
    const timer = setTimeout(() => done(new Error(`${waiting.size}/${terms.length} panes never drew ${marker}`)), deadlineMs);
    function done(error?: Error): void {
      clearTimeout(timer);
      for (const subscription of subscriptions) subscription.dispose();
      if (error) reject(error); else void frame().then(() => resolve());
    }
  });
}

async function setup(panes: number): Promise<void> {
  const grid = document.getElementById("grid")!;
  const columns = Math.ceil(Math.sqrt((panes * 16) / 9));
  grid.style.gridTemplateColumns = `repeat(${columns}, 1fr)`;
  grid.style.gridTemplateRows = `repeat(${Math.ceil(panes / columns)}, 1fr)`;
  await document.fonts.ready;
  for (let i = 0; i < panes; i++) {
    const host = document.createElement("div");
    host.className = "pane-terminal";
    grid.append(host);
    const term = new GhosttyTerminal({
      cursorStyle: "block", cursorBlink: true, scrollback: 0, fontSize: 13,
      // as apps/web/client/terminal/settings.ts has it, without the client's own Latin and Korean faces, which this page has not
      fontFamily: '"Ovis Powerline", "Symbols Nerd Font Mono", ui-monospace, Menlo, Consolas, "Noto Sans Mono CJK KR", "D2Coding", monospace, "Malgun Gothic"',
      theme: {}, minimumContrastRatio: 4.5, macOptionClickForcesSelection: true,
    });
    term.open(host);
    term.fit();
    terms.push({ host, term });
  }
  const ready = allDrew("BENCH-READY", 30_000);
  for (const { term } of terms) term.write("\x1b[2J\x1b[HBENCH-READY\r\n");
  await ready;
}

// agent-like output for `seconds` worth of ticks: each pane gets three coloured lines (one with Hangul and a powerline
// glyph) on every stride-th tick, staggered. The window ends once every pane drew a last marker written after the last
// tick, so output a page parses or draws late is measured too, and a page that stops drawing fails. A page that makes
// the timer slip takes longer and its share of writes delivered on time drops; the rAF cadence says how smooth it stayed
async function stream(seconds: number, stride: number): Promise<StreamResult> {
  let tick = 0;
  let writes = 0;
  const line = (pane: number, k: number) =>
    `\x1b[3${(k % 7) + 1}m${String(k).padStart(6, "0")} pane ${pane} \x1b[1mok\x1b[22m build step ${k} \x1b[0m\r\n`
    + `\x1b[90m  └ 한글 출력 확인 ${k}\x1b[0m \x1b[44m\ue0b0\x1b[0m progress ${"#".repeat(k % 20)}\r\n`
    + `\x1b[32m  ✓\x1b[0m test case ${k} passed in ${(k * 7) % 97} ms\r\n`;
  // A pane can fall back to DOM during the stream. Each change gives the previous kind, and the host holds the last one.
  const kinds = new Set<string | null>();
  const remember = (changes: MutationRecord[]) => {
    for (const change of changes) kinds.add(change.oldValue);
  };
  const renderer = new MutationObserver(remember);
  for (const { host } of terms) renderer.observe(host, { attributeFilter: ["data-renderer-kind"], attributeOldValue: true });
  const stamps: number[] = [];
  let running = true;
  const onFrame = (at: number) => { stamps.push(at); if (running) requestAnimationFrame(onFrame); };
  requestAnimationFrame(onFrame);
  const ticks = Math.round((seconds * 1000) / TICK_MS);
  const started = performance.now();
  await new Promise<void>((resolve) => {
    const timer = setInterval(() => {
      tick++;
      for (const [i, { term }] of terms.entries()) {
        if ((tick + i) % stride !== 0) continue;
        term.write(line(i, tick));
        writes++;
      }
      if (tick < ticks) return;
      clearInterval(timer);
      resolve();
    }, TICK_MS);
  });
  const elapsed = performance.now() - started;
  const drawn = allDrew("BENCH-END", 30_000);
  for (const { term } of terms) term.write("\r\nBENCH-END\r\n");
  let drainMs: number;
  try {
    await drawn;
    drainMs = performance.now() - started - elapsed;
  } finally {
    running = false;
    remember(renderer.takeRecords());
    renderer.disconnect();
  }
  const gaps = stamps.slice(1).map((at, i) => at - stamps[i]!).sort((a, b) => a - b);
  for (const { host } of terms) kinds.add(host.getAttribute("data-renderer-kind"));
  const rendererKind = kinds.has(null) || kinds.has("") ? "unknown"
    : kinds.size > 1 ? "mixed" : kinds.values().next().value ?? "unknown";
  return {
    stride, writes, frames: gaps.length, drainMs,
    frameP95: gaps[Math.min(gaps.length - 1, Math.floor(0.95 * gaps.length))] ?? Number.NaN,
    slowFramePct: (100 * gaps.filter((gap) => gap > 20).length) / Math.max(1, gaps.length),
    writesPct: (100 * writes) / ((elapsed / TICK_MS) * terms.length / stride),
    framesPct: (100 * gaps.length) / (((elapsed + drainMs) / 1000) * 60),
    rendererKind,
  };
}

window.renderBench = { setup, stream };
