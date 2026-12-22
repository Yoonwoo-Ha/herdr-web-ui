import { describe, expect, it } from "bun:test";
import type { ProviderUsage } from "./usage.ts";
import { mergeUsageReports, type MergedUsage } from "./usage-merge.ts";

const NOW = Date.parse("2026-12-20T00:00:00Z");
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

describe("mergeUsageReports", () => {
  it("keeps the keys of the rows it merged under one", () => {
    const row = (key: string): ProviderUsage => ({ id: "claude", key, account: "a@x", plan: null, problem: null, checked_at: null, windows: [] });
    const report = (key: string) => ({ server_time: new Date(NOW).toISOString(), providers: [row(key)] });
    const merged = mergeUsageReports([
      { machineId: "", machineName: "here", isLocal: true, report: report("claude:local"), serverTime: NOW, heardAtMs: NOW },
      { machineId: "m1", machineName: "there", isLocal: false, report: report("claude:uuid-remote"), serverTime: NOW, heardAtMs: NOW },
    ] as unknown as Parameters<typeof mergeUsageReports>[0], NOW);
    expect(merged.providers).toHaveLength(1);
    expect((merged.providers[0] as MergedUsage).sourceKeys).toEqual(["claude:local", "claude:uuid-remote"]);
  });

  it("unions distinct accounts across PCs and deduplicates shared keys, non-Codex emails, and same_account tags while keeping Codex workspaces separate", () => {
    const localProviders: ProviderUsage[] = [
      {
        id: "claude", key: "claude:uuid-work", account: "hako@work.dev", plan: "max", problem: null,
        checked_at: new Date(NOW - 5 * MINUTE).toISOString(),
        windows: [{ kind: "session", scope: null, used_percent: 40, resets_at: new Date(NOW + 2 * HOUR).toISOString(), starts_at: null }],
        credits: { kind: "spend", currency: "USD", used: 10, limit: 20, used_percent: 50 },
      },
      {
        id: "codex", key: "codex:u1__ws-work", account: "hako@work.dev", plan: "pro", problem: null,
        checked_at: new Date(NOW - 10 * MINUTE).toISOString(),
        windows: [{ kind: "week", scope: null, used_percent: 60, resets_at: new Date(NOW + 48 * HOUR).toISOString(), starts_at: null }],
      },
      {
        id: "antigravity", key: "antigravity@mac-hash", account: "hako@gmail.com", plan: null, problem: null,
        checked_at: new Date(NOW - 8 * MINUTE).toISOString(),
        windows: [{ kind: "session", scope: null, used_percent: 15, resets_at: new Date(NOW + 3 * HOUR).toISOString(), starts_at: null }],
      },
      {
        id: "cursor", key: "cursor:local-only", account: "hako@work.dev", plan: "pro", problem: null,
        checked_at: new Date(NOW - 1 * MINUTE).toISOString(),
        windows: [{ kind: "month", scope: null, used_percent: 25, resets_at: new Date(NOW + 100 * HOUR).toISOString(), starts_at: null }],
      },
    ];

    // Remote clock is 1 hour ahead of local clock; timestamps must be normalized via serverTime
    const remoteSkew = HOUR;
    const remoteProviders: ProviderUsage[] = [
      // Same Claude account via remote Hub (different key, matched transitively via email), fresher by 4 min
      {
        id: "claude", key: "claude:cliproxy:work.json", account: "Hako@Work.dev", plan: "ultra", problem: null,
        checked_at: new Date(NOW + remoteSkew - 1 * MINUTE).toISOString(),
        windows: [{ kind: "session", scope: null, used_percent: 22, resets_at: new Date(NOW + 2 * HOUR).toISOString(), starts_at: null }],
      },
      // Remote-only Hub account -> preserved with originPc
      {
        id: "claude", key: "claude:cliproxy:team.json", account: "team@ovis.sh", plan: "max", problem: null,
        checked_at: new Date(NOW + remoteSkew - 1 * MINUTE).toISOString(),
        windows: [{ kind: "session", scope: null, used_percent: 70, resets_at: new Date(NOW + 2 * HOUR).toISOString(), starts_at: null }],
      },
      // Same Codex workspace on remote, fresher -> merges with local
      {
        id: "codex", key: "codex:u1__ws-work", account: "hako@work.dev", plan: "pro", problem: null,
        checked_at: new Date(NOW + remoteSkew - 2 * MINUTE).toISOString(),
        windows: [{ kind: "week", scope: null, used_percent: 55, resets_at: new Date(NOW + 48 * HOUR).toISOString(), starts_at: null }],
      },
      // Different Codex workspace under the SAME email -> must NOT merge!
      {
        id: "codex", key: "codex:u1__ws-personal", account: "hako@work.dev", plan: "plus", problem: null,
        checked_at: new Date(NOW + remoteSkew - 2 * MINUTE).toISOString(),
        windows: [{ kind: "week", scope: null, used_percent: 10, resets_at: new Date(NOW + 48 * HOUR).toISOString(), starts_at: null }],
      },
      // Same Antigravity email on remote, fresher -> merges with local antigravity@mac-hash!
      {
        id: "antigravity", key: "antigravity@server-hash", account: "hako@gmail.com", plan: null, problem: null,
        checked_at: new Date(NOW + remoteSkew - 1 * MINUTE).toISOString(),
        windows: [{ kind: "session", scope: null, used_percent: 42, resets_at: new Date(NOW + 3 * HOUR).toISOString(), starts_at: null }],
      },
    ];

    const merged = mergeUsageReports([
      { machineId: "", machineName: "MacBook", isLocal: true, report: { server_time: new Date(NOW).toISOString(), providers: localProviders }, serverTime: new Date(NOW).toISOString(), heardAtMs: NOW },
      { machineId: "home-server", machineName: "Home Server", isLocal: false, report: { server_time: new Date(NOW + remoteSkew).toISOString(), providers: remoteProviders }, serverTime: new Date(NOW + remoteSkew).toISOString(), heardAtMs: NOW },
    ], NOW);

    const rows = merged.providers as readonly MergedUsage[];
    expect(rows).toHaveLength(6);

    const claudeWork = rows.find((row) => row.id === "claude" && row.account?.toLowerCase() === "hako@work.dev")!;
    expect(claudeWork.key).toBe("claude:uuid-work");
    expect(claudeWork.windows[0]?.used_percent).toBe(22);
    expect(claudeWork.credits?.kind).toBe("spend");
    expect(claudeWork.originPc).toBe("Home Server");
    expect(claudeWork.remoteOnly).toBeUndefined();

    const claudeTeam = rows.find((row) => row.account === "team@ovis.sh")!;
    expect(claudeTeam.originPc).toBe("Home Server");
    expect(claudeTeam.remoteOnly).toBe(true);

    const codexRows = rows.filter((row) => row.id === "codex");
    expect(codexRows).toHaveLength(2);
    expect(codexRows.find((row) => row.key === "codex:u1__ws-work")?.windows[0]?.used_percent).toBe(55);
    expect(codexRows.find((row) => row.key === "codex:u1__ws-personal")?.originPc).toBe("Home Server");
    expect(codexRows.find((row) => row.key === "codex:u1__ws-personal")?.remoteOnly).toBe(true);

    const agyRows = rows.filter((row) => row.id === "antigravity");
    expect(agyRows).toHaveLength(1);
    expect(agyRows[0]!.windows[0]?.used_percent).toBe(42);
    expect(agyRows[0]!.originPc).toBe("Home Server");
    expect(agyRows[0]!.remoteOnly).toBeUndefined();

    const cursorRow = rows.find((row) => row.id === "cursor")!;
    expect(cursorRow.originPc).toBeUndefined();
    expect(cursorRow.remoteOnly).toBeUndefined();
  });

  it("keeps the freshest window across three or more siblings regardless of sibling order", () => {
    const t10 = new Date(NOW - 30 * MINUTE).toISOString();
    const t20 = new Date(NOW - 20 * MINUTE).toISOString();
    const t30 = new Date(NOW - 10 * MINUTE).toISOString();
    const resets = new Date(NOW + 2 * HOUR).toISOString();
    const makeRow = (checked_at: string, problem: ProviderUsage["problem"], used_percent: number): ProviderUsage => ({
      id: "claude", key: "claude:uuid-work", account: "hako@work.dev", plan: "max", problem, checked_at,
      windows: [{ kind: "session", scope: null, used_percent, resets_at: resets, starts_at: null }],
    });
    const healthy10 = { machineId: "", machineName: "Mac", isLocal: true, report: { server_time: new Date(NOW).toISOString(), providers: [makeRow(t10, null, 10)] }, serverTime: new Date(NOW).toISOString(), heardAtMs: NOW };
    const failed30 = { machineId: "pc-a", machineName: "PC A", isLocal: false, report: { server_time: new Date(NOW).toISOString(), providers: [makeRow(t30, "rate_limited", 30)] }, serverTime: new Date(NOW).toISOString(), heardAtMs: NOW };
    const failed20 = { machineId: "pc-b", machineName: "PC B", isLocal: false, report: { server_time: new Date(NOW).toISOString(), providers: [makeRow(t20, "rate_limited", 20)] }, serverTime: new Date(NOW).toISOString(), heardAtMs: NOW };

    const orderA = mergeUsageReports([healthy10, failed30, failed20], NOW);
    const orderB = mergeUsageReports([healthy10, failed20, failed30], NOW);
    expect(orderA.providers[0]?.windows[0]?.used_percent).toBe(30);
    expect(orderB.providers[0]?.windows[0]?.used_percent).toBe(30);
  });
});
