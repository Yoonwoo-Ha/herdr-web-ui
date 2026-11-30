import { expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { schemaProblem, schemaPrompt, strictProblem, structuredAnswer, structuredOutcome, violation } from "./json-schema.ts";

const verdict = { type: "object", properties: { ok: { type: "boolean" }, count: { type: "integer", minimum: 0 } }, required: ["ok", "count"], additionalProperties: false };

it("takes the answer's last fenced block, and calls a broken last block an error even when an earlier one was fine", () => {
  expect(structuredAnswer(verdict, 'first\n```json\n{"ok":false,"count":1}\n```\nthen\n```json\n{"ok":true,"count":2}\n```\n')).toEqual({ output: { ok: true, count: 2 } });
  expect(structuredAnswer(verdict, '```json\n{"ok":true,"count":1}\n```\nthen\n```json\n{"ok":\n```\n')).toEqual({ error: "The answer's last JSON block is not valid JSON." });
  // an agent that enforces the schema itself answers with the JSON alone
  expect(structuredAnswer(verdict, ' {"ok":true,"count":0} ')).toEqual({ output: { ok: true, count: 0 } });
  expect(structuredAnswer(verdict, "No JSON here.")).toEqual({ error: "The answer holds no JSON block." });
  expect(structuredAnswer(verdict, null)).toEqual({ error: "The answer holds no JSON block." });
  // three backticks inside a string do not end the block; words ahead of a bare JSON answer are passed over
  const fenced = { type: "object", properties: { s: { type: "string" } }, required: ["s"] };
  expect(structuredAnswer(fenced, '```json\n{"s":"a ``` b"}\n```')).toEqual({ output: { s: "a ``` b" } });
  expect(structuredAnswer(verdict, 'I will check.\n{"ok":true,"count":3}')).toEqual({ output: { ok: true, count: 3 } });
  // a last block left unclosed is the answer's last word: an error, never the earlier block
  expect(structuredAnswer(verdict, '```json\n{"ok":true,"count":1}\n```\nthen\n```json\n{"ok":')).toEqual({ error: "The answer's last JSON block is not valid JSON." });
  // a large bare answer with many nested objects is read whole
  const many = { type: "object", properties: { items: { type: "array", items: { type: "object" } } }, required: ["items"] };
  const big = { items: Array.from({ length: 300 }, (_, n) => ({ n })) };
  expect(structuredAnswer(many, JSON.stringify(big))).toEqual({ output: big });
  expect(structuredAnswer(verdict, '```json\n{"ok":true,"count":-1}\n```')).toEqual({ error: "The answer's last JSON block does not match the schema: $.count is below 0." });
});

it("checks an answer against each keyword it holds", () => {
  const schema = { type: "object", properties: { tags: { type: "array", items: { type: "string", maxLength: 3 }, maxItems: 2 }, kind: { enum: ["a", "b"] }, n: { type: "number", exclusiveMaximum: 1 },
    one: { oneOf: [{ type: "string" }, { type: "integer" }] } }, required: ["kind"], additionalProperties: { type: "string" } };
  expect(violation(schema, { kind: "a", tags: ["x", "y"], n: 0.5, one: 3, extra: "s" })).toBeNull();
  expect(violation(schema, { tags: [] })).toBe("$.kind is missing");
  expect(violation(schema, { kind: "c" })).toBe("$.kind is none of the allowed values");
  expect(violation(schema, { kind: "a", tags: ["long"] })).toBe("$.tags[0] is longer than 3");
  expect(violation(schema, { kind: "a", tags: ["a", "b", "c"] })).toBe("$.tags has more than 2 items");
  expect(violation(schema, { kind: "a", n: 1 })).toBe("$.n is not below 1");
  expect(violation(schema, { kind: "a", extra: 2 })).toBe("$.extra is integer, not string");
  expect(violation(schema, { kind: "a", one: true })).toBe("$.one does not match exactly one of its oneOf schemas");
  expect(violation({ type: "number" }, 3)).toBeNull();
  // only the object's own keys count, objects compare by content in any key order, and a number JSON cannot hold is refused
  expect(violation({ type: "object", required: ["toString"] }, {})).toBe("$.toString is missing");
  expect(violation({ type: "object", properties: {}, additionalProperties: false }, JSON.parse('{"toString":0}'))).toBe("$.toString is not allowed");
  expect(violation({ const: { a: 1, b: 2 } }, { b: 2, a: 1 })).toBeNull();
  expect(violation({ type: "number" }, JSON.parse("1e309"))).toBe("$ is a number JSON cannot hold");
});

it("refuses a schema it cannot check an answer against, naming where and what it needs", () => {
  expect(schemaProblem(verdict)).toBeNull();
  expect(schemaProblem({ type: "object", properties: { a: { $ref: "#/defs/a" } } })).toEqual({ path: "$.properties.a.$ref", needs: expect.stringContaining("one of the keywords") });
  expect(schemaProblem({ type: "date" })).toEqual({ path: "$.type", needs: "a JSON type or a list of them" });
  // a caller's regex would run on the server with no bound on its time
  expect(schemaProblem({ type: "string", pattern: "^(a+)+$" })).toEqual({ path: "$.pattern", needs: expect.stringContaining("one of the keywords") });
  expect(schemaProblem([])).toEqual({ path: "$", needs: "an object" });
  expect(schemaProblem({ description: "x".repeat(9000) })).toEqual({ path: "$", needs: "a schema of at most 8192 bytes" });
});

it("holds a strict schema to an object root, closed objects that require every property, and no composition", () => {
  expect(strictProblem(verdict)).toBeNull();
  expect(strictProblem({ type: "array", items: verdict })).toEqual({ path: "$.type", needs: "\"object\" at the root" });
  expect(strictProblem({ ...verdict, additionalProperties: undefined })).toEqual({ path: "$.additionalProperties", needs: "false on every object" });
  expect(strictProblem({ ...verdict, required: ["ok"] })).toEqual({ path: "$.required", needs: "every property listed, \"count\" too" });
  expect(strictProblem({ ...verdict, anyOf: [verdict] })).toEqual({ path: "$.anyOf", needs: "no composition keyword but a nested anyOf in a strict schema" });
  expect(strictProblem({ type: "object", properties: { id: { anyOf: [{ type: "string" }, { type: "integer" }] } }, required: ["id"], additionalProperties: false })).toBeNull();
  let deep: Record<string, unknown> = { type: "string" };
  for (let level = 0; level < 11; level++) deep = { type: "object", properties: { x: deep }, required: ["x"], additionalProperties: false };
  expect(strictProblem(deep)).toEqual({ path: expect.stringContaining(".properties.x"), needs: "at most 10 levels of nesting" });
  expect(strictProblem({ type: "object", properties: { inner: { type: "object", properties: { x: { type: "string" } }, required: ["x"] } }, required: ["inner"], additionalProperties: false }))
    .toEqual({ path: "$.properties.inner.additionalProperties", needs: "false on every object" });
});

it("reads the real agents' answers as recorded, and refuses up front the schema Codex failed its turn on", () => {
  const live = JSON.parse(readFileSync(join(import.meta.dir, "fixtures/json-schema-live-2026-12-01.json"), "utf8"));
  expect(schemaPrompt("What is the capital of France and roughly how many million people live in it?", live.schema)).toBe(live.prompt);
  for (const answer of [live.prompted.claude, live.prompted.omo, live.codex_native.strict.final_message]) expect(structuredAnswer(live.schema, answer)).toEqual({ output: { capital: "Paris", population_millions: 2.1 } });
  expect(strictProblem(live.schema)).toBeNull();
  expect(live.codex_native.loose.turn_status).toBe("failed");
  expect(strictProblem(live.codex_native.loose.schema)).toEqual({ path: "$.additionalProperties", needs: "false on every object" });
});
it("keeps a turn's outcome only once its answer was there, so a later read of an answer still being written checks it", () => {
  expect(structuredOutcome(verdict, null)).toEqual({ outcome: { error: "The answer holds no JSON block." }, keep: false });
  expect(structuredOutcome(verdict, { text: '```json\n{"ok":true,"count":1}\n```' })).toEqual({ outcome: { output: { ok: true, count: 1 } }, keep: true });
  expect(structuredOutcome(verdict, { text: "x", truncated: true })).toEqual({ outcome: { error: expect.stringContaining("longer than Ovis keeps") }, keep: true });
});
it("asks for the block on the prompt's own line", () => {
  expect(schemaPrompt("Rate it.", verdict)).not.toContain("\n");
  expect(schemaPrompt("Rate it.", verdict)).toStartWith("Rate it. (End your answer with one fenced JSON block");
});
