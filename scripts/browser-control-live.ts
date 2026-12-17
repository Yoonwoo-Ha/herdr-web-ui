// An agent drives a test page through the SDK on a stack of this run's own (a herdr-core and an Ovis host, the web
// app in headless Chromium): the page runs in the host's agent browser, the app's panel shows it, the person
// takes it over in the panel in the middle of the agent's scroll, and the control ends with the agent's pane.
// It also times the terminal's key echo with the panel shown, while the agent is idle and while it drives the page,
// the two taking turns round by round.
//
//   bun scripts/check.ts run --build bun scripts/browser-control-live.ts
//
// Prints one JSON report; exits 1 when a check fails.
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { networkInterfaces } from "node:os";
import { join } from "node:path";
import { AGENT_BROWSER_DIR } from "../apps/host/services/browser/headless-page.ts";
import { createOvisClient } from "../packages/sdk/index.ts";
import { withBrowser } from "./browser-page.ts";
import { chromePath } from "./chrome-path.ts";
import { repo } from "./bench/machine.ts";
import { typingEcho, withScene } from "./bench/speed-scene.ts";
import { summarize } from "./bench/stats.ts";

const RUNS = Number(process.env["B2_RUNS"] ?? 30);

const PAGE = String.raw`<!doctype html><html><head><title>B2 test page</title><style>
  body { margin: 0; font: 16px sans-serif; } #top { padding: 20px; } #tall { height: 6000px; background: linear-gradient(#eef, #fee); }
  #person { position: fixed; right: 0; bottom: 0; width: 120px; height: 60px; background: #ddd; }
</style></head><body>
  <div id="top"><h1>B2 test page</h1>
    <button id="go">Go</button> <span id="clicks">clicks: 0</span>
    <form id="form"><input id="name" aria-label="Name"><button>Send</button></form><p id="sent">sent: none</p><pre id="events"></pre><a id="out" href="__LAN__">Out</a></div>
  <div id="tall"></div><div id="person">person</div>
  <script>
    window.events = [];
    const shown = document.getElementById("events");
    const log = (type, trusted) => { events.push({ type, trusted }); shown.textContent = events.map((e) => JSON.stringify(e)).join("\n"); };
    let clicks = 0;
    document.getElementById("go").addEventListener("click", (e) => { clicks++; document.getElementById("clicks").textContent = "clicks: " + clicks; log("go", e.isTrusted); });
    document.getElementById("person").addEventListener("click", (e) => log("person", e.isTrusted));
    document.getElementById("form").addEventListener("submit", (e) => { e.preventDefault(); document.getElementById("sent").textContent = "sent: " + document.getElementById("name").value; log("submit", e.isTrusted); });
    addEventListener("wheel", (e) => log("wheel", e.isTrusted), { passive: true });
  </script></body></html>`;

interface Check { name: string; ok: boolean; detail?: string }
const checks: Check[] = [];
async function check(name: string, run: () => Promise<string | void>): Promise<void> {
  try {
    const detail = await run();
    checks.push({ name, ok: true, ...(detail ? { detail } : {}) });
  } catch (error) {
    checks.push({ name, ok: false, detail: error instanceof Error ? error.message : String(error) });
  }
  const done = checks.at(-1)!;
  console.error(`[b2] ${done.ok ? "ok" : "FAIL"}: ${done.name}${done.detail ? ` (${done.detail.slice(0, 300)})` : ""}`);
}
const code = async (run: Promise<unknown>): Promise<string> => run.then(() => "ok", (error: unknown) => (error as { code?: string }).code ?? String(error));

