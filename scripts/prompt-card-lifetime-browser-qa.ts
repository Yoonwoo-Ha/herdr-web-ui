import assert from "node:assert/strict";
import type { Page } from "playwright-core";
import { CONTENT_SECURITY_POLICY } from "../server/static.ts";
import { copilotQuestion } from "../server/dialogs/copilot-question.ts";
import { publicPrompt } from "../server/dialogs/shared.ts";
import type { InteractivePrompt } from "../shared/protocol.ts";
import { withViteFixtureBrowser } from "./fixture-browser-harness.ts";

const question = (id: string, text: string): InteractivePrompt => ({
  id, agent: "claude", kind: "question", title: "Question", question: text, body: null,
  options: [{ label: "Yes", description: null }, { label: "No", description: null }, { label: "Type something.", description: null }],
  multi_select: false, custom_option_index: 2,
});

let answer: { prompt: InteractivePrompt | null } | "fail" = { prompt: null };
// each waiter is told when the server answered that read
let readWaiters: Array<(at: number) => void> = [];
const nextRead = (): Promise<number> => new Promise((resolve) => { readWaiters.push(resolve); });
let heldAnswer: { arrived: () => void; release: Promise<void>; refuse?: boolean } | null = null;
const turns = [{ role: "assistant", ts: new Date(Date.now() - 60_000).toISOString(), parts: [{ kind: "text", text: "Let me ask first." }] }];

