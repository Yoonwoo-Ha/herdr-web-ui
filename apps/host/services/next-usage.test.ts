import { expect, it } from "bun:test";
import { ACCOUNT_NAME, type Hub, isOfHub, type UsageReport } from "../../../next/protocol/usage.ts";
import type { CLIProxyStatus } from "../../../packages/protocol/protocol.ts";
import type { ProviderUsage, UsageReport as Told } from "../../../packages/protocol/usage.ts";

// the types say it: what the host answers is what the new screens read
const report = (told: Told): UsageReport => told, hub = (told: CLIProxyStatus): Hub => told;

it("knows an account of the hub as the host does", () => {
  const named = (key: string): ProviderUsage => ({ id: "claude", key, account: null, plan: null, windows: [], problem: null, checked_at: null });
  // as 0.5.19 tells them apart (isHubUsageKey there)
  expect(["claude:sam", "claude:cliproxy:0123", "claude@12ab", "codex:cliproxy:0123"].map((key) => isOfHub(named(key)))).toEqual([false, true, false, false]);
  expect([report, hub].every((one) => typeof one === "function")).toBe(true);
});

it("asks for a new account by the names that the host takes", async () => {
  expect(await Bun.file(new URL("./usage/usage-login.ts", import.meta.url)).text()).toContain(`/^${ACCOUNT_NAME.replace("\\-", "-")}$/.test(body["name"])`);
});