process.env["OVIS_CHROME_PATH"] ||= chromePath();
// the test boxes are containers, where Chrome's sandbox cannot start (headless-page.ts)
process.env["OVIS_BROWSER_NO_SANDBOX"] ||= "1";
// on every address of this machine: its LAN address answers with a page of its own, one the agent opens like any site
const lanAddress = Object.values(networkInterfaces()).flat().find((one) => one !== undefined && one.family === "IPv4" && !one.internal)?.address;
let lanUrl = "";
/** every request that reached the LAN address */
const lanHits: string[] = [];
/** `/slow` answers once this is released (a dev server still starting), or after 20 s */
let slowAsked = Promise.withResolvers<void>();
let slowRelease = Promise.withResolvers<void>();
const html = (body: string): Response => new Response(`<!doctype html><title>t</title>${body}`, { headers: { "content-type": "text/html" } });
const site = Bun.serve({
  hostname: "0.0.0.0", port: 0,
  async fetch(request): Promise<Response> {
    const url = new URL(request.url);
    if (url.hostname !== "127.0.0.1" && url.hostname !== "localhost") {
      lanHits.push(`${request.method} ${url.pathname}`);
      return new Response("<title>LAN</title>LAN_ONLY_PAGE", { headers: { "content-type": "text/html" } });
    }
    if (url.pathname === "/away") return Response.redirect(lanUrl, 302);
    if (url.pathname === "/slow") {
      slowAsked.resolve();
      await Promise.race([slowRelease.promise, Bun.sleep(20_000)]);
      return html("slow");
    }
    return new Response(PAGE.replace("__LAN__", lanUrl), { headers: { "content-type": "text/html" } });
  },
});
lanUrl = `http://${lanAddress}:${site.port}/`;
const pageUrl = `http://127.0.0.1:${site.port}/`;