await withViteFixtureBrowser({
  tempPrefix: "ovis-prompt-lifetime-",
  fixture: "scripts/prompt-card-lifetime-fixture.tsx",
  headers: { "content-security-policy": CONTENT_SECURITY_POLICY },
  fetch(request, { pathname }) {
    if (pathname === "/api/pane/prompt") {
      const response = answer === "fail" ? Response.json({ error: "unavailable" }, { status: 503 }) : Response.json({ ...answer, outcomes: [] });
      const waiters = readWaiters, at = performance.now(); readWaiters = [];
      queueMicrotask(() => { for (const wake of waiters) wake(at); });
      return response;
    }
    if (pathname === "/api/pane/conversation") return Response.json({ source: request.headers.get("referer")?.includes("agent=copilot") ? "copilot-transcript" : "claude-transcript", cursor: null, turns });
    if (pathname === "/api/pane/prompt/answer" && heldAnswer !== null) {
      const held = heldAnswer; heldAnswer = null; held.arrived();
      return held.release.then(() => held.refuse ? Response.json({ error: { code: "prompt_changed", message: "changed" } }, { status: 409 }) : Response.json({ ok: true }));
    }
    if (pathname === "/api/pane/commands") return Response.json({ commands: [] });
    if (pathname.startsWith("/api/")) return Response.json({ error: "not_found" }, { status: 404 });
    return null;
  },
}, async ({ origin, openPage }) => {
  const open = (run: (page: Page) => Promise<void>, query = "") =>
    openPage({ url: origin + query, width: 1280, height: 800, language: "en", timeoutMs: 10_000, checkErrors: true }, ({ page }) => run(page));
  const setChat = (page: Page, props: Record<string, unknown>) => page.evaluate((next) => (window as unknown as { setChat: (p: unknown) => void }).setChat(next), props);
  const card = (page: Page) => page.locator(".prompt-card");
  const unmount = async (page: Page): Promise<void> => { await setChat(page, { mounted: false }); await card(page).waitFor({ state: "detached" }); };
  const failed: string[] = [];
  const scenario = async (name: string, run: () => Promise<void>): Promise<void> => {
    if (process.argv.includes("--copilot-questions") && name !== "Copilot live questions") return;
    try { await run(); } catch (error) { failed.push(`${name}: ${error instanceof Error ? error.message : String(error)}`); console.log(`FAIL ${name}`); }
  };

  await scenario("Copilot live questions", async () => {
    const project = (id: string, text: string) => {
      const rule = "─".repeat(60);
      const screen = [rule, " Copilot needs information.", ` ${text}`, "", " Choose one:",
        " ❯ Blue", "   Green", "   Other (type your answer)", "",
        " ↑/↓ select · enter accept · ctrl+d decline · esc cancel", rule].join("\n");
      const parsed = copilotQuestion(screen, id);
      assert.ok(parsed, "real reader recognizes the synthetic native panel");
      return publicPrompt(parsed);
    };
    const first = project("call-1", "Which color?");
    const stale = project("call-2", "Which old color?");
    const replacement = project("call-3", "Which replacement color?");
    answer = { prompt: first };
    await open(async (page) => {
      const posts: unknown[] = [];
      await page.route("**/api/pane/prompt/answer", async route => {
        posts.push(route.request().postDataJSON());
        if (posts.length === 2) {
          answer = { prompt: replacement };
          await route.fulfill({ status: 409, json: { error: { code: "prompt_changed", message: "changed" } } });
        } else {
          answer = { prompt: posts.length === 1 ? stale : null };
          await route.fulfill({ json: { ok: true } });
        }
      });
      const shown = card(page), green = shown.getByRole("button", { name: /Green/ });
      const custom = shown.locator(".prompt-card-custom input");
      await shown.getByText(first.question!).waitFor();
      assert.equal(await custom.count(), 0, "Other stays in Terminal");
      await green.click();
      await shown.getByText(stale.question!).waitFor();
      await green.click();
      await shown.getByText(replacement.question!).waitFor();
      assert.equal(await custom.count(), 0);
      await shown.getByRole("button", { name: /Blue/ }).click();
      await shown.waitFor({ state: "detached" });
      await unmount(page);
      await setChat(page, { mounted: true });
      await nextRead().then(nextRead);
      assert.equal(await shown.count(), 0, "answered card stays gone after remount and polling");
      assert.deepEqual(posts, [
        { pane_id: "w1:p1", prompt_id: first.id, option_index: 1 },
        { pane_id: "w1:p1", prompt_id: stale.id, option_index: 1 },
        { pane_id: "w1:p1", prompt_id: replacement.id, option_index: 0 },
      ], "only explicit card actions POST; no answer replay on replacement or remount");
      console.log("PASS Copilot Chat card: named choices only, stale answer refused; exactly 3 POSTs after remount and polling");
    }, "?agent=copilot");
  });

  await scenario("another session's card", async () => {
    answer = { prompt: question("a", "SESSION-A: deploy the old branch?") };
    await open(async (page) => {
      await card(page).getByText("SESSION-A: deploy the old branch?").waitFor();
      await unmount(page);
      answer = "fail";
      const twoReads = nextRead().then(nextRead);
      await setChat(page, { mounted: true, agentSession: "session-b" });
      assert.equal(await card(page).count(), 0, "no card from the session before at mount");
      await twoReads;
      assert.equal(await card(page).count(), 0, "still no card from the session before after 2 failed reads");
      answer = { prompt: question("b", "SESSION-B: run the tests?") };
      await card(page).getByText("SESSION-B: run the tests?").waitFor();
      await unmount(page);
      answer = "fail";
      await setChat(page, { mounted: true });
      assert.equal(await card(page).getByText("SESSION-B: run the tests?").count(), 1, "the same session's card draws again at mount");
      const reread = nextRead();
      await setChat(page, { agentSession: "session-c" });
      await reread;
      assert.equal(await card(page).count(), 0, "no card from the session before after a session change while shown");
      console.log("PASS a pane back on another session shows no card from the session before");
    });
  });

  await scenario("typed offline", async () => {
    answer = { prompt: question("c", "Which branch?") };
    await open(async (page) => {
      await card(page).getByText("Which branch?").waitFor();
      await setChat(page, { connected: false });
      await card(page).locator(".prompt-card-custom input").fill("my offline answer");
      answer = { prompt: null };
      await setChat(page, { connected: true });
      await card(page).waitFor({ state: "detached" });
      const draft = await page.evaluate(() => (window as unknown as { composerDraft: () => string }).composerDraft());
      assert.equal(draft, "my offline answer", "the typed answer is the composer's draft");
      console.log("PASS an answer typed offline survives as the composer's draft");
    });
  });

  await scenario("typed before the Terminal lens", async () => {
    answer = { prompt: question("e", "Which remote?") };
    await open(async (page) => {
      await card(page).getByText("Which remote?").waitFor();
      await card(page).locator(".prompt-card-custom input").fill("upstream please");
      await unmount(page);
      await setChat(page, { mounted: true });
      assert.equal(await card(page).locator(".prompt-card-custom input").inputValue(), "upstream please", "the card drawn again keeps the typed text");
      await unmount(page);
      answer = { prompt: null };
      const read = nextRead();
      await setChat(page, { mounted: true });
      await read;
      await page.waitForFunction(() => (window as unknown as { composerDraft: () => string }).composerDraft() === "upstream please");
      assert.equal(await card(page).count(), 0);
      console.log("PASS an answer typed before the Terminal lens survives as the composer's draft");
    });
  });

  await scenario("answer sent while the question goes", async () => {
    answer = { prompt: question("f", "Which feature branch?") };
    await open(async (page) => {
      await card(page).getByText("Which feature branch?").waitFor();
      let release = (): void => {};
      const arrived = new Promise<void>((resolve) => { heldAnswer = { arrived: resolve, release: new Promise((done) => { release = done; }) }; });
      const input = card(page).locator(".prompt-card-custom input");
      await input.fill("feature-x");
      await input.press("Enter");
      await arrived;
      answer = { prompt: null };
      await nextRead();
      await card(page).waitFor({ state: "detached" });
      release();
      await page.waitForFunction(() => !document.querySelector(".prompt-card"));
      const draft = await page.evaluate(() => (window as unknown as { composerDraft: () => string }).composerDraft());
      assert.equal(draft, "", "a sent answer does not come back as a draft");
      console.log("PASS an answer sent while its question goes is not put back as a draft");
    });
  });

  await scenario("same question in another session", async () => {
    answer = { prompt: question("g", "Which branch?") };
    await open(async (page) => {
      const input = card(page).locator(".prompt-card-custom input");
      await card(page).getByText("Which branch?").waitFor();
      await input.fill("session A answer");
      await unmount(page);
      await setChat(page, { mounted: true, agentSession: "session-b" });
      await card(page).getByText("Which branch?").waitFor();
      assert.equal(await input.inputValue(), "", "session B's card does not get session A's text");
      await page.waitForFunction(() => (window as unknown as { composerDraft: () => string }).composerDraft() === "session A answer");
      console.log("PASS text typed in one session goes to the draft, not to the same question in another");
    });
  });

  await scenario("refused late", async () => {
    answer = { prompt: question("h", "Which tag?") };
    await open(async (page) => {
      const input = card(page).locator(".prompt-card-custom input");
      await card(page).getByText("Which tag?").waitFor();
      let release = (): void => {};
      const arrived = new Promise<void>((resolve) => { heldAnswer = { arrived: resolve, refuse: true, release: new Promise((done) => { release = done; }) }; });
      await input.fill("old answer");
      await input.press("Enter");
      await arrived;
      await unmount(page);
      await setChat(page, { mounted: true });
      await input.fill("new answer");
      release();
      const read = nextRead();
      answer = { prompt: null };
      await read;
      await page.waitForFunction(() => (window as unknown as { composerDraft: () => string }).composerDraft().includes("new answer"));
      const draft = await page.evaluate(() => (window as unknown as { composerDraft: () => string }).composerDraft());
      assert.ok(draft.includes("old answer") && draft.includes("new answer"), `both texts are kept (${JSON.stringify(draft)})`);
      console.log("PASS a refused answer that comes back late keeps both its text and the newer one");
    });
  });

  await scenario("blocked edge", async () => {
    answer = { prompt: null };
    const mounted = nextRead();
    await open(async (page) => {
      await mounted;
      const first = nextRead();
      await setChat(page, { agentStatus: "blocked" });
      const edgeRead = await first;
      answer = { prompt: question("d", "Deploy now?") };
      const again = nextRead();
      await card(page).getByText("Deploy now?").waitFor();
      // timed between the two reads' arrival at the server, so a loaded runner's page and test steps do not count:
      // a blocked pane reads again on the quick cadence (BLOCKED_PROMPT_READ_MS), not the 2 s poll
      const after = Math.round(await again - edgeRead);
      assert.ok(after < 1000, `the card's read follows the blocked edge promptly (${after} ms)`);
      console.log(`PASS the card's read comes ${after} ms after the blocked edge's`);
    }, "?status=working");
  });
  assert.deepEqual(failed, [], "every scenario passes");
});
