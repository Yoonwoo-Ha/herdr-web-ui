import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { BrowserContext, Page } from "playwright-core";
import { appFaces } from "./app-faces.ts";
import panes from "../site/demo/fixtures/panes.json";
import { withDemoBrowser } from "./demo-browser.ts";

// All files and HTTP traffic stay in this disposable, loopback-only app; no herdr session is opened.
const evidence = process.env.UI_EVIDENCE_DIR;
if (evidence) mkdirSync(evidence, { recursive: true });
const results: { name: string; ok: boolean; detail: Record<string, unknown> }[] = [];
let step = "";

const PANE = panes.omp;
const OTHER = panes.api;
const REPLY = "This is the demo, so nothing ran.";
const WAIT = { timeout: 10_000 } as const;

interface Lab {
  holdReceipts: boolean; holdReads: boolean; refuse: string | null; uncertain: string | null;
  held: (() => void)[]; reads: (() => void)[]; receipts: number; delivered: number; submits: number;
  readsServed: number; status: string | null;
  releaseReceipts: () => number; releaseReads: () => number; remoteSend: (text: string) => Promise<void>; dropConnection: () => number;
}

interface Geometry {
  gap: number; scrollTop: number; scrollHeight: number;
  last: { key: string; top: number; bottom: number; text: string } | null;
  anchor: { text: string; offset: number } | null;
  viewTop: number; viewBottom: number; composerFocused: boolean; newMessages: boolean; away: boolean;
}

const geometry = (page: Page): Promise<Geometry> => page.evaluate(() => {
  const view = document.querySelector<HTMLElement>(".chat-view")!;
  const box = view.getBoundingClientRect();
  const rows = [...view.querySelectorAll<HTMLElement>("[data-chat-row]")].map((row) => ({ key: row.dataset.chatRow ?? "", rect: row.getBoundingClientRect(), text: (row.textContent ?? "").replace(/\s+/g, " ").trim() }));
  const last = rows.reduce<(typeof rows)[number] | null>((best, row) => best === null || row.rect.bottom > best.rect.bottom ? row : best, null);
  const top = rows.filter((row) => row.rect.bottom > box.top).sort((a, b) => a.rect.top - b.rect.top)[0];
  const composer = document.querySelector(".composer-text");
  const jump = document.querySelector<HTMLElement>(".chat-new-messages");
  return {
    gap: view.scrollHeight - view.clientHeight - view.scrollTop, scrollTop: view.scrollTop, scrollHeight: view.scrollHeight,
    last: last === null ? null : { key: last.key, top: last.rect.top, bottom: last.rect.bottom, text: last.text.slice(0, 160) },
    anchor: top === undefined ? null : { text: top.text.slice(0, 80), offset: top.rect.top - box.top },
    viewTop: box.top, viewBottom: box.bottom, composerFocused: composer !== null && document.activeElement === composer,
    newMessages: jump !== null && !jump.classList.contains("is-icon"), away: jump !== null,
  };
});

const latestShows = (page: Page, text: string): Promise<unknown> => page.waitForFunction((words) => {
  const view = document.querySelector<HTMLElement>(".chat-view");
  if (!view) return false;
  const box = view.getBoundingClientRect();
  const rows = [...view.querySelectorAll<HTMLElement>("[data-chat-row]")];
  const last = rows.reduce<HTMLElement | null>((best, row) => best === null || row.getBoundingClientRect().bottom > best.getBoundingClientRect().bottom ? row : best, null);
  if (last === null || !(last.textContent ?? "").includes(words)) return false;
  const rect = last.getBoundingClientRect();
  return view.scrollHeight - view.clientHeight - view.scrollTop <= 1 && rect.bottom <= box.bottom + 1 && rect.bottom > box.top;
}, text, WAIT);

const lab = <T,>(page: Page, fn: (lab: Lab) => T | Promise<T>): Promise<T> =>
  page.evaluate(`(${fn.toString()})(window.followLab)`) as Promise<T>;
const until = (page: Page, condition: string): Promise<unknown> => page.waitForFunction(`(() => { const lab = window.followLab; return ${condition}; })()`, undefined, WAIT);
const frames = (page: Page): Promise<void> => page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
/** The agent took the last turn and answered it: the next send from the box goes out at once. */
/** The chat proved its end is presented (no follow still pending in the list): a wheel now is the reader's alone. */
const settled = (page: Page): Promise<void> => page.locator(".chat-frame[data-pane-content]").waitFor({ state: "attached", ...WAIT });
const idle = (page: Page): Promise<unknown> => until(page, `lab.status !== "working"`);

