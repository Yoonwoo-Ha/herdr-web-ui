/** bun scripts/pty-output-bench.ts [baseline demo directory built with scripts/demo-build.ts] */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "playwright-core";
import { OutputZstd } from "../apps/host/terminal/output-zstd.ts";
import panes from "../apps/web/site/demo/fixtures/panes.json";
import { demoIndexWithTransport, withDemoBrowser } from "./demo-browser.ts";
import { DEMO_PREFIX, serveDemo } from "./demo-server.ts";
import { installRenderFixture } from "./render-bench-page.ts";
import { startRendererTiming } from "./repo-diff-task-timing.ts";

function compressed(text: string) {
  assert.equal(Buffer.byteLength(text), text.length, "the benchmark splits ASCII by byte offset");
  const server = new OutputZstd();
  const frames = [];
  try {
    for (let i = 0; i < text.length; i += 40960) {
      const data = text.slice(i, i + 40960);
      const zstd = server.compressBase64(data);
      assert.ok(zstd !== undefined, "benchmark frame must produce a compressed payload");
      frames.push({ zstd, offset: i + data.length });
    }
    return { frames, bytes: text.length };
  } finally {
    server.close();
  }
}

const cases = {
  seq: compressed(Array.from({ length: 200000 }, (_, i) => `${i + 1}\r\n`).join("")),
  redraw: compressed(("\x1b[H" + "\x1b[32mstatus\x1b[0m " + "0123456789".repeat(5)).repeat(20000)),
  typing: { frames: [], bytes: 32 },
};
type Workload = keyof typeof cases;
declare global {
  interface Window { ptyCases: typeof cases }
}

async function prepare(page: Page): Promise<void> {
  await page.waitForFunction(() => window.renderBenchFixture?.ready());
  await page.locator(".pane-frame.is-current .ghostty-row").first().waitFor();
  await page.evaluate(async (payload) => {
    window.ptyCases = payload;
    await document.fonts.ready;
  }, cases);
}

async function sample(page: Page, workload: Workload, round: number) {
  const stop = await startRendererTiming(page);
  const timing = await page.evaluate(async ({ workload, round }) => {
    const { frames, bytes } = window.ptyCases[workload];
    const send = window.renderBenchFixture!.terminal;
    const marker = `end-${workload}-${round}!`;
    const host = document.querySelector(".pane-frame.is-current .pane-terminal") as HTMLElement & {
      outputProbe(): { writes: number; inFlight: number; queued: number };
    };
    const before = host.outputProbe().writes;
    const frame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    await frame();
    const start = performance.now();
    let last = start, longest = 0;
    const tick = async () => {
      await frame();
      const now = performance.now();
      longest = Math.max(longest, now - last);
      last = now;
      if (now - start > 10000) throw new Error(`Missing ${marker}: ${JSON.stringify(host.outputProbe())}`);
    };
    if (workload === "typing") {
      for (let i = 0; i < bytes; i++) {
        send("a");
        if (i % 4 === 3) await tick();
      }
    } else {
      for (const { zstd, offset } of frames) send("", { zstd, flow: { stream_id: marker, offset } });
    }
    send(`\r\n${marker}\r\n`);
    do { await tick(); } while (![...host.querySelectorAll(".ghostty-row")].some((row) => row.textContent?.includes(marker)));
    await tick();
    const { writes, inFlight, queued } = host.outputProbe();
    if (inFlight || queued || writes - before !== (frames.length || bytes) + 1) throw new Error("Wrong write count");
    return { longest, elapsed: last - start };
  }, { workload, round });
  const cpu = await stop();
  const rows = await page.locator(".pane-frame.is-current .ghostty-row").allTextContents();
  const expected = workload === "seq" ? "200000" : workload === "redraw" ? "status 0123456789" : "a".repeat(cases.typing.bytes);
  assert.ok(rows.some((row) => row.includes(expected)), `missing terminal output for ${workload}`);
  return { ...timing, cpu, perMB: workload === "typing" ? undefined : cpu * 1e6 / cases[workload].bytes };
}

const injection = {
  beforeTransport: "<script>window.__ovisDemoHoldTurn = true;</script>",
  afterTransport: `<script>(${installRenderFixture.toString()})({pane: "${panes.shell}"})</script>`,
};
const baseline = process.argv[2];
const profile = process.env["PTY_PROFILE"] === "1";
const rounds = profile ? 3 : 32;
async function run(pages: Page[]) {
  for (const page of pages) await prepare(page);
  for (const workload of Object.keys(cases) as Workload[]) {
    for (let round = -4; round < rounds; round++) {
      for (const page of round % 2 ? [...pages].reverse() : pages) {
        const side = page === pages.at(-1) ? "candidate" : "baseline";
        const result = profile && round >= 0
          ? await profiledSample(page, workload, round, side)
          : await sample(page, workload, round);
        if (round >= 0) console.log("SAMPLE", JSON.stringify({ side, workload, round, ...result }));
      }
    }
  }
}

async function profiledSample(page: Page, workload: Workload, round: number, side: string) {
  const cdp = await page.context().newCDPSession(page);
  try {
    await cdp.send("Profiler.enable");
    await cdp.send("Profiler.setSamplingInterval", { interval: 100 });
    await cdp.send("Profiler.start");
    const result = await sample(page, workload, round);
    const { profile } = await cdp.send("Profiler.stop");
    const hits = new Map<string, number>();
    for (const { callFrame, hitCount } of profile.nodes) {
      const name = callFrame.functionName.startsWith("wasm-function") || callFrame.url.startsWith("wasm:") ? "WASM" : callFrame.functionName;
      hits.set(name, (hits.get(name) ?? 0) + (hitCount ?? 0));
    }
    console.log("PROFILE", workload, side, JSON.stringify([...hits].sort((a, b) => b[1] - a[1]).slice(0, 30)));
    return result;
  } finally {
    await cdp.detach();
  }
}

await withDemoBrowser({ tempPrefix: "ovis-pty-", ...injection }, async (demo) => {
  const options = (base: string) => ({
    url: `${base}?pane=${encodeURIComponent(panes.shell)}&view=terminal&server=core`,
    settings: { language: "en", defaultView: "terminal", alertsOn: false }, checkErrors: true,
  });
  console.log(demo.browser.version());
  await demo.openPage(options(demo.baseUrl), async ({ page }) => {
    if (!baseline) return run([page]);
    const html = demoIndexWithTransport(readFileSync(join(baseline, "index.html"), "utf8"), injection);
    const server = serveDemo(baseline, {
      handle: (_request, url) => url.pathname === DEMO_PREFIX ? new Response(html, { headers: { "content-type": "text/html" } }) : null,
    });
    try {
      await demo.openPage(options(`http://127.0.0.1:${server.port}${DEMO_PREFIX}`), ({ page: old }) => run([old, page]));
    } finally {
      await server.stop(true);
    }
  });
});
