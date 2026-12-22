/**
 * On the unmodified app over the demo's fixture
 * transport, whose "web" pane has an approval open; the screen read (GET /api/pane/prompt) takes
 * PROMPT_READ_MS, as the server's does. Loopback only; no herdr session is opened.
 */
import assert from "node:assert/strict";
import { join } from "node:path";
import type { Page } from "playwright-core";
import panes from "../apps/web/site/demo/fixtures/panes.json";
import { withDemoBrowser } from "./demo-browser.ts";

const PROMPT_READ_MS = 150;
const PROMPT_POLL_MS = 2000;

// every painted frame of the web pane: whether its composer and its card are drawn (sampled in a
// task posted from rAF, after the rendering step); the socket kept so the script can drop it; and
// every prompt read of the web pane, with whether a timer's callback started it (the chat's poll and
// its quick re-reads reach fetch with no await between: chatReadDeadline.ts, api-request-id.ts).
// While `holdPolls` is set, a read a timer started is held unsent until `releasePolls`, or until the
// chat drops it (its abort); a read anything else started, such as herdr's status, goes at once.
const HOOKS = `<script>(() => {
  const arm = window.setTimeout.bind(window);
  let inTimer = 0;
  window.setTimeout = (run, ms, ...args) => typeof run !== "function" ? arm(run, ms, ...args)
    : arm(() => { inTimer += 1; try { run(...args); } finally { inTimer -= 1; } }, ms);
  window.reads = [];
  window.holdPolls = false;
  let held = [];
  window.releasePolls = () => { window.holdPolls = false; for (const send of held.splice(0)) send(); };
  const demo = window.fetch;
  window.fetch = (input, init) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, location.href);
    if (url.pathname !== "/api/pane/prompt") return demo(input, init);
    // answered in the terminal: the screen asks nothing any more
    const read = () => window.promptGone ? demo(input, init).then((response) => response.json()).then((body) => new Response(JSON.stringify({ ...body, prompt: null }), { headers: { "content-type": "application/json" } })) : demo(input, init);
    const send = () => new Promise((done) => arm(done, ${PROMPT_READ_MS})).then(read);
    if (url.searchParams.get("pane_id") !== "${panes.web}") return send();
    const entry = { at: performance.now(), byTimer: inTimer > 0, held: false, done: false };
    window.reads.push(entry);
    if (!(window.holdPolls && entry.byTimer)) return send().finally(() => { entry.done = true; });
    entry.held = true;
    return new Promise((resolve, reject) => {
      const signal = init?.signal;
      const go = () => { signal?.removeEventListener("abort", drop); send().then(resolve, reject).finally(() => { entry.done = true; }); };
      const drop = () => { held = held.filter((other) => other !== go); entry.done = true; reject(signal.reason ?? new DOMException("The read was cancelled.", "AbortError")); };
      signal?.addEventListener("abort", drop, { once: true });
      held.push(go);
    });
  };
  const Demo = window.WebSocket;
  window.keptSockets = [];
  const Kept = function (url, protocols) { const socket = new Demo(url, protocols); window.keptSockets.push(socket); return socket; };
  for (const name of ["CONNECTING", "OPEN", "CLOSING", "CLOSED"]) Object.defineProperty(Kept, name, { value: Demo[name] });
  window.WebSocket = Kept;
  window.paints = [];
  const channel = new MessageChannel();
  channel.port1.onmessage = () => {
    const pane = document.querySelector('.pane-frame[data-layout-pane="${panes.web}"]');
    window.paints.push({ at: performance.now(), composer: pane?.querySelector(".composer-text") != null, card: pane?.querySelector(".prompt-card") != null });
    requestAnimationFrame(() => channel.port2.postMessage(0));
  };
  requestAnimationFrame(() => channel.port2.postMessage(0));
})();</script>`;

const cardlessPaints = (page: Page, from: number): Promise<number> => page.evaluate((start) => {
  const paints = (window as unknown as { paints: { at: number; composer: boolean; card: boolean }[] }).paints.slice(start);
  const first = paints.findIndex((paint) => paint.composer && !paint.card);
  if (first < 0) return 0;
  const back = paints.slice(first).find((paint) => paint.card);
  return Math.round((back ?? paints.at(-1)!).at - paints[first]!.at) || 1;
}, from);
const paintCount = (page: Page): Promise<number> => page.evaluate(() => (window as unknown as { paints: unknown[] }).paints.length);