const wheelUp = async (page: Page, by = 900): Promise<void> => {
  const view = await page.locator(".chat-view").boundingBox();
  assert.ok(view !== null);
  await page.mouse.move(view.x + view.width / 2, view.y + view.height / 2);
  for (let moved = 0; moved < by; moved += 120) {
    // Measured as the distance from the end: rows above the view that the list measures meanwhile
    // raise scrollTop by their growth to keep the reader's rows in place, which can undo a notch's
    // move in scrollTop but never in that distance.
    const before = (await geometry(page)).gap;
    await page.mouse.wheel(0, -120);
    await page.waitForFunction((gap) => {
      const node = document.querySelector<HTMLElement>(".chat-view");
      return node !== null && node.scrollHeight - node.clientHeight - node.scrollTop > gap + 20;
    }, before, WAIT);
  }
  await frames(page);
};

const sameAnchor = (before: Geometry, after: Geometry, label: string): void => {
  assert.ok(before.anchor !== null && after.anchor !== null, `${label}: an anchor row is on screen`);
  assert.equal(after.anchor.text, before.anchor.text, `${label}: the reader's top row stays the same`);
  assert.ok(Math.abs(after.anchor.offset - before.anchor.offset) <= 2, `${label}: the top row stays within 2px (${before.anchor.offset} -> ${after.anchor.offset})`);
  assert.ok(after.gap > 200, `${label}: the view stays away from the end (gap ${after.gap})`);
};

const committed = async (page: Page, height: number): Promise<void> => {
  await page.waitForFunction((before) => (document.querySelector<HTMLElement>(".chat-view")?.scrollHeight ?? 0) > before, height, WAIT);
  await frames(page);
};

const record = (name: string, detail: Record<string, unknown>): void => {
  results.push({ name, ok: true, detail });
  console.log(`PASS ${name}`);
};

/** Where a sent message's bubble and the answer in the row above it end, measured from the bottom of the chat. */
const swapEnds = (page: Page, text: string, above: string): Promise<{ bubble: number | null; answer: number | null }> => page.evaluate(([words, key]) => {
  const view = document.querySelector<HTMLElement>(".chat-view")!;
  const end = (nodes: HTMLElement[]): number | null => {
    const last = nodes[nodes.length - 1];
    return last === undefined ? null : last.getBoundingClientRect().bottom - view.getBoundingClientRect().bottom;
  };
  return {
    bubble: end([...view.querySelectorAll<HTMLElement>(".chat-bubble")].filter((bubble) => (bubble.textContent ?? "").includes(words))),
    answer: end([...view.querySelectorAll<HTMLElement>(`[data-chat-row="${CSS.escape(key)}"] .markdown`)]),
  };
}, [text, above] as const);

