import { equal, ok } from "node:assert/strict";
import type { Entry, Work } from "../../../packages/wire/v1.ts";
import { talk } from "./shop.ts";
import { box, gone, inView, leftBelow, rest, see, until, type Ways } from "./ways.ts";

const DESK = { size: { width: 1280, height: 800 }, device: { platform: "Linux x86_64", touch: 0 } } as const;

/** What the chat does while somebody reads in it and writes to it. */
export const READING_WAYS: Ways = {
  "an answer that the page asked for over a line that was dead comes as soon as there is another one": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    await open();
    await see(page.getByRole("log"));
    await Bun.sleep(500);
    const asks = (): number => pc.came.filter((path) => path.startsWith("/v1/panes/pay/chat")).length, before = asks();
    // the last word that comes over the line says that there is more, and the question for that never arrives
    pc.hung = true;
    pc.say("pay", { type: "text", id: "late", at: Date.now(), text: "All of them pass now." });
    await until(() => asks() > before);
    pc.silences += 1;
    pc.hung = false;
    const from = performance.now();
    await page.getByText("All of them pass now.").waitFor({ timeout: 25_000 });
    const ms = performance.now() - from;
    // so long it takes until the page is sure that the line is dead
    ok(ms < 9_000, `The answer came after ${Math.round(ms)} ms`);
  } },
  "a message that the agent keeps until its jobs are over says that it waits, for as long as that takes, and stands once as it has it": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.change("pay", { status: "done", since: Date.now() - 60_000, agent: { id: "agy", name: "Antigravity" }, backgroundCount: 2 });
    pc.chats.set("pay", [{ type: "user", id: "a", at: Date.now() - 120_000, text: "Run the tests", files: [] }, { type: "text", id: "b", at: Date.now() - 60_000, text: "They run in the background." }]);
    pc.onMessage = () => { pc.waits.add("pay"); };
    await page.clock.install();
    await open();
    await box(page).fill("Then push it");
    await page.getByRole("button", { name: "Send", exact: true }).tap();
    await until(() => pc.typed.length === 1);
    const mine = page.locator(".mine", { hasText: "Then push it" });
    for (let i = 0; i < 6; i++) { await page.clock.fastForward("00:12"); await Bun.sleep(300); }
    await see(mine.getByText("Waits its turn"));
    equal(await page.getByText("Not in the conversation.").count(), 0);
    pc.waits.delete("pay");
    pc.say("pay", { type: "user", id: "c", at: Date.now(), text: "Then push it", files: [] });
    await gone(mine);
    equal(await page.getByRole("log").getByText("Then push it").count(), 1);
  } },
  ...Object.fromEntries(([["on a phone", {}, 0], ["on a PC", DESK, 0], ["on a phone in the largest letters", {}, 24], ["on a PC in the largest letters", DESK, 24]] as const).map(([where, how, letters]) => [`a message that was just sent stands still ${where}, whatever is said of it until the agent has it (#5535)`, { ...how, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    if (letters) await page.addInitScript(`localStorage["ovis:settings"] = '{"chatFontSize":${letters}}'`);
    pc.chats.set("pay", talk(...Array.from({ length: 30 }, (_, i) => ({ type: i % 5 === 0 ? "user" as const : "text" as const, text: `Line ${i}. ${"More words of it. ".repeat(i % 7)}` }))));
    await page.clock.install();
    await open();
    await see(page.getByText("Line 29."));
    let n = 0;
    for (const status of ["idle", "working"] as const) for (const late of letters ? [5_000] : [0, 5_000]) for (const more of ["", "It goes on for some lines, as somebody has much to say. ".repeat(6).trim(), "One\n\ntwo\n\nthree"]) {
      const text = `Message ${n += 1}. ${more}`.trim(), mine = page.locator(".me").last(), at: number[] = [], look = async (): Promise<void> => { at.push(Math.round((await mine.boundingBox())!.y)); };
      pc.change("pay", { status, since: Date.now() - 60_000 });
      pc.delayMs = late > 0 ? 700 : 0;
      await box(page).fill(text);
      await page.getByRole("button", { name: "Send", exact: true }).click();
      await until(async () => (await mine.innerText()).startsWith(`Message ${n}.`));
      await page.clock.runFor(300);
      await look();
      // until then it could be taken back, and the button for that needs its room: the page's clock is faster than what it writes down
      await until(() => pc.came.filter((path) => path === "/v1/panes/pay/message").length === n);
      // by now it is told that it is on its way, or waits
      await page.clock.runFor(2_500);
      await look();
      // there is room for all of that
      const words = page.locator(".mine .passing").last(), told = await words.innerText() === "" ? null : (await words.boundingBox())!, edge = (await page.locator(".composer").boundingBox())!.y;
      ok(told ? told.y + told.height <= edge + 1 : late === 0, told ? `${status}, ${text.length} letters: what is said ends at ${told.y + told.height}, over the edge at ${edge} px` : "Nothing is said of it");
      pc.delayMs = 0;
      await until(() => pc.typed.length === n);
      await page.clock.runFor(late + 300);
      await look();
      pc.say("pay", { type: "user", id: `said${n}`, at: Date.now(), text, files: [] });
      await gone(page.locator(".mine"));
      await page.clock.runFor(300);
      await look();
      if (letters && status === "idle") {
        const awaits = page.getByText("Waiting for a reply…");
        await page.clock.runFor(2_500);
        await see(awaits);
        const { y, height } = (await awaits.boundingBox())!;
        ok(y + height <= edge + 1, `That a reply is awaited ends at ${y + height}, over the edge at ${edge} px`);
      }
      ok(Math.max(...at) - Math.min(...at) <= 1, `${status}, ${late} ms, ${text.length} letters: it stood at ${at.join(", ")} px`);
      pc.say("pay", { type: "text", id: `answer${n}`, at: Date.now(), text: `Done with ${n}.`, ends: true });
      await see(page.getByText(`Done with ${n}.`));
    }
  } }] as const)),
  "what a finger rests on at the end of a chat stays under it, whatever comes in meanwhile, and once it is off again the end is followed as before (#5530)": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.change("pay", { status: "working", since: Date.now() - 60_000 });
    pc.another("pay", talk({ type: "user", text: "Go on" }, ...Array.from({ length: 40 }, (_, i) => ({ type: "text" as const, text: `Line ${i}.` }))));
    const scroller = page.locator(".chat .scroller");
    await open();
    await see(page.getByText("Line 39."));
    await until(async () => await leftBelow(scroller) === 0);
    const tell = (what: Element, type: string): void => { what.dispatchEvent(Object.assign(new Event(type, { bubbles: true }), { touches: type === "touchstart" ? [{ target: what }] : [] })); };
    let n = 0;
    const lines = (count: number): string => Array.from({ length: count }, (_, i) => `Word ${n}.${i}.`).join("\n\n"), entry = (more: object): Entry => ({ id: `in${n += 1}`, at: Date.now(), ...more }) as Entry;
    const comes: readonly (() => string)[] = [
      () => { const all = entry({ type: "text", text: lines(1) }); pc.say("pay", all); return `Word ${n - 1}.0.`; }, () => { pc.say("pay", entry({ type: "text", text: lines(30) })); return `Word ${n - 1}.29.`; },
      () => { pc.say("pay", entry({ type: "tool", name: "Bash", summary: `bun test ${n}`, ok: null, detail: true })); return `bun test ${n - 1}`; }, () => { pc.say("pay", entry({ type: "user", text: `Said ${n} elsewhere`, files: [] })); return `Said ${n - 1} elsewhere`; },
      // the line that says what it does goes, and with it what the finger is on
      () => { pc.change("pay", { status: "done", since: Date.now() }); pc.say("pay", entry({ type: "text", text: lines(3), ends: true })); return `Word ${n - 1}.2.`; },
    ];
    for (const [i, come] of comes.entries()) {
      const on = (await page.locator(".chat .row").filter({ hasText: i === comes.length - 1 ? /Said/ : /\S/ }).last().elementHandle())!, read = await page.locator(".chat .row").nth(-2).elementHandle(), top = async (): Promise<number> => Math.round((await read!.boundingBox())!.y);
      const before = await top();
      await on.evaluate(tell, "touchstart");
      await page.getByText(come()).last().waitFor({ state: "attached" });
      await Bun.sleep(250);
      const during = await top();
      ok(Math.abs(during - before) <= 1, `${i}: it moved by ${during - before} px under the finger`);
      await on.evaluate(tell, "touchend");
      await until(async () => await leftBelow(scroller) === 0);
    }
  } },
  "a line near the beginning of a chat stays under the finger that comes down on it, though what stands over it has only just turned out higher (#8899)": { on: "webkit", async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.chats.set("pay", talk({ type: "user", text: Array.from({ length: 12 }, (_, n) => `Row ${n}`).join("\n") }, { type: "tool", name: "Bash", summary: "bun test", ok: true }, { type: "text", text: Array.from({ length: 30 }, (_, n) => `Point ${n}`).join("\n\n"), ends: true }));
    await open();
    const log = page.getByRole("log"), step = log.getByRole("button", { name: "bun test" });
    await see(log.getByText("Point 29"));
    await page.locator(".chat .scroller").evaluate((box) => { box.scrollTop = -box.scrollHeight; });
    await rest(step);
    const moved = await step.evaluate(async (step) => {
      const first = step.closest(".scroller")!.querySelector<HTMLElement>(".row")!, top = (): number => step.getBoundingClientRect().top, before = top(), at: number[] = [];
      const tell = (type: string): void => { step.dispatchEvent(Object.assign(new Event(type, { bubbles: true }), { touches: type === "touchstart" ? [{ target: step }] : [] })); };
      // no picture has this yet
      first.style.paddingBottom = "40px";
      tell("touchstart");
      for (let n = 0; n < 4; n++) { at.push(Math.round(top() - before)); await new Promise((done) => { requestAnimationFrame(() => { setTimeout(done); }); }); }
      tell("touchend");
      return at;
    });
    ok(moved.every((by) => Math.abs(by) <= 1), `It moved by ${moved.join(", ")} px`);
  } },
  "a tap at the end of a chat comes to what the finger came down on though more is said meanwhile (#8899)": { on: "chromium", async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.change("pay", { status: "working", since: Date.now() - 60_000 });
    pc.another("pay", talk({ type: "user", text: "Go on" }, ...Array.from({ length: 30 }, (_, i) => ({ type: "text" as const, text: `Line ${i}.` })), { type: "tool", name: "Bash", summary: "bun test", ok: true, detail: true }, { type: "text", text: "It runs." }));
    await open();
    const log = page.getByRole("log"), step = log.getByRole("button", { name: "bun test" }), finger = await page.context().newCDPSession(page);
    await see(log.getByText("It runs."));
    await until(async () => await leftBelow(page.locator(".chat .scroller")) === 0);
    const { x, y, width, height } = (await step.boundingBox())!;
    await finger.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: x + width / 2, y: y + height / 2 }] });
    pc.say("pay", { type: "text", id: "more", at: Date.now(), text: Array.from({ length: 6 }, (_, n) => `More ${n}.`).join("\n\n") });
    await log.getByText("More 5.").waitFor({ state: "attached" });
    await finger.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await until(async () => await step.getAttribute("aria-expanded") === "true").catch(() => { throw new Error("The tap came to nothing"); });
  } },
  ...Object.fromEntries([["on a phone", {}], ["on a PC", DESK]].map(([where, how]) => [`${where as string} a device that may only watch sees all of what goes on there that the one that writes does, and nothing to press that it may not (#3618)`, { ...how as object, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.change("pay", { status: "working" });
    const from = Date.now() - 600_000, task = (id: string, state: "runs" | "done" | "failed"): Work["tasks"][number] => ({ id, title: `Job ${id}`, state, began: from, ended: state === "runs" ? null : from + 5_000, kind: "command" });
    const plan: Work["plan"] = [{ title: "Look", state: "done", began: from, ended: from + 1_000 }, { title: "Mend", state: "now", began: from + 1_000, ended: null }], goal = { text: "All of the tests pass", state: "active" as const };
    const handed: Work["handed"] = [{ id: "h1", out: true, pane: "count", agent: { id: "codex", name: "Codex" }, title: "Count the bolts", state: "sent", began: from, ended: null }];
    await page.addInitScript(`localStorage["ovis:show-delegated-tasks"] = "true"`);
    for (const work of [{ tasks: [task("a", "runs")], plan: [] }, { tasks: [], plan }, { tasks: [task("b", "failed"), task("c", "done")], plan, goal }, { tasks: [], plan: [], handed }] satisfies Work[]) {
      pc.work.set("pay", work);
      const seen: string[] = [];
      for (const watch of [false, true]) {
        pc.watch = watch;
        await open();
        if (watch) await see(page.getByText("This device can only watch.")); else await see(box(page));
        const chip = page.locator("form, footer").getByRole("button", { name: /^(?:Plan: 1 of 2|1 background task|1 delegated)/ }).first();
        await see(chip);
        const label = await chip.getAttribute("aria-label");
        await chip.click();
        const list = page.getByRole("dialog").filter({ hasText: /Job|Look|Count the bolts/ });
        await see(list);
        // how long it has gone on for grows meanwhile
        seen.push(`${label}: ${(await list.innerText()).replace(/\d+[hms]\b/g, "").replace(/\s+/g, " ")}`);
        if (watch) equal(await list.getByRole("button", { name: /^Cancel task/ }).count(), 0);
        await page.keyboard.press("Escape");
      }
      equal(seen[1], seen[0]);
    }
  } }] as const)),
  "the reply to a message is told as awaited for as long as nothing tells that its agent works, and nothing moves for that": { async walk({ page, pc, open }) {
    pc.change("count", { agent: { id: "hermes", name: "Hermes" }, status: "idle", since: Date.now() - 60_000 });
    pc.another("count", talk({ type: "user", text: "count them" }, { type: "text", text: "There are 12." }));
    await open("/pane/count");
    const log = page.getByRole("log"), awaits = log.getByText("Waiting for a reply…"), works = log.getByText("Working…");
    const say = async (text: string): Promise<number> => {
      const n = pc.typed.length;
      await box(page).fill(text);
      await page.getByRole("button", { name: "Send", exact: true }).tap();
      await until(() => pc.typed.length === n + 1);
      pc.say("count", { type: "user", id: text, at: Date.now(), text, files: [] });
      await gone(page.locator(".mine"));
      return (await log.getByText(text, { exact: true }).boundingBox())!.y;
    };
    const at = await say("And the bolts?");
    await see(awaits);
    equal((await log.getByText("And the bolts?", { exact: true }).boundingBox())!.y, at);
    pc.change("count", { status: "working", since: Date.now() });
    await see(works);
    equal(await awaits.count(), 0);
    // stopped before it said a word: nothing comes any more
    pc.change("count", { status: "idle", since: Date.now() });
    await gone(works);
    await Bun.sleep(2_500);
    equal(await awaits.count(), 0);
    await say("Count the bolts");
    await see(awaits);
    pc.say("count", { type: "text", id: "bolts", at: Date.now(), text: "There are 40 bolts.", ends: true });
    await see(log.getByText("There are 40 bolts."));
    equal(await awaits.count(), 0);
    // nobody can tell whether anything comes of a command
    await say("/model");
    await Bun.sleep(2_500);
    equal(await awaits.count(), 0);
  } },
  ...Object.fromEntries([360, 520, 800].map((height) => [`whoever closes something long at the end of a chat stays there and goes on with what comes, in a window ${height} px high (#4991)`, { ...DESK, size: { width: 1100, height }, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.change("pay", { status: "idle" });
    const scroller = page.locator(".chat .scroller"), less = page.getByRole("button", { name: "Show less" }), lines = (n: number): string => Array.from({ length: n }, (_, i) => `const n${i} = ${i};`).join("\n");
    pc.details.set("ran", { given: { command: "bun test" }, answer: lines(90) });
    const long = (text: string, ...after: Parameters<typeof talk>): Entry[] => talk({ type: "user", text: "Show it." }, { type: "text", text }, ...after);
    const all: { what: string; entries: Entry[]; opens: RegExp }[] = [
      ...[40, 120].flatMap((n) => ["", "\n\nThe last words."].map((after) => ({ what: `${n} lines of code${after && ", and words after them"}`, entries: long(`Here it is.\n\n\`\`\`ts\n${lines(n)}\n\`\`\`${after}`), opens: /Show all/ }))),
      { what: "a message of one's own", entries: long("Yes?", { type: "user", text: Array.from({ length: 60 }, (_, i) => `Point ${i} of it.`).join("\n\n") }), opens: /Show full message/ },
    ];
    for (const [at, { what, entries, opens }] of all.entries()) {
      pc.another("pay", entries);
      if (at === 0) await open();
      await page.getByRole("button", { name: opens }).click();
      await see(less);
      await scroller.evaluate((box) => { box.scrollTo(0, box.scrollHeight); });
      await until(async () => await leftBelow(scroller) < 1);
      await less.click();
      await gone(less);
      await Bun.sleep(300);
      ok(await leftBelow(scroller) < 1, `${what}: ${Math.round(await leftBelow(scroller))} px are below`);
      pc.say("pay", { type: "text", id: `next${at}`, at: Date.now(), text: "It goes on.", ends: true });
      await see(page.getByText("It goes on."));
      await until(async () => await leftBelow(scroller) < 1);
    }
  } }] as const)),
  "the commands and skills that a message calls stand out in it and nothing else does, also as it goes, and at once where the chat is opened again": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.commands = [{ name: "review-cart", about: "Look at the cart", inside: true }, { name: "tidy", about: "Tidy up", sign: "$", inside: true }, { name: "model", about: "Choose a model" }];
    pc.another("pay", talk({ type: "user", text: "/review-cart the totals, then $tidy them, not `/review-cart` or /review-cart/a.ts, for $5 and no /model" }, { type: "text", text: "I ran /review-cart." }, { type: "user", text: "/model opus" }, { type: "text", text: "Done." }));
    const marks = (): Promise<string[]> => page.evaluate(() => [...CSS.highlights.get("called") ?? []].map(String)), all = ["/review-cart", "$tidy", "/model"];
    const goes = (to: string): Promise<void> => page.evaluate((to) => { history.pushState(null, "", to); dispatchEvent(new PopStateEvent("popstate")); }, to);
    await page.clock.install();
    await open();
    await until(async () => (await marks()).join() === all.join());
    await box(page).fill("Now $tidy it");
    await page.getByRole("button", { name: "Send", exact: true }).tap();
    await until(async () => (await marks()).join() === [...all, "$tidy"].join());
    pc.say("pay", { type: "user", id: "now", at: Date.now(), text: "Now $tidy it", files: [] });
    await gone(page.locator(".mine"));
    equal((await marks()).join(), [...all, "$tidy"].join());
    await goes("/pane/count");
    await until(async () => (await marks()).length === 0);
    // by now it asks for them again, and hears nothing
    await page.clock.fastForward("02:00");
    await page.route("**/commands", () => {});
    await goes("/pane/pay");
    await see(page.getByText("Done."));
    equal((await marks()).join(), [...all, "$tidy"].join());
  } },
  "beside a wide chat stands a line for each message of one's own, says which one is read, shows its words and leads there, and none where there is no room (#2757, #1289)": { ...DESK, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const asked = (n: number): Entry[] => talk(...Array.from({ length: n }, (_, i) => [{ type: "user" as const, text: `Question ${i + 1}?` }, { type: "text" as const, text: `Answer ${i + 1}. ${"It goes on for a while. ".repeat(90)}` }]).flat());
    const map = page.getByRole("navigation", { name: "Your messages" }), lines = map.getByRole("button"), log = page.getByRole("log");
    const now = (): Promise<number> => lines.evaluateAll((all) => all.findIndex((one) => one.getAttribute("aria-current") === "true"));
    pc.another("pay", asked(12));
    await open();
    await until(async () => await lines.count() === 12 && await now() === 11);
    const words = (await log.getByText("Question 12?").boundingBox())!;
    await lines.nth(2).hover();
    await see(map.getByText("Question 3?"));
    await lines.nth(2).click();
    await until(async () => await inView(log.getByText("Question 3?")) && await now() === 2);
    await page.mouse.move(700, 400);
    await gone(map.getByText("Question 3?"));
    await lines.nth(2).focus();
    await page.keyboard.press("ArrowDown");
    await see(map.getByText("Question 4?"));
    await page.keyboard.press("Enter");
    await until(async () => await inView(log.getByText("Question 4?")) && await now() === 3);
    // whoever scrolls hears of it too, also with the mouse on the map itself
    await lines.nth(6).hover();
    for (let i = 0; i < 40 && await now() < 5; i++) { await page.mouse.wheel(0, 120); await Bun.sleep(30); }
    ok(await now() >= 5, `It stayed at ${await now()}`);
    await page.setViewportSize({ width: 900, height: 800 });
    await gone(map);
    await page.setViewportSize({ width: 1280, height: 260 });
    await until(async () => await lines.count() === 12 || await map.count() === 0);
    await page.setViewportSize({ width: 1280, height: 800 });
    await see(map);
    pc.another("pay", asked(3));
    await gone(map);
    // it takes no room of the words
    equal((await log.getByText("Question 3?").boundingBox())!.x + (await log.getByText("Question 3?").boundingBox())!.width, words.x + words.width);
  } },
  ...Object.fromEntries(["en", "ko", "ja", "zh"].map((language) => [`a chat that is only the text of its terminal says why and leads there, in the words of "${language}"`, { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.unread.add("pay");
    await page.addInitScript(`localStorage["ovis:settings"] = ${JSON.stringify(JSON.stringify({ language }))}`);
    const said = new Set<string>(), line = page.getByRole("log").locator("p", { has: page.locator('a[href$="/terminal"]') });
    pc.why = "none";
    await open();
    await see(line);
    for (const why of ["none", "elsewhere", "agent", "cloud", "unsure", "unreadable"] as const) {
      pc.why = why;
      pc.change("pay", { chat: `why.${why}` });
      // each has a sentence of its own
      await until(async () => !said.has(await line.innerText()));
      const explanation = await line.innerText();
      if (why === "cloud") {
        const cloud: Record<string, string> = { en: "in the cloud", ko: "클라우드", ja: "クラウド", zh: "云端" };
        ok(explanation.includes(cloud[language]!), explanation);
      }
      said.add(explanation);
      ok(await line.evaluate((one) => one.scrollWidth <= one.clientWidth), `${why}: it is wider than the chat`);
    }
    await line.locator("a").click();
    await until(() => page.url().endsWith("/terminal"));
  } }] as const)),
};