type Read = { at: number; byTimer: boolean; held: boolean; done: boolean };
type Paint = { at: number; composer: boolean; card: boolean };
type Mark = { at: number; paints: number; reads: number };
type ReadHooks = {
  reads: Read[]; holdPolls: boolean; releasePolls: () => void; promptGone: boolean; paints: Paint[]; flipped?: Mark;
  __herdrDemoOrder: { status: (pane: string, status: string) => void; holdGets: (on: boolean) => void; releaseAllGets: () => void };
};
const timedOut = (error: unknown): false => { if (error instanceof Error && error.name === "TimeoutError") return false; throw error; };

// The screen alone answers the other way first, with the card's poll held: the card stays as it was
// when the poll comes due. Then herdr's status follows, and the card must follow it on a read the
// status started, not one a timer did. The roster's own reads (GET /api/machines) are held too: the
// demo's status() changes the roster before it sends the event, and a roster read answered in between
// would change the pane's status without the event. A card tied to the poll never changes here,
// however slow the machine is; a card any other read changed fails the control or the read check.
const cardAfterStatus = async (page: Page, status: "blocked" | "working"): Promise<number> => {
  const shown = status === "blocked";
  const reads = await page.evaluate(() => (window as unknown as ReadHooks).reads.filter((read) => read.done).length);
  // one step, after a read of the card has answered and none is out: the poll held, the screen changed
  await page.waitForFunction(([count, gone]) => {
    const hooks = window as unknown as ReadHooks;
    if (hooks.reads.filter((read) => read.done).length <= (count as number) || hooks.reads.some((read) => !read.done)) return false;
    hooks.holdPolls = true;
    hooks.__herdrDemoOrder.holdGets(true);
    hooks.promptGone = gone as boolean;
    hooks.flipped = { at: performance.now(), paints: hooks.paints.length, reads: hooks.reads.length };
    return true;
  }, [reads, !shown] as const, { timeout: PROMPT_POLL_MS * 2 });
  // the control: the poll comes due and is held (or, let through, has answered), and the screen's new
  // answer alone changed nothing
  await page.waitForFunction(() => { const hooks = window as unknown as ReadHooks; return hooks.reads.slice(hooks.flipped!.reads).some((read) => read.held || read.done); }, undefined, { timeout: PROMPT_POLL_MS * 2 });
  const control = await page.evaluate((card) => {
    const hooks = window as unknown as ReadHooks;
    return { changed: hooks.paints.slice(hooks.flipped!.paints).some((paint) => paint.composer && paint.card === card), sent: hooks.reads.slice(hooks.flipped!.reads).filter((read) => !read.held).length };
  }, shown);
  assert.deepEqual(control, { changed: false, sent: 0 }, `with the card's poll held, the screen alone ${shown ? "showed" : "removed"} the card before herdr said ${status}`);
  const told = await page.evaluate(([pane, next]) => {
    const hooks = window as unknown as ReadHooks;
    hooks.__herdrDemoOrder.status(pane, next);
    return { at: performance.now(), paints: hooks.paints.length, reads: hooks.reads.length } satisfies Mark;
  }, [panes.web, status] as const);
  const followed = await page.waitForFunction(([from, card]) => (window as unknown as ReadHooks).paints.slice(from as number).some((paint) => paint.composer && paint.card === card), [told.paints, shown] as const, { timeout: PROMPT_POLL_MS * 3 })
    .then(() => true, timedOut);
  const result = await page.evaluate(([from, card, at]) => {
    const hooks = window as unknown as ReadHooks;
    const paint = hooks.paints.slice(from as number).find((candidate) => candidate.composer && candidate.card === card);
    const sent = hooks.reads.slice(hooks.flipped!.reads).filter((read) => !read.held);
    return { ms: paint ? Math.round(paint.at - (at as number)) : -1, byStatus: sent.some((read) => !read.byTimer && read.at >= (at as number)), early: sent.filter((read) => read.at < (at as number)).length, polls: sent.filter((read) => read.byTimer).length };
  }, [told.paints, shown, told.at] as const);
  await page.evaluate(() => { const hooks = window as unknown as ReadHooks; hooks.releasePolls(); hooks.__herdrDemoOrder.releaseAllGets(); });
  assert.ok(followed, `with the card's poll held, the card was ${shown ? "not shown after herdr said blocked" : "not gone after herdr said working, answered in the terminal"}: it waits for the poll`);
  assert.deepEqual({ byStatus: result.byStatus, early: result.early, polls: result.polls }, { byStatus: true, early: 0, polls: 0 }, `the card ${shown ? "shown after herdr said blocked" : "gone after herdr said working"} came from a read herdr's status did not start`);
  return result.ms;
};

