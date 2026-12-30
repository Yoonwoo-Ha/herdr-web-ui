import { expect, it } from "bun:test";
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { agentOf } from "../index.ts";
import { tell } from "./records.ts";

it.each(["omo", "pi"])("reads the effort on a page of %s that no longer has the initial choice, and a later choice before the next reply", async (id) => {
  const dir = mkdtempSync(join(tmpdir(), "levels-")), path = join(dir, "session.jsonl"), records = agentOf(id)!.records!;
  const line = (value: object) => JSON.stringify(value) + "\n";
  const model = { provider: "lab", modelId: "sample" }, chosen = (thinkingLevel: string) => line({ type: "thinking_level_change", ...model, thinkingLevel });
  const reply = line({ type: "message", message: { role: "assistant", provider: model.provider, model: model.modelId, thinkingLevel: "medium", providerThinkingLevel: "low", content: [{ type: "thinking", thinking: "Compare the weights." }, { type: "text", text: "The green one." }] } });
  try {
    writeFileSync(path, line({ type: "model_change", ...model }) + chosen("medium") + line({ type: "custom", data: "x".repeat(300_000) }) + reply.repeat(24));
    const page = (await records.read(path))!;
    expect(page.before).not.toBeNull();
    expect(page.runs).toEqual({ model: { id: "lab/sample", name: "sample" }, effort: "medium" });
    expect(page.entries[0]).toMatchObject({ type: "thinking", text: "Compare the weights." });
    appendFileSync(path, chosen("off"));
    expect((await records.read(path, { after: page.after }))?.runs?.effort).toBe("off");
    const off = (await records.read(path))!;
    expect(off.runs?.effort).toBe("off");
    // A reply that was already in flight still reports the level it started with.
    appendFileSync(path, reply);
    expect((await records.read(path, { after: off.after }))?.runs?.effort).toBe("off");
    expect((await records.read(path))?.runs?.effort).toBe("off");
    appendFileSync(path, line({ type: "model_change", provider: "lab", modelId: "plain" }));
    expect((await records.read(path))?.runs).toEqual({ model: { id: "lab/plain", name: "plain" } });
    // OmO writes a level restored for the new model immediately before the model itself.
    appendFileSync(path, chosen("high") + line({ type: "model_change", ...model }));
    expect((await records.read(path))?.runs).toEqual({ model: { id: "lab/sample", name: "sample" }, effort: "high" });
  } finally { rmSync(dir, { recursive: true }); }
});

it("tells an omp whose model has no thinking level as one without, as omp wrote it down", async () => {
  const path = join(import.meta.dir, "../omp/recordings/18.8.7-session.jsonl"), page = await agentOf("omp")!.records!.read(path);
  expect(page?.runs).toEqual({ model: { id: "handoff-fixture/handoff", name: "handoff" }, effort: null });
});

it.each(["omo", "pi", "omp"])("shows a message to %s that went as words though it begins with the sign of its shell as it was written", async (id) => {
  const dir = mkdtempSync(join(tmpdir(), "words-")), path = join(dir, "session.jsonl"), { shell, records } = agentOf(id)!;
  const said = (text: string) => JSON.stringify({ type: "message", id: text, message: { role: "user", content: [{ type: "text", text }] } }) + "\n";
  try {
    writeFileSync(path, said(`${shell}!important: check it`) + said(`${shell}no sign`) + said("Look:\n!ls"));
    expect((await records!.read(path))!.entries).toMatchObject([{ text: "!important: check it" }, { text: `${shell}no sign` }, { text: "Look:\n!ls" }]);
  } finally { rmSync(dir, { recursive: true }); }
});

it("knows a limit by its words, and when it is over where they say so", () => {
  const at = "2026-12-24T12:00:00.000Z", said = (errorMessage: string) => tell({ type: "message", timestamp: at, message: { role: "assistant", content: [], stopReason: "error", errorMessage } })[0];
  expect(["You have hit your ChatGPT usage limit (plus plan). Try again in ~90 min.", "429: The usage limit has been reached", "Overloaded"].map(said)).toMatchObject([
    { failed: true, limit: { opens: Date.parse(at) + 90 * 60_000 } }, { failed: true, limit: { opens: null } }, { text: "Overloaded", failed: true },
  ]);
  expect(said("Overloaded")).not.toHaveProperty("limit");
});

it("tells how much shorter a conversation became only where both numbers are known", () => {
  const made = (more: object) => tell({ type: "compaction", timestamp: "2026-12-24T12:00:00.000Z", summary: "The gist", ...more })[0];
  expect(made({ tokensBefore: 172_461, tokensAfter: 7_189 })).toMatchObject({ of: "summary", tokens: { before: 172_461, after: 7_189 } });
  // a handoff of omp counts nothing before it
  for (const more of [{ tokensBefore: 172_461 }, { tokensBefore: 0, tokensAfter: 7_189 }]) expect(made(more)).not.toHaveProperty("tokens");
});
