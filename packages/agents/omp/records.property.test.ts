import { afterAll, expect, test } from "bun:test";
import { appendFileSync, copyFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fc } from "../../protocol/property.test-helpers.ts";
import type { Runs } from "../../wire/v1.ts";
import { agentOf } from "../index.ts";

const records = agentOf("omp")!.records!, root = mkdtempSync(join(tmpdir(), "omp-records-"));
afterAll(() => { rmSync(root, { recursive: true, force: true }); });

/**
 * What happens in a conversation: omp is put on another model or level, or somebody says something and is answered at some
 * length, by the model that was there `before` where that was still at it, or they go back so many lines. Or an answer is so
 * long that the last change stands about so many MiB before the end, where a reader may part what it reads.
 */
type Happens = { model: string } | { level: string | null } | { says: number; before: boolean } | { back: number } | { far: number; by: number };
const models = ["anthropic/claude-opus-5-6", "anthropic/claude-haiku-5-5", "openrouter/z-ai/glm-6", "stub/stub"], levels = ["off", "low", "high", "xhigh", null];
const happens: fc.Arbitrary<Happens> = fc.oneof(
  fc.constantFrom(...models).map((model) => ({ model })), fc.constantFrom(...levels).map((level) => ({ level })),
  { weight: 3, arbitrary: fc.record({ says: fc.integer({ min: 1, max: 70 }), before: fc.boolean() }) }, fc.integer({ min: 1, max: 30 }).map((back) => ({ back })),
  fc.record({ far: fc.integer({ min: 1, max: 3 }), by: fc.integer({ min: -20, max: 150 }) }),
);

let runs = 0;
test("an omp chat names the model and the level that omp wrote down last, however long ago that was, whatever was said since and wherever the talk went back to (#279, #1283)", async () => {
  const modelOf = (id: string): Runs["model"] => ({ id, name: id.slice(id.indexOf("/") + 1) });
  await fc.assert(fc.asyncProperty(fc.option(fc.constantFrom(...models)), fc.option(fc.constantFrom(...levels.filter((level) => level !== null))), fc.array(happens, { minLength: 1, maxLength: 7 }), async (first, level, all) => {
    const path = join(root, `2026-12-30T10-00-00-000Z_${++runs}.jsonl`), ids: string[] = [];
    let text = "", written = 0, changed = 0, parent: string | null = null, runsNow = first ?? "stub/stub", ranBefore = runsNow, chose = first !== null, answered: string | undefined, isFar = false, isLeft = false;
    // where nothing but an answer of a whole MiB names the model, and that way was left, nobody looks for it: until the next answer there is no name, or still that one
    const orNone = (told: Runs): Runs => isLeft && told.model === undefined ? { ...told, model: modelOf(answered!) } : told;
    const line = (type: string, more: object): void => {
      const id = `e${ids.length}`;
      if (type !== "message") changed = written + Buffer.byteLength(text);
      text += `${JSON.stringify({ type, id, parentId: parent, timestamp: new Date(1_800_000_000_000 + ids.length * 1_000).toISOString(), ...more })}\n`;
      ids.push(parent = id);
    };
    const head = `${JSON.stringify({ type: "session", version: 3, id: "s1", timestamp: "2027-01-15T08:00:00.000Z", cwd: "/shop" })}\n`;
    writeFileSync(path, head);
    written = head.length;
    if (first !== null) line("model_change", { model: first });
    if (level !== null) line("thinking_level_change", { thinkingLevel: level, configured: level });
    let effort: string | null | undefined = level ?? undefined, wanted: Runs = {}, seen: Runs = {}, after: string | undefined;
    for (const one of [null, ...all]) {
      if (one && "model" in one) { ranBefore = runsNow; runsNow = one.model; chose = true; isLeft = false; line("model_change", { model: one.model, role: "temporary" }); }
      if (one && "level" in one) { effort = one.level; line("thinking_level_change", { thinkingLevel: one.level, configured: one.level }); }
      if (one && "back" in one) { parent = ids[Math.max(0, ids.length - 1 - one.back)] ?? null; isLeft ||= isFar && !chose; }
      if (one && "says" in one) for (let n = 0; n < one.says; n++) {
        const id = one.before && n === 0 ? ranBefore : runsNow, at = id.indexOf("/");
        line("message", { message: { role: "user", content: [{ type: "text", text: `Question ${ids.length}` }], attribution: "user" } });
        line("message", { message: { role: "assistant", provider: id.slice(0, at), model: id.slice(at + 1), stopReason: "stop", content: [{ type: "text", text: `Answer ${ids.length}. ${"Some words of it. ".repeat(500)}` },
          // what a tool is given may look like such a line
          { type: "toolCall", id: `c${ids.length}`, name: "note", arguments: n % 2 ? { type: "model_change", model: "none/of-this" } : { type: "thinking_level_change", thinkingLevel: "max" } }] } });
        answered = id;
        isFar = isLeft = false;
      }
      if (one && "far" in one) {
        const rest = changed + one.far * 1024 * 1024 + one.by - written, words = (length: number): object => ({ message: { role: "assistant", provider: "stub", model: "stub", content: [{ type: "text", text: "a".repeat(length) }] } });
        if (rest > 1_000) { line("message", words(rest - 250)); text = text.trimEnd() + " ".repeat(Math.max(0, rest - Buffer.byteLength(text.trimEnd()) - 1)) + "\n"; answered = "stub/stub"; isFar = true; isLeft = false; }
      }
      appendFileSync(path, text);
      written += Buffer.byteLength(text);
      text = "";
      wanted = { ...(chose || answered) && { model: modelOf(chose ? runsNow : answered!) }, ...effort !== undefined && { effort } };
      // for who has the chat open since before
      const next = after === undefined ? null : await records.read(path, { after });
      seen = next ? { ...seen, ...next.runs } : (await records.read(path))!.runs ?? {};
      expect(orNone(seen)).toEqual(wanted);
      after = (next ?? (await records.read(path))!).after;
    }
    // and for who opens it now, with nothing known of it
    const fresh = path.replace(".jsonl", "b.jsonl");
    copyFileSync(path, fresh);
    expect(orNone((await records.read(fresh))!.runs ?? {})).toEqual(wanted);
    for (const one of [path, fresh]) rmSync(one);
  }), { numRuns: 40, examples: [
    // the level was said once, at the beginning
    ["anthropic/claude-opus-5-6", "high", [{ says: 5, before: false }, { says: 70, before: false }]],
    // it stands across the edge of what is read at once, and before that
    ["stub/stub", "low", [{ far: 1, by: 40 }]], ["stub/stub", "low", [{ far: 2, by: 0 }]],
    // the answer that alone names the model is left, and the next one names it again
    [null, "off", [{ far: 1, by: 0 }, { back: 1 }, { level: "off" }, { says: 1, before: false }]],
    // and /model comes between two answers
    ["anthropic/claude-haiku-5-5", null, [{ says: 1, before: false }, { model: "anthropic/claude-opus-5-6" }]],
  ] });
});
