import { afterEach, beforeEach, describe, expect, it, jest, mock, spyOn } from "bun:test";
import { chromium, type Browser } from "playwright-core";
import { appContext } from "./app-context.ts";
import { chromePath } from "./chrome-path.ts";
import { LOOK_LIMITS, StillWatch, watchLaunches, type LookLimits } from "./still-page.ts";

afterEach(() => { jest.useRealTimers(); mock.restore(); });

describe("a script's calls", () => {
  let now = 0;
  let said: string[];
  let looks: number;
  let watch: StillWatch;
  let pages: unknown[];
  const browser = { contexts: () => [{ pages: () => pages }] } as unknown as Browser;
  const call = (name: string, tookMs: number, end = "succeeded"): void => {
    watch.log("api", "info", `=> ${name} started`);
    now += tookMs;
    watch.log("api", "info", `<= ${name} ${end}`);
  };
  beforeEach(() => {
    now = 0; said = []; looks = 0;
    spyOn(performance, "now").mockImplementation(() => now);
    watch = new StillWatch(async () => { looks++; }, (line) => { said.push(line); });
    pages = [{}];
    watch.browsers.add(browser);
  });

  it("are left alone while one starts or ends within a minute, however long the script takes", async () => {
    for (let step = 0; step < 20; step++) { call("click", 45_000); await watch.check(); now += 14_000; await watch.check(); }
    expect([said, looks]).toEqual([[], 0]);
  });

  it("are told once when none has moved for a minute, with the one under way, and again at the next stand", async () => {
    call("goto", 1_000);
    watch.log("api", "info", "=> press started");
    for (const wait of [59_000, 1_000, 15_000, 300_000]) { now += wait; await watch.check(); }
    expect(said).toEqual(["no call of the script started or ended for 60 s; under way: press for 60 s"]);
    watch.log("api", "info", "<= press succeeded");
    now += 61_000;
    await watch.check();
    expect(said.slice(1)).toEqual(["no call of the script started or ended for 61 s; under way: none"]);
    expect(looks).toBe(2);
  });

  it("have the pages asked before they close only when the last one ran out of time", async () => {
    call("click", 10, "failed"); await watch.beforeClose();
    call("waitFor", 10_000, "failed"); call("screenshot", 200); await watch.beforeClose();
    call("waitFor", 10_000, "failed"); pages = []; await watch.beforeClose(); pages = [{}];
    expect(said).toEqual([]);
    call("waitFor", 10_000, "failed"); await watch.beforeClose(); await watch.beforeClose();
    expect(said).toEqual(["waitFor failed after 10 s, and the script closes its pages"]);
  });

  it("wait no longer than 20 s for a look, and print nothing it finds later", async () => {
    let sayLate: (line: string) => void = () => undefined;
    watch = new StillWatch((_browsers, say) => { sayLate = say; return new Promise(() => undefined); }, (line) => { said.push(line); });
    watch.browsers.add(browser);
    call("waitFor", 10_000, "failed");
    jest.useFakeTimers();
    const closing = watch.beforeClose();
    jest.advanceTimersByTime(20_000);
    await closing;
    sayLate("too late");
    expect(said.slice(1)).toEqual(["the look at the pages: no answer in 20 s"]);
  });
});

/** What always answers is waited for however busy the machine is; the test's own limit ends one that never does. */
const PATIENT: LookLimits = { ...LOOK_LIMITS, askMs: 30_000, lookMs: 30_000 };
/** A page that never answers: its silence takes the usual 2 s, and its loop stops for the debugger when it gets to run. */
const SILENT: LookLimits = { ...PATIENT, pauseMs: 30_000 };
const ANSWERS: LookLimits = { ...PATIENT, silentMs: 30_000, drawMs: 30_000 };

