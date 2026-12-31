import { afterEach, beforeEach, expect, jest, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fc } from "../protocol/property.test-helpers.ts";
import { askedIn } from "../wire/plain.ts";
import { type Alert, type Event, OWN_CHROME, type Pane, type Question } from "../wire/v1.ts";
import { Alerts } from "./alerts.ts";
import type { Listener, Push } from "./push.ts";

let folder: string, files = 0;
beforeEach(() => { jest.useFakeTimers(); folder = mkdtempSync(join(tmpdir(), "next-alerts-")); });
afterEach(() => { jest.useRealTimers(); rmSync(folder, { recursive: true }); });

/** What a device is sent for that question, on a PC that was told of nothing before. */
async function sent(asks: Question): Promise<Alert[]> {
  const device: Listener = { endpoint: "https://push.example/1", keys: { p256dh: "", auth: "" }, language: "en", wishes: { questions: true, finished: "off", failed: false, off: [] }, owner: null, answers: true, since: 0 }, all: Alert[] = [];
  const push = { devices: () => [device], known: () => true, has: () => true, send: async (_: string, alertFor: (device: Listener) => Alert | null) => { const alert = alertFor(device); if (alert) all.push(alert); return true; } };
  let tell: (event: Event) => void = () => {};
  const alerts = new Alerts(push as unknown as Push, join(folder, `${files += 1}.json`), () => [{ id: null, name: "desk", listen: (hear) => { tell = hear; return () => {}; } }], () => false);
  alerts.follow();
  const pane: Pane = { kind: "pane", id: "p", agent: { id: "claude", name: "Claude Code" }, status: "blocked", title: "Fix the shop", folder: "/shop" };
  tell({ type: "all", entities: [pane, asks] });
  for (let i = 0; i < 12; i++) { jest.advanceTimersByTime(1_000); for (let turn = 0; turn < 5; turn++) await Promise.resolve(); }
  alerts.end();
  return all;
}

const words = fc.string({ unit: fc.constantFrom("a", " ", "\n", "한", "😀", '"', "\\", "/", "=") , maxLength: 12 });
const question: fc.Arbitrary<Question> = fc.record({ id: fc.uuid(), text: words, about: fc.option(words), labels: fc.array(words, { maxLength: 4 }), many: fc.boolean(), own: fc.boolean() })
  .map(({ id, text, about, labels, many, own }) => ({ kind: "question", id, pane: "p", asked: 1, text, about, options: labels.map((label, i) => ({ id: String(i), label, detail: null })), many, write: false, ...own && { tool: OWN_CHROME } }));

test("an alert of a question has the mark by which a page knows what it is for, whatever that asks and however the PC calls it (#5459)", async () => {
  await fc.assert(fc.asyncProperty(question, fc.uuid(), async (asks, id) => {
    const [alert, ...more] = await sent(asks), [again] = await sent({ ...asks, id }), hash = Buffer.from(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(askedIn(asks))));
    expect(alert).toMatchObject({ kind: "call", question: asks.id, mark: hash.subarray(0, 12).toString("base64url") });
    expect(more).toEqual([]);
    // asked by Ovis itself it is another one each time
    expect(again!.mark === alert!.mark).toBe(asks.tool !== OWN_CHROME || asks.id === id);
  }), { numRuns: 100 });
});
