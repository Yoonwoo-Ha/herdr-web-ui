/** All traffic stays on this loopback fixture server. */
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { CONTENT_SECURITY_POLICY } from "../server/static.ts";
import type { CommandOutcome, ConversationTurn } from "../shared/protocol.ts";
import { withViteFixtureBrowser } from "./fixture-browser-harness.ts";

const evidence = join(process.env["UI_EVIDENCE_DIR"] || join(import.meta.dir, "..", "evidence"), "outcome-note");
const RUNS = [[1280, "light"], [1280, "dark"], [390, "light"], [390, "dark"]] as const;

const sentAt = new Date(Date.now() - 60_000).toISOString();
const ready: ConversationTurn[] = [{ role: "assistant", ts: new Date(Date.now() - 120_000).toISOString(), parts: [{ kind: "text", text: "Ready when you are." }] }];
let turns = ready;
const outcome: CommandOutcome = {
  id: "outcome-note-1", pane_id: "opencode-pane", text: "@effect apply it to the parser", state: "terminal-required", evidence: [],
  note: "OpenCode did not attach @effect; it was sent as plain text", unattached_skills: ["effect"], created_at: sentAt, updated_at: sentAt,
};
let outcomes = [outcome], history: string | undefined;

await withViteFixtureBrowser({
  tempPrefix: "herdr-chat-outcome-note-",
  fixture: "scripts/chat-outcome-note-fixture.tsx",
  headers: { "content-security-policy": CONTENT_SECURITY_POLICY },
  fetch(_request, { pathname }) {
    if (pathname === "/api/pane/prompt") return Response.json({ prompt: null, outcomes });
    if (pathname === "/api/pane/commands") return Response.json({ commands: [{ name: "effect", description: "Apply Effect", source: "skill", trigger: "@", provenance: { transport: "native", verified: true } }] });
    if (pathname === "/api/pane/conversation") return Response.json({ source: "opencode-transcript", history_id: history, cursor: null, turns });
    return null;
  },
}, async ({ openPage }) => {
  mkdirSync(evidence, { recursive: true });
  for (const [width, scheme] of RUNS) {
    const touch = width <= 480;
    await openPage({
      width, height: touch ? 844 : 800, phone: touch, theme: scheme, language: "en",
      timeoutMs: 10_000, checkErrors: `page errors at ${width}px (${scheme})`,
    }, async ({ page }) => {
      const chip = page.locator('.chat-outcome[data-outcome-state="terminal-required"]');
      await chip.waitFor();
      assert.equal(await chip.locator(".chat-outcome-state").innerText(), "Runs in the terminal");
      const note = chip.locator(".chat-outcome-note");
      await note.waitFor();
      assert.equal(await note.innerText(), "Not attached, sent as plain text: @effect");
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      assert.ok(overflow <= 0, `no horizontal overflow at ${width}px (${overflow}px)`);
      const box = await note.boundingBox();
      assert.ok(box !== null && box.x >= 0 && box.x + box.width <= width, `the note fits the ${width}px viewport`);
      await page.screenshot({ path: join(evidence, `${width}-${scheme}-not-attached.png`), animations: "disabled" });
      console.log(`PASS ${width}px ${scheme}: the not-attached note names @effect under "Runs in the terminal"`);
    });
  }
  console.log(`PASS outcome note: ${RUNS.length} runs; screenshots in ${evidence}`);

  // /compact, then /clear: the server lists the /compact send until herdr names the new session, which can be
  // after the chat has read the new, empty conversation. The chat held /compact's outcome when it saw the move,
  // or a poll lists it only after the move.
  const at = (seconds: number) => new Date(Date.now() - 50_000 + seconds * 1000).toISOString();
  const compact: CommandOutcome = { id: "compact-1", pane_id: "opencode-pane", text: "/compact", state: "result-observed", evidence: [{ kind: "transcript", at: at(1) }], created_at: at(0), updated_at: at(1) };
  const clear: CommandOutcome = { ...compact, id: "clear-1", text: "/clear", state: "accepted", evidence: [], created_at: at(5), updated_at: at(5) };
  for (const held of [true, false]) {
    turns = ready; history = "before-clear"; outcomes = held ? [compact] : [];
    await openPage({ width: 1280, height: 800, timeoutMs: 10_000, checkErrors: "page errors after /clear" }, async ({ page }) => {
      const row = (text: string) => page.locator("[data-chat-row]", { hasText: text });
      const before = page.getByText("Ready when you are.", { exact: true });
      if (held) await row("/compact").waitFor();
      else await before.waitFor();
      turns = []; history = "after-clear";
      if (held) outcomes = [compact, clear];
      await before.waitFor({ state: "detached" });
      outcomes = [compact, clear];
      await row("/clear").waitFor();
      const when = held ? "held when the chat saw the move" : "listed only after the move";
      assert.equal(await row("/compact").count(), 0, `the cleared chat shows no /compact row (${when})`);
      console.log(`PASS after /clear the new conversation shows no row of a send to the one it left (${when}), and /clear keeps its own`);
    });
  }
});