/** The chat has stopped moving: ten frames in a row drew it at one scroll position, so what is measured next is at rest. */
const still = (page: Page): Promise<void> => page.evaluate(() => new Promise<void>((resolve, reject) => {
  const view = document.querySelector<HTMLElement>(".chat-view")!;
  let at = view.scrollTop, held = 0, seen = 0;
  const frame = (): void => {
    if (view.scrollTop === at) held += 1; else { at = view.scrollTop; held = 0; }
    if (held >= 10) resolve();
    else if (++seen >= 600) reject(new Error(`the chat was still scrolling after ${seen} frames`));
    else requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}));

// The recorded turn takes the waiting copy's place at the end of the chat: the bubble stays where it
// is (#5526: the recorded row's spacing below it lifted it 12px), and so does the answer above it
// (that row took the wider spacing of an answer before a user's message only once the message was
// recorded, which lifted the answer 20px). The demo records its answer 2.4 s after the send, so the
// read released here holds the sent turn alone; the reads after it wait until the swap is measured.
const swapHoldsPlace = async (page: Page, send: (text: string) => Promise<void>, text: string): Promise<Record<string, unknown>> => {
  await settled(page);
  await idle(page);
  const above = (await geometry(page)).last?.key;
  assert.ok(above !== undefined, "the chat ends on a row before the send");
  await lab(page, (l) => { l.holdReads = true; });
  await send(text);
  const waiting = page.locator(".chat-sent-waiting-list .chat-bubble").filter({ hasText: text });
  await waiting.waitFor(WAIT);
  await still(page);
  const before = await swapEnds(page, text, above);
  await lab(page, (l) => l.releaseReads());
  await waiting.waitFor({ state: "detached", ...WAIT });
  await lab(page, (l) => { l.holdReads = true; });
  await still(page);
  const after = await swapEnds(page, text, above);
  const shown = await geometry(page);
  await lab(page, (l) => l.releaseReads());
  assert.ok(before.bubble !== null && after.bubble !== null, `the bubble is on screen before and after its turn takes its place (${before.bubble} -> ${after.bubble})`);
  assert.ok(before.answer !== null && after.answer !== null, `the answer above is on screen before and after the sent turn takes its place (${before.answer} -> ${after.answer})`);
  assert.ok(shown.last?.text.includes(text), `the sent turn is the last row at the swap: ${JSON.stringify(shown.last)}`);
  assert.ok(Math.abs(after.bubble - before.bubble) <= 0.5, `the bubble holds its place when its turn takes its place (${before.bubble} -> ${after.bubble})`);
  assert.ok(Math.abs(after.answer - before.answer) <= 0.5, `the answer above holds its place when the sent turn takes its place (${before.answer} -> ${after.answer})`);
  await latestShows(page, REPLY);
  await idle(page);
  return { before, after };
};

const openChat = async (context: BrowserContext, url: string): Promise<{ page: Page; errors: string[] }> => {
  await context.addInitScript((ids) => {
    localStorage.setItem("ovis:settings", JSON.stringify({ language: "en" }));
    for (const id of ids) localStorage.setItem(`ovis:view:${id}`, "chat");
  }, [PANE, OTHER]);
  // The demo's other agent finishing raises an alert droplet over the top of the chat for a few
  // seconds, at a moment the script does not control: on a loaded runner it was there when the
  // tall-send step wheeled at the top of the shrunken chat, took the wheel, and the chat never left
  // its end. No check here is about droplets, so these pages draw none (as file-viewer-regression).
  await context.addInitScript(() => {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(".droplet { visibility: hidden !important; }");
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
  });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(url);
  await page.locator(".conn-live").waitFor({ state: "attached" });
  await page.locator(".terminal-stack.is-chat").waitFor();
  await page.waitForFunction(() => document.querySelectorAll("[data-chat-row]").length > 3, undefined, WAIT);
  await appFaces(page);
  return { page, errors };
};

const shot = async (page: Page, name: string): Promise<void> => {
  if (evidence) await page.screenshot({ path: join(evidence, `${name}.png`) });
};

try {
  const gates = `<script>(() => {
    const target = ${JSON.stringify(PANE)};
    const demo = window.fetch;
    const fillers = Array.from({ length: 48 }, (_, i) => ({
      role: i % 2 === 0 ? "user" : "assistant", ts: "2026-10-12T00:00:00.000Z", ...(i % 2 === 0 ? {} : { end_ts: "2026-10-12T00:00:01.000Z" }),
      parts: [{ kind: "text", ...(i % 2 === 0 ? {} : { phase: "final_answer" }), text: "Filler " + i + ". " + "A longer line that wraps across the chat column so the transcript scrolls. ".repeat(3 + (i % 4)) }],
    }));
    const lab = window.followLab = { holdReceipts: false, holdReads: false, refuse: null, uncertain: null, held: [], reads: [], receipts: 0, delivered: 0, submits: 0, readsServed: 0, status: null };
    const DemoSocket = window.WebSocket;
    const sockets = new Set();
    const Socket = function (...args) {
      const socket = new DemoSocket(...args);
      sockets.add(socket);
      const push = socket.push.bind(socket);
      const send = socket.send.bind(socket);
      socket.push = (message) => {
        if (message && message.type === "pane-status" && message.pane_id === target) lab.status = message.agent_status;
        if (!message || message.type !== "submit-result" || message.pane_id !== target) { push(message); return; }
        lab.receipts += 1;
        const reply = lab.uncertain ? { type: "submit-result", id: message.id, pane_id: message.pane_id, ok: false, code: lab.uncertain, message: "The demo could not confirm this message." } : message;
        if (lab.holdReceipts) { lab.held.push(() => push(reply)); return; }
        push(reply); lab.delivered += 1;
      };
      socket.send = (raw) => {
        let message = null;
        try { message = JSON.parse(raw); } catch {}
        if (message && message.type === "submit" && message.pane_id === target) {
          lab.submits += 1;
          if (lab.refuse) {
            const code = lab.refuse;
            queueMicrotask(() => socket.push({ type: "submit-result", id: message.id, pane_id: message.pane_id, ok: false, code, message: "The demo agent is not ready." }));
            return;
          }
        }
        send(raw);
      };
      return socket;
    };
    Socket.prototype = DemoSocket.prototype;
    Object.setPrototypeOf(Socket, DemoSocket);
    window.WebSocket = Socket;
    lab.releaseReceipts = () => { const held = lab.held.splice(0); for (const deliver of held) { deliver(); lab.delivered += 1; } return held.length; };
    lab.releaseReads = () => { lab.holdReads = false; const held = lab.reads.splice(0); for (const serve of held) serve(); return held.length; };
    lab.dropConnection = () => { let dropped = 0; for (const socket of sockets) if (socket.readyState === 1) { socket.close(4000, "demo drop"); dropped += 1; } return dropped; };
    // another browser on the same bridge: its own socket, its own receipt
    lab.remoteSend = (text) => new Promise((resolve) => {
      const other = new DemoSocket(location.origin.replace(/^http/, "ws") + "/ws");
      other.addEventListener("message", (event) => {
        const message = JSON.parse(event.data);
        if (message.type === "submit-result" && message.id === 9001) { other.close(); resolve(); }
      });
      other.addEventListener("open", () => other.send(JSON.stringify({ type: "submit", id: 9001, pane_id: target, text, payload: text })));
    });
    window.fetch = (input, init) => {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, location.href);
      if (url.pathname !== "/api/pane/conversation" || url.searchParams.get("pane_id") !== target) return demo(input, init);
      const serve = () => Promise.resolve(demo(input, init)).then(async (response) => {
        if (!response.ok) return response;
        const body = await response.json();
        if (Array.isArray(body.turns)) body.turns = [...fillers, ...body.turns];
        lab.readsServed += 1;
        return new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
      });
      if (!lab.holdReads) return serve();
      return new Promise((resolve) => { lab.reads.push(() => resolve(serve())); });
    };
  })();</script>`;
  await withDemoBrowser({ tempPrefix: "herdr-local-follow-demo-", afterTransport: `\n    ${gates}` }, async ({ newContext, baseUrl }) => {
    const url = `${baseUrl}?pane=${encodeURIComponent(PANE)}`;
    const desktop = await newContext({ viewport: { width: 1280, height: 800 } });
    try {
      const { page, errors } = await openChat(desktop, url);
      const composer = page.getByRole("textbox", { name: "Message", exact: true });
      const send = async (text: string): Promise<void> => {
        await composer.fill(text);
        await composer.press("Enter");
      };
      const releaseAll = (): Promise<unknown> => lab(page, (l) => { l.holdReceipts = false; l.refuse = null; l.uncertain = null; return [l.releaseReceipts(), l.releaseReads()]; });

      try {
        step = "a sent message's bubble is painted at the end: the reader follows the end";
        await settled(page);
        await lab(page, (l) => { l.holdReads = true; });
        // Each painted frame as its requestAnimationFrame saw it, or as a ResizeObserver callback
        // of that frame left it (rAF, layout, ResizeObserver, paint). This observer is made after
        // the chat's own, so it runs after them.
        await page.evaluate(() => {
          const view = document.querySelector<HTMLElement>(".chat-view")!;
          const look = () => {
            const bubble = view.querySelector(".chat-sent-waiting-list");
            return { gap: Math.round(view.scrollHeight - view.clientHeight - view.scrollTop), below: bubble === null ? null : Math.round(bubble.getBoundingClientRect().bottom - view.getBoundingClientRect().bottom) };
          };
          const painted: { gap: number; below: number | null }[] = [];
          let frame = look();
          const observer = new ResizeObserver(() => { frame = look(); });
          observer.observe(view.querySelector(".chat-virtual-footer")!);
          let id = 0;
          const tick = () => { painted.push(frame); frame = look(); id = requestAnimationFrame(tick); };
          id = requestAnimationFrame(tick);
          Object.assign(window, { paintedFrames: painted, stopPainted: () => { cancelAnimationFrame(id); observer.disconnect(); painted.push(frame); } });
        });
        const text = "Local follow: the bubble at the end";
        await send(text);
        await page.locator(".chat-sent-waiting-list").waitFor(WAIT);
        await page.waitForFunction(() => (window as unknown as { paintedFrames: { below: number | null }[] }).paintedFrames.filter((frame) => frame.below !== null).length >= 10, undefined, WAIT);
        const painted = await page.evaluate(() => {
          const w = window as unknown as { paintedFrames: { gap: number; below: number | null }[]; stopPainted: () => void };
          w.stopPainted();
          return w.paintedFrames.filter((frame) => frame.below !== null);
        });
        const short = painted.filter((frame) => frame.gap > 1 || frame.below! > 1);
        assert.deepEqual(short, [], `no frame paints the bubble short of the end or under the composer (${JSON.stringify(painted)})`);
        await shot(page, "local-follow-1280-dark-bubble");
        step = "a sent message's bubble is painted at the end: its turn takes its place";
        await lab(page, (l) => l.releaseReads());
        await latestShows(page, text);
        await latestShows(page, REPLY);
        record("a sent message's bubble is painted at the end, wholly above the composer", { frames: painted.length, gaps: [...new Set(painted.map((frame) => frame.gap))] });
      } finally { await releaseAll(); }
      await idle(page);

      try {
        step = "a tall local send after scrolling up stays above the composer";
        await page.setViewportSize({ width: 1088, height: 550 });
        await settled(page);
        const label = "Local follow: a tall send after scrolling up";
        const paragraph = "Please compare the demo recordings and write down what changed in the left and right channels. Keep the raw recordings as they are, and put your notes in a separate document.";
        await composer.fill([label, ...Array.from({ length: 4 }, () => paragraph)].join("\n\n"));
        const view = await page.locator(".chat-view").boundingBox();
        assert.ok(view !== null);
        await page.mouse.move(view.x + view.width / 2, view.y + 30);
        await page.mouse.wheel(0, -280);
        await page.getByRole("button", { name: "Jump to latest", exact: true }).waitFor(WAIT);
        await composer.press("Enter");
        const turn = page.locator("[data-chat-row] .chat-bubble").filter({ hasText: label });
        await turn.waitFor(WAIT);
        const bubble = await turn.evaluate(async (node) => {
          const view = node.closest<HTMLElement>(".chat-view")!;
          for (let frame = 0; frame < 12; frame++) await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
          const bottom = node.getBoundingClientRect().bottom;
          const viewBottom = view.getBoundingClientRect().bottom;
          return { bottom, viewBottom, gap: view.scrollHeight - view.clientHeight - view.scrollTop };
        });
        assert.ok(bubble.bottom <= bubble.viewBottom + 1, `the recorded send stays above the composer: ${JSON.stringify(bubble)}`);
        assert.ok(bubble.gap <= 1, `the chat still follows the end after the send: ${JSON.stringify(bubble)}`);
        await latestShows(page, REPLY);
        record(step, bubble);
      } finally {
        await page.setViewportSize({ width: 1280, height: 800 });
      }
      await idle(page);

      try {
        step = "a tall pending bubble hands off to its recorded turn at the end";
        await page.setViewportSize({ width: 1165, height: 700 });
        await settled(page);
        await lab(page, (l) => { l.holdReads = true; });
        const label = "Local follow: a tall pending bubble";
        const paragraph = "Compare the demo recordings and write down what changed in each channel. Keep the recordings as they are, and put the notes beside the comparison for the next reader.";
        await send([label, ...Array.from({ length: 4 }, () => `${paragraph} ${paragraph}`)].join("\n\n"));
        const pending = page.locator(".chat-sent-waiting-list .chat-bubble").filter({ hasText: label });
        await pending.waitFor(WAIT);
        await frames(page);
        await lab(page, (l) => l.releaseReads());
        await pending.waitFor({ state: "detached", ...WAIT });
        await latestShows(page, label);
        const shown = await geometry(page);
        assert.equal(shown.away, false, "the handoff does not leave a Jump to latest button");
        await latestShows(page, REPLY);
        record(step, { gap: shown.gap });
      } finally {
        await releaseAll();
        await page.setViewportSize({ width: 1280, height: 800 });
      }
      await idle(page);

      try {
        step = "a sent message's bubble holds its place when its turn takes its place";
        record(step, await swapHoldsPlace(page, send, "Local follow: the bubble holds its place"));
      } finally { await releaseAll(); }

      try {
        step = "accepted immediate local send resumes follow: the reader moves away";
        await settled(page);
        await wheelUp(page, 2400);
        const away = await geometry(page);
        assert.ok(away.gap > 400 && away.away, `the reader is away from the end (gap ${away.gap})`);
        await shot(page, "local-follow-1280-dark-away");
        await lab(page, (l) => { l.holdReceipts = true; l.holdReads = true; });
        const text = "Local follow: accepted send";
        await send(text);
        await until(page, "lab.held.length === 1");
        const pending = await geometry(page);
        assert.ok(pending.gap > 400, "nothing moves before the bridge accepted the message");
        step = "accepted immediate local send resumes follow: the accepted receipt brings the view to the end";
        await lab(page, (l) => { l.holdReceipts = false; return l.releaseReceipts(); });
        await page.waitForFunction(() => { const node = document.querySelector<HTMLElement>(".chat-view"); return node !== null && node.scrollHeight - node.clientHeight - node.scrollTop <= 1; }, undefined, WAIT);
        await lab(page, (l) => l.releaseReads());
        step = "accepted immediate local send resumes follow: the published turn is the latest row on screen";
        await latestShows(page, text);
        const latest = await geometry(page);
        await latestShows(page, REPLY);
        const answered = await geometry(page);
        assert.ok(answered.last !== null && latest.last !== null && answered.last.key !== latest.last.key, "the answer is a newer row than the send");
        assert.ok(answered.composerFocused, "the message box keeps the focus");
        await shot(page, "local-follow-1280-dark-latest");
        record("accepted immediate local send resumes follow", { away: away.gap, beforeReceipt: pending.gap, latest: latest.last, answered: answered.last, gap: answered.gap, composerFocused: answered.composerFocused });
      } finally { await releaseAll(); }
      await idle(page);

      try {
        step = "navigation before receipt cancels follow";
        await settled(page);
        await wheelUp(page, 2400);
        await lab(page, (l) => { l.holdReceipts = true; l.holdReads = true; });
        const text = "Local follow: navigated before receipt";
        await send(text);
        await until(page, "lab.held.length === 1");
        await wheelUp(page, 600);
        const chosen = await geometry(page);
        await lab(page, (l) => { l.holdReceipts = false; return l.releaseReceipts(); });
        await lab(page, (l) => l.releaseReads());
        await committed(page, chosen.scrollHeight);
        await page.locator(".chat-new-messages:not(.is-icon)").waitFor(WAIT);
        const after = await geometry(page);
        sameAnchor(chosen, after, "navigation before receipt");
        assert.ok(after.newMessages, "the way back says new messages arrived");
        await shot(page, "local-follow-1280-dark-cancelled");
        record("navigation before receipt cancels follow", { chosen: chosen.anchor, after: after.anchor, gap: after.gap });
      } finally { await releaseAll(); }
      await idle(page);

      for (const [distance, scrollFirst] of [[30, true], [30, false], [200, true], [200, false]] as const) {
        const label = `held thumb dragged ${distance}px, scroll ${scrollFirst ? "before" : "after"} release, cancels follow`;
        try {
          step = label;
          await page.locator(".chat-new-messages").click();
          await latestShows(page, REPLY);
          await settled(page);
          await lab(page, (l) => { l.holdReceipts = true; l.holdReads = true; });
          await send(`Local follow: thumb ${distance} ${scrollFirst ? "scrolled" : "released"} first`);
          await until(page, "lab.held.length === 1");
          await page.locator(".chat-view").evaluate(async (node, [by, scrolledFirst]) => {
            if (!(node instanceof HTMLElement)) throw new Error("Missing chat scroller");
            // what moved the view after the drag, told when it ended at the end (gap 0, twice in CI), timed by the real
            // clock: the drag below moves performance.now by 600 ms
            const trace: string[] = (window as unknown as { thumbTrace: string[] }).thumbTrace = [];
            const clock = performance.now.bind(performance);
            const start = clock();
            const note = (what: string): void => {
              const padding = node.querySelector<HTMLElement>(".chat-transcript-virtual")?.style.paddingBottom ?? "";
              trace.push(`${Math.round(clock() - start)}ms ${what} top=${Math.round(node.scrollTop)} height=${node.scrollHeight} gap=${Math.round(node.scrollHeight - node.clientHeight - node.scrollTop)}${padding ? ` padded=${padding}` : ""}`);
            };
            const scrolled = (): void => note("scroll");
            node.addEventListener("scroll", scrolled);
            let sampled = 0;
            const sample = (): void => {
              note(`frame ${sampled}`);
              if (++sampled < 40) requestAnimationFrame(sample); else node.removeEventListener("scroll", scrolled);
            };
            requestAnimationFrame(sample);
            note("before");
            node.dispatchEvent(new Event("scroll"));
            const bar = node.getBoundingClientRect();
            const pressed = { clientX: bar.left + node.clientWidth, clientY: bar.bottom - 20 };
            node.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, buttons: 1, ...pressed }));
            const letGo = () => node.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, clientX: pressed.clientX, clientY: pressed.clientY - by }));
            // the thumb rests past the 500 ms input window before it is dragged: no pointermove comes
            const now = performance.now.bind(performance);
            Object.defineProperty(performance, "now", { configurable: true, value: () => now() + 600 });
            node.scrollTop -= by;
            if (scrolledFirst) { node.dispatchEvent(new Event("scroll")); letGo(); } else { letGo(); node.dispatchEvent(new Event("scroll")); }
            Reflect.deleteProperty(performance, "now");
            await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
          }, [distance, scrollFirst] as const);
          await frames(page);
          const chosen = await geometry(page);
          if (chosen.gap <= 1) {
            // once its 40 frames are sampled, the trace in time order: each scroll event and frame since the drag
            await page.waitForFunction(() => ((window as unknown as { thumbTrace?: string[] }).thumbTrace?.filter((line) => line.includes(" frame ")).length ?? 0) >= 40, undefined, WAIT).catch(() => undefined);
            const trace = await page.evaluate(() => (window as unknown as { thumbTrace?: string[] }).thumbTrace ?? []);
            assert.fail(`${label}: the drag left the end (gap ${chosen.gap}); since the drag: ${trace.join(" | ")}`);
          }
          await lab(page, (l) => { l.holdReceipts = false; return l.releaseReceipts(); });
          await lab(page, (l) => l.releaseReads());
          await committed(page, chosen.scrollHeight);
          await frames(page);
          const after = await geometry(page);
          assert.ok(after.gap >= chosen.gap - 2, `${label}: the receipt does not take the reader back to the end (gap ${chosen.gap} -> ${after.gap})`);
          record(label, { chosen: chosen.gap, after: after.gap });
        } finally { await releaseAll(); }
        await idle(page);
      }

      try {
        step = "navigation before transcript publication cancels follow";
        await page.locator(".chat-new-messages").click();
        await latestShows(page, REPLY);
        await settled(page);
        await wheelUp(page, 2400);
        await lab(page, (l) => { l.holdReceipts = true; l.holdReads = true; });
        const text = "Local follow: navigated before publication";
        await send(text);
        await until(page, "lab.held.length === 1");
        await lab(page, (l) => { l.holdReceipts = false; return l.releaseReceipts(); });
        await page.waitForFunction(() => { const node = document.querySelector<HTMLElement>(".chat-view"); return node !== null && node.scrollHeight - node.clientHeight - node.scrollTop <= 1; }, undefined, WAIT);
        await wheelUp(page, 900);
        const chosen = await geometry(page);
        await lab(page, (l) => l.releaseReads());
        await committed(page, chosen.scrollHeight);
        await page.locator(".chat-new-messages:not(.is-icon)").waitFor(WAIT);
        const after = await geometry(page);
        sameAnchor(chosen, after, "navigation before publication");
        record("navigation before transcript publication cancels follow", { chosen: chosen.anchor, after: after.anchor, gap: after.gap });
      } finally { await releaseAll(); }
      await idle(page);

      const kept: Record<string, unknown> = {};
      try {
        step = "remote pending refused and hydrated sends preserve place: refused";
        await page.locator(".chat-new-messages").click();
        await latestShows(page, REPLY);
        await settled(page);
        await wheelUp(page, 2400);
        let before = await geometry(page);
        await lab(page, (l) => { l.refuse = "agent_not_ready"; });
        await send("Local follow: refused");
        await page.locator(".composer-note").waitFor(WAIT);
        await until(page, "lab.receipts >= 1 && lab.held.length === 0");
        await frames(page);
        sameAnchor(before, await geometry(page), "refused send");
        assert.equal(await composer.inputValue(), "Local follow: refused", "a refused message stays in the box");
        await lab(page, (l) => { l.refuse = null; });
        kept.refused = true;
        step = "remote pending refused and hydrated sends preserve place: uncertain";

        // uncertain: the bridge could not say whether it was typed. The demo did take it, so the
        // transcript moves; the view does not, and nothing is sent again
        await composer.fill("");
        before = await geometry(page);
        const submits = await lab(page, (l) => l.submits);
        await lab(page, (l) => { l.uncertain = "submit_failed"; });
        await send("Local follow: uncertain");
        await committed(page, before.scrollHeight);
        await page.locator(".composer-note").waitFor(WAIT);
        sameAnchor(before, await geometry(page), "uncertain send");
        assert.equal(await lab(page, (l) => l.submits), submits + 1, "an uncertain message is never sent again by itself");
        await lab(page, (l) => { l.uncertain = null; });
        await idle(page);
        kept.uncertain = true;
        step = "remote pending refused and hydrated sends preserve place: remote";

        await composer.fill("");
        before = await geometry(page);
        await lab(page, (l) => l.remoteSend("Local follow: from another browser"));
        await committed(page, before.scrollHeight);
        sameAnchor(before, await geometry(page), "remote send");
        kept.remote = true;
        step = "remote pending refused and hydrated sends preserve place: queued and Send now";

        await until(page, `lab.status === "working"`);
        before = await geometry(page);
        const delivered = await lab(page, (l) => l.delivered);
        await send("Local follow: queued");
        await until(page, `lab.delivered > ${delivered}`);
        const sendNow = page.getByRole("button", { name: /^Send now: Local follow: queued/ });
        await sendNow.waitFor(WAIT);
        await frames(page);
        sameAnchor(before, await geometry(page), "queued send");
        await sendNow.click();
        await committed(page, before.scrollHeight);
        sameAnchor(before, await geometry(page), "Send now");
        await idle(page);
        kept.queued = true;
        step = "remote pending refused and hydrated sends preserve place: pane switch";

        before = await geometry(page);
        await lab(page, (l) => { l.holdReceipts = true; });
        await send("Local follow: switched away");
        await until(page, "lab.held.length === 1");
        await page.locator(`[data-pane="${OTHER}"]`).first().click();
        await page.waitForFunction((id) => new URL(location.href).searchParams.get("pane") === id, OTHER, WAIT);
        await page.waitForFunction(() => document.querySelectorAll("[data-chat-row]").length > 0, undefined, WAIT);
        await frames(page);
        const other = await geometry(page);
        await lab(page, (l) => { l.holdReceipts = false; return l.releaseReceipts(); });
        await frames(page);
        const otherAfter = await geometry(page);
        assert.equal(otherAfter.scrollTop, other.scrollTop, "the other pane is not moved by an earlier pane's receipt");
        const served = await lab(page, (l) => l.readsServed);
        await page.locator(`[data-pane="${PANE}"]`).first().click();
        await page.waitForFunction((id) => new URL(location.href).searchParams.get("pane") === id, PANE, WAIT);
        await page.waitForFunction(() => document.querySelectorAll("[data-chat-row]").length > 3, undefined, WAIT);
        await until(page, `lab.readsServed > ${served}`);
        await frames(page);
        const back = await geometry(page);
        assert.ok(back.gap > 200, `the remembered place is hydrated, not the end (gap ${back.gap})`);
        assert.equal(back.anchor?.text, before.anchor?.text, "the remembered top row comes back");
        await idle(page);
        kept.paneSwitch = { other: other.scrollTop, otherAfter: otherAfter.scrollTop, back: back.anchor };
        step = "remote pending refused and hydrated sends preserve place: reconnect";

        // a reconnect before the receipt: the old connection's answer never arrives, nothing is
        // sent again by itself, and the view stays
        await composer.fill("");
        before = await geometry(page);
        const sentBefore = await lab(page, (l) => l.submits);
        await lab(page, (l) => { l.holdReceipts = true; });
        await send("Local follow: reconnect");
        await until(page, "lab.held.length === 1");
        await lab(page, (l) => l.dropConnection());
        await page.locator(".conn-live").waitFor({ state: "attached", ...WAIT });
        await lab(page, (l) => { l.holdReceipts = false; return l.releaseReceipts(); });
        await frames(page);
        sameAnchor(before, await geometry(page), "reconnect");
        assert.equal(await lab(page, (l) => l.submits), sentBefore + 1, "nothing is sent again after the reconnect");
        kept.reconnect = true;
        await shot(page, "local-follow-1280-dark-kept");
        record("remote pending refused and hydrated sends preserve place", kept);
      } finally { await releaseAll(); }

      assert.deepEqual(errors, []);
    } finally { await desktop.close(); }

    const phone = await newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    try {
      const { page, errors } = await openChat(phone, url);
      const composer = page.getByRole("textbox", { name: "Message", exact: true });
      const send = async (text: string): Promise<void> => {
        await composer.fill(text);
        await page.getByRole("button", { name: "Send message", exact: true }).tap();
      };
      step = "390px touch: a sent message's bubble holds its place when its turn takes its place";
      try {
        record(step, await swapHoldsPlace(page, send, "Local follow: a phone send holds its place"));
      } finally { await lab(page, (l) => l.releaseReads()); }
      assert.deepEqual(errors, []);
    } finally { await phone.close(); }
  });
} catch (error) {
  console.error(`FAIL at step: ${step}`);
  throw error;
} finally {
  if (evidence) writeFileSync(join(evidence, "chat-local-send-follow.json"), `${JSON.stringify({ results }, null, 2)}\n`);
}