const report = await withBrowser(undefined, (browser) => withScene({ browser, tree: repo, label: "b2-live", renderer: "dom", runs: RUNS }, async (scene) => {
  if ("reason" in scene) throw new Error(scene.reason);
  const { stack, page } = scene;
  const sdk = createOvisClient({ url: stack.origin });
  const panes = (await stack.snapshot()).panes;
  const paneA = panes.find((pane) => pane.tab_id === scene.tabA)!.pane_id;
  const paneB = panes.find((pane) => pane.tab_id === scene.tabB)!.pane_id;
  const { panel } = await sdk.browser.open(paneA, pageUrl);
  const { control, driver } = await sdk.browser.control(panel.id, paneA);
  // the page's own log of what reached it, read through the control: a read is allowed while the person holds the page
  const pageEvents = async (): Promise<{ type: string; trusted: boolean }[]> => {
    const { text } = await driver.read({ selector: "#events" });
    return text.split("\n").filter((line) => line.trim() !== "").map((line) => JSON.parse(line) as { type: string; trusted: boolean });
  };

  console.error("[b2] check: the control runs on this PC, in a profile of its own, on one page");
  await check("the control runs on this PC, in a profile of its own, on one page", async () => {
    assert.equal(control.runs_in, "pc");
    assert.equal(control.profile, "agent");
    assert.ok(control.target_id.length > 0, "a CDP target");
    assert.equal(control.agent.pane_id, paneA);
    return `target ${control.target_id}`;
  });
  console.error("[b2] check: read, click, type and screenshot reach the page");
  await check("read, click, type and screenshot reach the page", async () => {
    const read = await driver.read();
    assert.equal(read.title, "B2 test page");
    const selectors = read.elements.map((element) => `${element.selector} ${element.name}`);
    assert.ok(selectors.some((line) => line.startsWith("#go Go")), selectors.join(" | "));
    assert.ok(selectors.some((line) => line.startsWith("#name Name")), selectors.join(" | "));
    await driver.click("#go");
    await driver.type("hello", { selector: "#name", submit: true });
    const after = await driver.read({ selector: "#top" });
    assert.match(after.text, /clicks: 1/);
    assert.match(after.text, /sent: hello/);
    const shot = await driver.screenshot();
    assert.equal(Buffer.from(shot.data, "base64").subarray(1, 4).toString(), "PNG");
  });
  console.error("[b2] check: the page goes anywhere: an address, a redirect and a link off this PC all load; no other scheme does");
  await check("the page goes anywhere: an address, a redirect and a link off this PC all load; no other scheme does", async () => {
    assert.ok(lanAddress, "the machine has a LAN address");
    const lan = lanUrl;
    for (const go of [() => driver.navigate(lan), () => driver.navigate(`${pageUrl}away`), async () => { await driver.navigate(pageUrl); await driver.click("#out"); }]) {
      await go();
      assert.match((await driver.read()).text, /LAN_ONLY_PAGE/);
    }
    for (const url of ["file:///etc/passwd", "javascript:alert(1)", "chrome://settings/"]) assert.equal(await code(driver.navigate(url)), "browser_not_web");
    await driver.navigate(pageUrl);
    return `loaded ${lan} directly, by redirect and by link (${lanHits.length} requests there)`;
  });
  console.error("[b2] check: an agent in any pane may drive the page, but a second one waits for the first");
  await check("an agent in any pane may drive the page, but a second one waits for the first", async () => {
    assert.equal(await code(sdk.browser.control(panel.id, paneB)), "browser_control_held");
  });

  // the panel in the app: the window hears of it from the server, with no reload
  await page.locator(".browser-control-page img").waitFor({ timeout: 30_000 });
  const statusText = await page.locator(".browser-control-status").innerText();
  console.error("[b2] check: the app's panel shows the agent's page and what it did");
  await check("the app's panel shows the agent's page and what it did", async () => {
    assert.match(statusText, /An agent is using this page/);
    assert.match(statusText, /Opened|Typed 5 characters|Clicked|Read the page|screenshot/i);
    return statusText.replace(/\s+/g, " ");
  });
  const evidence = process.env["UI_EVIDENCE_DIR"];
  if (evidence) await page.screenshot({ path: `${evidence}/b2-panel-agent.png` });

  console.error("[b2] check: the person takes over in the panel in the middle of the agent's scroll: no agent input reaches the page after it");
  await check("the person takes over in the panel in the middle of the agent's scroll: no agent input reaches the page after it", async () => {
    let paused = false;
    let from = 0;
    for (let attempt = 0; attempt < 3 && !paused; attempt++) {
      // each attempt starts with the agent holding the page, and counts only what reaches the page from then on
      if ((await sdk.browser.controlState(panel.id)).control?.holder === "person") {
        // as the panel does: the person's side answers an Ovis window, which sends its page's Origin
        await fetch(`${stack.origin}/api/browser-panels/${panel.id}/control/hand-back`, { method: "POST", headers: { "x-herdr-machine": "1", origin: stack.origin } });
      }
      from = (await pageEvents()).length;
      const before = await sdk.browser.controlState(panel.id);
      const scrolling = driver.scroll(attempt % 2 === 0 ? 100_000 : -100_000).then(() => "finished", (error: unknown) => (error as { code?: string }).code ?? "failed");
      // the first frame the scroll draws: the agent is mid-scroll
      const started = await fetch(`${stack.origin}/api/browser-panels/${panel.id}/control?after=${before.seq}`, { headers: { "x-herdr-machine": "1" } }).then((response) => response.json() as Promise<{ seq: number }>);
      assert.ok(started.seq > before.seq);
      const box = await page.locator(".browser-control-page").boundingBox();
      assert.ok(box !== null);
      // the page's #person box, at its bottom right
      await page.mouse.click(box.x + box.width * (1_220 / 1_280), box.y + box.height * (770 / 800));
      const refused = await scrolling === "browser_control_paused";
      const heard = (await pageEvents()).slice(from);
      const person = heard.findIndex((event) => event.type === "person");
      // refused part way: this attempt's own wheel steps reached the page before the person's click
      paused = refused && person > 0 && heard.slice(0, person).some((event) => event.type === "wheel");
    }
    assert.ok(paused, "a scroll that had begun was refused part way");
    await page.getByText("You have this page. The agent waits.").waitFor();
    assert.equal(await code(driver.click("#go")), "browser_control_paused");
    assert.equal(await code(driver.type("more", { selector: "#name" })), "browser_control_paused");
    assert.equal((await sdk.browser.controlState(panel.id)).control?.holder, "person");
    // read after the agent's refused click and type: nothing of the agent's reached the page since the person's click
    const heard = (await pageEvents()).slice(from);
    assert.ok(heard.every((event) => event.trusted), "every event the page heard is trusted input");
    const at = heard.findIndex((event) => event.type === "person");
    const since = heard.slice(at + 1).filter((event) => event.type === "wheel" || event.type === "go" || event.type === "submit");
    assert.deepEqual(since, [], "agent input after the person's");
    return `${heard.slice(0, at).filter((event) => event.type === "wheel").length} agent wheel steps before the take-over, 0 after`;
  });
  console.error("[b2] check: handed back from the panel, the agent drives again");
  await check("handed back from the panel, the agent drives again", async () => {
    await page.getByRole("button", { name: "Let the agent continue" }).click();
    await page.getByText("An agent is using this page").waitFor();
    const clicks = async (): Promise<number> => Number(/clicks: (\d+)/.exec((await driver.read({ selector: "#top" })).text)?.[1] ?? NaN);
    const before = await clicks();
    await driver.click("#go");
    assert.equal(await clicks(), before + 1);
  });

  console.error("[b2] check: the person's input in the panel does not wait for a server that answers late");
  await check("the person's input in the panel does not wait for a server that answers late", async () => {
    slowAsked = Promise.withResolvers<void>();
    slowRelease = Promise.withResolvers<void>();
    const loading = driver.navigate(`${pageUrl}slow`).then(() => "loaded", (error: unknown) => (error as { code?: string }).code ?? "failed");
    await slowAsked.promise;
    const box = await page.locator(".browser-control-page").boundingBox();
    assert.ok(box !== null);
    const answered = page.waitForResponse((response) => response.url().endsWith("/control/input"), { timeout: 15_000 }).then(() => "input", () => "no answer in 15 s");
    await page.mouse.click(box.x + box.width * (1_220 / 1_280), box.y + box.height * (770 / 800));
    // the order is the proof: the person's input is answered while the late server still holds its page
    const first = await answered;
    slowRelease.resolve();
    assert.equal(first, "input");
    assert.equal(await loading, "browser_control_paused");
    await fetch(`${stack.origin}/api/browser-panels/${panel.id}/control/hand-back`, { method: "POST", headers: { "x-herdr-machine": "1", origin: stack.origin } });
    await page.getByText("An agent is using this page").waitFor();
    await driver.navigate(pageUrl);
    return "the input answered while the server still held /slow; the agent's load answered paused";
  });

  // key echo in the terminal beside the panel: the agent idle, and the agent driving the page, round by round
  let driving = false;
  // set while the loop is parked: calling it lets the loop go on
  let wakeUp: (() => void) | null = null;
  let acted = Promise.withResolvers<void>();
  let stopped = false;
  let actions = 0;
  let inflight: Promise<unknown> = Promise.resolve();
  let failed: unknown = null;
  const loop = (async () => {
    for (let step = 0; !stopped; step++) {
      if (!driving) { await new Promise<void>((resolve) => { wakeUp = resolve; }); continue; }
      const what = step % 3 === 2 ? "click #go" : "scroll";
      inflight = step % 3 === 2 ? driver.click("#go") : driver.scroll(step % 2 === 0 ? 900 : -900);
      try { await inflight; } catch (error) {
        // a refused action ends the measurement rather than leaving a round waiting for one that never comes
        const url = await driver.read().then((read) => read.url, () => "unreadable");
        failed = new Error(`${what} at ${url}: ${(error as { code?: string }).code ?? String(error)}`);
        return;
      }
      actions += 1;
      acted.resolve();
    }
  })();
  const wake = (): void => { const go = wakeUp; wakeUp = null; go?.(); };
  // driving: once the agent has done one action; idle: once its last action has ended
  const mode = async (on: boolean): Promise<void> => {
    if (on) {
      acted = Promise.withResolvers<void>();
      driving = true;
      wake();
      await Promise.race([acted.promise, loop.then(() => { throw failed ?? new Error("the driving loop stopped"); })]);
    } else {
      driving = false;
      await inflight;
    }
  };
  const sampler = await typingEcho(scene);
  const idle: number[] = [];
  const busy: number[] = [];
  console.error(`[b2] echo: ${sampler.rounds} rounds, idle and driving in turns`);
  try {
    for (let round = 0; round < sampler.rounds; round++) {
      if (round % 5 === 0) console.error(`[b2] echo round ${round}, agent actions so far ${actions}`);
      // idle, driving, driving, idle, ...: neither side always follows the other
      for (const on of round % 2 === 0 ? [false, true] : [true, false]) {
        await mode(on);
        const { typing_echo } = await sampler.sample(round * 2 + (on ? 1 : 0));
        if (round >= sampler.warmup) (on ? busy : idle).push(typing_echo!);
      }
    }
    await mode(false);
  } catch (error) {
    // the rounds stop; what failed is a result of its own, and the checks after still run
    const said = (failed ?? error) as Error;
    checks.push({ name: "the agent drives the page through the key-echo rounds", ok: false, detail: said.message });
    console.error(`[b2] FAIL: the agent drives the page through the key-echo rounds (${said.message})`);
    driving = false;
  }
  stopped = true;
  wake();
  await loop;
  await sampler.finish();

  console.error("[b2] check: the control ends with the agent's pane, and no browser is left, nor its lock on the agent profile");
  await check("the control ends with the agent's pane, and no browser is left, nor its lock on the agent profile", async () => {
    const seen = await sdk.browser.controlState(panel.id);
    await sdk.terminals.get(paneA).close();
    let state = seen;
    // each read waits for the next change (at most 25 s); the pane's close is one, its control's end the next
    for (let reads = 0; state.control !== null && reads < 6; reads++) {
      state = await fetch(`${stack.origin}/api/browser-panels/${panel.id}/control?after=${state.seq}`, { headers: { "x-herdr-machine": "1" } })
        .then((response) => response.ok ? response.json() as Promise<typeof seen> : { seq: state.seq, control: null, frame: null });
    }
    assert.equal(await code(driver.click("#go")), "browser_control_ended");
    // nothing tells this process when another one's child has been reaped: ask the system, for at most 5 s
    // the agent's browser is the host's child started with the DevTools pipe; pgrep says 1 for none and more for a failure
    const children = (): string => {
      const found = Bun.spawnSync(["pgrep", "-P", String(stack.hostPid), "-f", "remote-debugging-pipe"]);
      if (found.exitCode !== 0 && found.exitCode !== 1) throw new Error(`pgrep failed (${found.exitCode})`);
      return found.stdout.toString().trim();
    };
    // a browser that closed took its lock and socket off the profile itself; the host takes them off one it had to kill,
    // a moment after that browser is gone. One a signal ended leaves them for the next start to judge
    const locks = (): string[] => readdirSync(join(stack.stateDir, AGENT_BROWSER_DIR)).filter((name) => name.startsWith("Singleton"));
    // the browser is asked to close and has up to 5 s to write its profile out (headless-page.ts)
    for (let tries = 0; tries < 100 && (children() !== "" || locks().length > 0); tries++) await Bun.sleep(100);
    assert.equal(children(), "", "browser processes still under the host");
    assert.deepEqual(locks(), [], "the closed browser's lock is still on the agent profile");
  });

  return {
    checks,
    typing_echo_ms: { idle: summarize(idle), agent_driving: summarize(busy) },
    agent_actions_during_driving_rounds: actions,
    runs: RUNS,
  };
}));
await site.stop(true);
console.log(JSON.stringify(report, null, 2));
process.exit(report.checks.every((one) => one.ok) ? 0 : 1);
