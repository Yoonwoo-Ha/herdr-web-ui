import { expect, it } from "bun:test";
import type { JsonObject } from "../fap-link/link.ts";
import type { ProviderUsage, UsageReport, UsageWindow } from "../protocol/usage.ts";
import { chooseWorker } from "./worker-choice.ts";

const now = Date.parse("2026-01-10T09:00:00Z");
const at = (seconds: number) => new Date(now + seconds * 1000).toISOString();
const codex = { agent: "codex", surface: "exec", model: "chosen-model" } as const;
const claude = { agent: "claude", surface: "print" } as const;
const agy = { agent: "agy-acp", surface: "acp-v1" } as const;
const caps = { placement: "local", presets: ["auto", "read-only"] };
const method = { id: "exec", available: true, capabilities: caps };
const local = { id: "codex", route: "local", available: true, surfaces: [method] };
const second = { ...local, id: "claude", surfaces: [{ ...method, id: "print" }] };
const catalog = { device: "local", harnesses: [local, second, { ...local, id: "agy-acp", surfaces: [{ ...method, id: "acp-v1" }] }] };
const limit: UsageWindow = { kind: "session", scope: null, used_percent: 100, starts_at: at(-600), resets_at: at(600) };
const account: ProviderUsage = { id: "codex", key: "codex:one__ws", account: "person", plan: "Pro", windows: [limit], problem: null, checked_at: at(-30) };
const exhausted: UsageReport = { providers: [account], server_time: at(0) };
const choose = (source: JsonObject, usage?: UsageReport) => chooseWorker([codex, claude], "read-only", source, usage, now, () => account.key);

it("selects an original choice by preference, preserving model, method and permissions", () => {
  expect(choose(catalog)).toBe(codex);
  expect(chooseWorker([agy, codex], "auto", catalog, undefined, now)).toBe(agy);
  expect(chooseWorker([codex, claude], "full-access", catalog, undefined, now)).toBeUndefined();
  expect(chooseWorker([], "read-only", catalog, undefined, now)).toBeUndefined();
  expect(chooseWorker([{ ...codex, agent: "Codex" }], "read-only", catalog, undefined, now)).toBeUndefined();
  expect(chooseWorker([{ ...codex, surface: "exe" }], "read-only", catalog, undefined, now)).toBeUndefined();
  expect(choose({ ...catalog, device: "other" })).toBeUndefined();
  expect(choose({ ...catalog, kind: "error" })).toBeUndefined();
  expect(choose({ harnesses: [local] })).toBeUndefined();
  expect(choose({ device: "local", harnesses: null })).toBeUndefined();
});

it("rejects unconfirmed or ambiguous methods, unavailable accounts, remote placements and interactive terminals", () => {
  for (const rows of [
    [local, local], [{ ...local, route: "relay" }], [{ ...local, available: false }],
    [{ ...local, account: { signed_in: false } }], [{ ...local, surfaces: [method, method] }],
    ...[
      { ...method, available: false }, { ...method, account: { signed_in: false } },
      { ...method, capabilities: { ...caps, placement: "relay" } },
      { ...method, capabilities: { ...caps, presets: ["auto"] } },
      { ...method, capabilities: { ...caps, interactive_terminal: true } },
      { ...method, capabilities: null },
    ].map(surface => [{ ...local, surfaces: [surface] }]),
  ]) {
    expect(choose({ device: "local", harnesses: [...rows, second] })).toBe(claude);
  }
  for (const surface of ["terminal", "terminal-interactive"]) {
    const source = { device: "local", harnesses: [{ ...local, surfaces: [{ ...method, id: surface }] }] };
    expect(chooseWorker([{ ...codex, surface }], "read-only", source, undefined, now)).toBeUndefined();
  }
});

it("uses only a fresh exhausted local plan to skip the first eligible choice", () => {
  expect(choose(catalog, exhausted)).toBe(claude);
  expect(chooseWorker([codex], "read-only", catalog, exhausted, now, () => account.key)).toBeUndefined();
  expect(chooseWorker([agy, claude], "read-only", catalog, {
    providers: [{ ...account, id: "antigravity", key: "antigravity:one" }],
  }, now, () => "antigravity:one")).toBe(claude);
  expect(choose(catalog, { providers: [{ ...account, windows: [{ ...limit, resets_at: null }] }] })).toBe(claude);
  expect(choose(catalog, { providers: [account, { ...account, key: "codex:two__ws" }] })).toBe(codex);
  expect(choose(catalog, { ...exhausted, removed: [{ ...account, key: "codex:two__ws" }] })).toBe(codex);
  expect(choose({ device: "local", harnesses: [{ ...local, origin: "external" }, second] }, exhausted)).toBe(codex);
  expect(choose(catalog, { providers: [{ ...account, id: "claude", key: "claude:one" }] })).toBe(codex);
  expect(choose(catalog, { ...exhausted, server_time: at(-600) })).toBe(codex);
  expect(chooseWorker([codex, claude], "read-only", catalog, exhausted, now + 600_000)).toBe(codex);
  for (const kind of ["provider", "api_key", "gateway"]) {
    expect(choose({ device: "local", harnesses: [{ ...local, account: { signed_in: true, kind } }, second] }, exhausted)).toBe(codex);
  }
});

it("ignores partial, failed, stale, peer, hub and model-scoped reports", () => {
  const inconclusive: Partial<ProviderUsage>[] = [
    { checked_at: null }, { checked_at: "invalid" }, { checked_at: at(-300) }, { checked_at: at(1) },
    { key: "codex:cliproxy:other" }, { problem: "expired" }, { read_on: "another PC" },
    { recorded: { by: "gjc", stale: false, signed_in: false } }, { windows: [] },
  ];
  for (const change of inconclusive) expect(choose(catalog, { providers: [{ ...account, ...change }] })).toBe(codex);
  for (const patch of [
    { read_on: "peer" }, { scope: codex.model }, { used_percent: 99.99 }, { used_percent: 101 },
    { starts_at: at(5) }, { resets_at: at(0) }, { resets_at: "unknown" }, { checked_at: at(-600) },
  ]) {
    expect(choose(catalog, { providers: [{ ...account, windows: [{ ...limit, ...patch }] }] })).toBe(codex);
  }
});

it("requires the same active subscription and no remaining extra usage", () => {
  expect(chooseWorker([codex, claude], "read-only", catalog, exhausted, now)).toBe(codex);
  expect(chooseWorker([codex, claude], "read-only", catalog, exhausted, now, () => "codex:other__ws")).toBe(codex);
  for (const credits of [
    { kind: "spend", currency: "USD", used: 9, limit: 10, used_percent: 90 },
    { kind: "spend", currency: "USD", used: 10, limit: null, used_percent: null },
    { kind: "balance", balance: 15, unlimited: false }, { kind: "balance", balance: null, unlimited: true },
  ] as const) expect(choose(catalog, { providers: [{ ...account, credits }] })).toBe(codex);
  const other = { ...local, surfaces: [{ ...method, account: { signed_in: true, kind: "api_key" } }] };
  expect(choose({ ...catalog, harnesses: [other, second] }, exhausted)).toBe(codex);
  expect(choose(catalog, { providers: [{ ...account, credits: { kind: "balance", balance: 0, unlimited: false } }] })).toBe(claude);
});