const serve = (app: string) => Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
  let file = decodeURIComponent(new URL(request.url).pathname.replace(/^\/app\//, ""));
  if (!file || file.endsWith("/")) file += "index.html";
  if (file.split("/").includes("..")) return new Response("bad path", { status: 400 });
  const body = Bun.file(join(app, file));
  return (await body.exists()) ? new Response(body) : new Response("not found", { status: 404 });
} });

await withDemoBrowser({ tempPrefix: "herdr-prompt-card-timing-", prefix: "/app/", serve, afterTransport: `\n    ${HOOKS}` }, async ({ openPage, baseUrl }) => {
  await openPage({
    url: `${baseUrl}?pane=${encodeURIComponent(panes.web)}`,
    width: 1280,
    height: 800,
    settings: { language: "en", defaultView: "chat" },
    storage: { "ovis:pane-lifetime:local": "demo-local" },
    waitForLive: true,
    waitForLiveState: "attached",
    checkErrors: true,
  }, async ({ page }) => {
    await page.locator(".prompt-card").waitFor();

    await page.locator(".view-switch button", { hasText: "Terminal" }).click();
    await page.locator(".terminal-stack.is-chat").waitFor({ state: "detached" });
    let from = await paintCount(page);
    await page.locator(".view-switch button", { hasText: "Chat" }).click();
    await page.locator(".prompt-card").waitFor();
    // fixed wait: the frames painted after the chat is back are watched for a card that goes, which nothing announces
    await page.waitForTimeout(500);
    const afterLens = await cardlessPaints(page, from);

    from = await paintCount(page);
    const sockets = await page.evaluate(() => { const kept = (window as unknown as { keptSockets: WebSocket[] }).keptSockets; kept.at(-1)!.close(); return kept.length; });
    await page.waitForFunction((before) => { const kept = (window as unknown as { keptSockets: WebSocket[] }).keptSockets; return kept.length > before && kept.at(-1)!.readyState === WebSocket.OPEN; }, sockets, { timeout: 15_000 });
    await page.locator(".conn-live").waitFor({ state: "attached", timeout: 15_000 });
    // fixed wait: the frames after the reconnect are watched for a card that goes, which nothing announces
    await page.waitForTimeout(PROMPT_READ_MS * 3);
    const afterReconnect = await cardlessPaints(page, from);

    await page.locator(".view-switch button", { hasText: "Terminal" }).click();
    await page.locator(".terminal-stack.is-chat").waitFor({ state: "detached" });
    await page.evaluate((pane) => {
      (window as unknown as { promptGone: boolean }).promptGone = true;
      (window as unknown as { __herdrDemoOrder: { status: (pane: string, status: string) => void } }).__herdrDemoOrder.status(pane, "working");
    }, panes.web);
    from = await paintCount(page);
    await page.locator(".view-switch button", { hasText: "Chat" }).click();
    await page.locator(".composer-text").first().waitFor();
    // fixed wait: the frames after the chat is back are watched for the old card, which nothing announces
    await page.waitForTimeout(PROMPT_READ_MS * 4);
    const staleCard = await page.evaluate((start) => {
      const paints = (window as unknown as { paints: { at: number; composer: boolean; card: boolean }[] }).paints.slice(start).filter((paint) => paint.composer);
      const shown = paints.filter((paint) => paint.card);
      return shown.length === 0 ? 0 : Math.round(shown.at(-1)!.at - shown[0]!.at) || 1;
    }, from);

    const shownAfterBlocked = await cardAfterStatus(page, "blocked");
    const goneAfterWorking = await cardAfterStatus(page, "working");

    console.log(`answered in the terminal: the old card drawn ${staleCard} ms back in Chat`);
    console.log(`composer drawn without the card: ${afterLens} ms back from the Terminal lens, ${afterReconnect} ms across a socket reconnect`);
    console.log(`the card shown ${shownAfterBlocked} ms after herdr says blocked, gone ${goneAfterWorking} ms after it says working (poll every ${PROMPT_POLL_MS} ms)`);
    assert.equal(afterLens, 0, `back from the Terminal lens, ${afterLens} ms the composer was drawn without the open approval's card`);
    assert.equal(afterReconnect, 0, `across a socket reconnect, ${afterReconnect} ms the composer was drawn without the open approval's card`);
    assert.equal(staleCard, 0, `answered in the terminal, the old card was drawn ${staleCard} ms back in Chat`);
  });
  console.log("PASS the approval card stays drawn back from the Terminal lens and across a socket reconnect, is not drawn again once answered in the terminal, and follows herdr's blocked status without waiting for the poll");
});