/** What the watch says of a page that runs `body` while the script presses a key; `HOST` stands for the page's own server. */
async function lookDuring(body: string, stacks: boolean, limits: LookLimits): Promise<string> {
  const said: string[] = [];
  const watch = new StillWatch(undefined, (line) => { said.push(line); }, limits);
  const server = Bun.serve({
    port: 0,
    fetch: (request) => new URL(request.url).pathname === "/never" ? new Promise<Response>(() => undefined) : new Response(`<script>function settle() { for (;;); }
      addEventListener("keydown", () => { ${body} });
      console.log("the app is up at https://me:hunter2@pc.example/link?code=hunter2#hunter2");</script>`, { headers: { "content-type": "text/html" } }),
  });
  // the launches of the other tests of this process stay as they are
  const watched = Object.create(chromium) as typeof chromium;
  watchLaunches(watched, { watch, stacks });
  // one renderer, the page's own: one kept from the blank page before it, or for the next, has work of its own to end
  const browser = await watched.launch({ executablePath: chromePath(), args: ["--no-sandbox", "--renderer-process-limit=1"] });
  try {
    const page = await (await appContext(browser)).newPage();
    await page.goto(`${server.url}app?code=hunter2`);
    const running = page.waitForEvent("console");
    const press = page.keyboard.press("k").then(() => "ended", () => "ended");
    await running;
    await watch.check(performance.now() + 60_000);
    // the look leaves the script's own call as it found it
    if (limits === ANSWERS) expect(await press).toBe("ended");
    else expect(await Promise.race([press, Bun.sleep(1).then(() => "under way")])).toBe("under way");
  } finally { await browser.close(); await server.stop(true); }
  expect(said.join("\n")).not.toContain("hunter2");
  return said.join("\n").replaceAll(server.url.origin, "HOST");
}

/**
 * Whether a renderer wanted the CPU all along the look. Where the system tells what it waited for one (Linux), that counts
 * with what it used: on a busy machine a loop may get a hundredth of the look. Elsewhere only what it used is known, and a
 * page that waits stays under 0.10 s of it.
 */
function wantsCpu(said: string): boolean {
  const [, seconds, renderers] = /^the browser: CPU its renderers used in (\d+\.\d) s: (.+)$/m.exec(said) ?? [];
  if (seconds === undefined || renderers === undefined) throw new Error(`no line of the CPU in:\n${said}`);
  return renderers.split("; ").map((renderer) => {
    const [, used, waited] = /^(\d+\.\d\d) s(?:, and (\d+\.\d\d) s ready but without a processor)? \(\d+\)$/.exec(renderer) ?? [];
    if (used === undefined) throw new Error(`no CPU time in: ${renderer}`);
    return waited === undefined ? Number(used) >= 0.1 : (Number(used) + Number(waited)) / Number(seconds) > 0.5;
  }).some(Boolean);
}

describe("a page a script stands still on", () => {
  it("is told looping from waiting with and without the system's word on the wait for a processor", () => {
    const line = (renderers: string): string => `the browser: CPU its renderers used in 2.0 s: ${renderers}`;
    expect(wantsCpu(line("0.05 s, and 1.93 s ready but without a processor (7); 0.00 s, and 0.03 s ready but without a processor (8)"))).toBe(true);
    expect(wantsCpu(line("0.07 s, and 0.64 s ready but without a processor (7)"))).toBe(false);
    expect(wantsCpu(line("0.40 s (7); 0.00 s (8)"))).toBe(true);
    expect(wantsCpu(line("0.05 s (7); 0.00 s (8)"))).toBe(false);
    expect(() => wantsCpu("HOST/app: no answer in 2 s")).toThrow("no line of the CPU");
  });

  it("says it loops, and where when its debugger was on from the start", async () => {
    const [plain, stacks] = await Promise.all([false, true].map((on) => lookDuring("console.log('pressed'); settle();", on, SILENT)));
    for (const said of [plain!, stacks!]) {
      expect(said).toMatch(/under way: press for \d+ s$/m);
      expect(said).toContain("HOST/app: no answer in 2 s");
      expect(said).toContain("HOST/app: console log: the app is up at https://pc.example/link");
      expect(wantsCpu(said)).toBe(true);
    }
    expect(plain).toContain("its script: not known, its debugger was off");
    expect(stacks).toMatch(/its script: settle @ HOST\/app:1:\d+ < \(anonymous\) @ HOST\/app:2:\d+; at the top: function settle\(\) \{ for \(;;\); \}/);
  }, 30_000);

  it("says it waits without running anything, and that one which answers does", async () => {
    const [parked, settled] = await Promise.all([
      lookDuring("console.log('pressed'); const ask = new XMLHttpRequest(); ask.open('GET', '/never', false); ask.send();", false, SILENT),
      lookDuring("console.log('pressed, settled');", false, ANSWERS),
    ]);
    expect(parked).toContain("HOST/app: no answer in 2 s");
    expect(wantsCpu(parked)).toBe(false);
    expect(settled).toContain("HOST/app: answers and draws, visible, complete, focused");
    expect(settled).toContain("its script: none ran");
    expect(settled).not.toContain("CPU");
  }, 30_000);
});
