import { expect, test } from "bun:test";
import { mergeRegistries } from "./state-merge.ts";

test("flag off: an unheld row keeps its credential and reconciles dates with a held twin", () => {
  const row = { id: "a".repeat(16), label: "Phone", role: "watch" as const, token_hash: "a".repeat(64),
    created_at: "2026-10-10", last_seen_at: null };
  const twin = { ...row, token_hash: "c".repeat(64), held: "b".repeat(32), created_at: "2026-10-01", last_seen_at: "2026-11-01" };
  const result = mergeRegistries({ gate_closed_at: null, devices: [row] }, { gate_closed_at: null, devices: [twin] }, { own: null, other: null });
  expect(result.devices).toEqual([{ ...row, created_at: "2026-10-01", last_seen_at: "2026-11-01" }]);
});
