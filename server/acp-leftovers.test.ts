import { afterAll, expect, it, spyOn } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as runtime from "./herdr-core/runtime.ts";
import { endLeftoverAcpKeepers } from "./acp-leftovers.ts";

const state = mkdtempSync(join(tmpdir(), "ovis-acp-leftovers-"));
afterAll(() => rmSync(state, { recursive: true, force: true }));

it("ends the keepers this state folder started, leaves every other terminal, and removes the folders they kept", async () => {
  const root = join(state, "acp", "0123456789ab");
  mkdirSync(root, { recursive: true });
  writeFileSync(join(root, "archive.jsonl"), "");
  mkdirSync(join(state, "agent-tools"));
  const killed: unknown[] = [];
  const terminals = [
    { address: "t1", argv: ["/bin/ovis-acp-keeper", root], labels: { "ovis.acp": "0123456789ab" } },
    { address: "t2", argv: ["/bin/ovis-acp-keeper", "/other/state/acp/0123456789ab"], labels: { "ovis.acp": "0123456789ab" } },
    { address: "t3", argv: ["bash"], labels: { "ovis.acp": "0123456789ab" } },
    { address: "t4", argv: ["claude"], labels: {} },
  ];
  const settled = spyOn(runtime, "coreEnvironmentSettled").mockResolvedValue(undefined);
  const core = spyOn(runtime, "coreConnection").mockReturnValue({ call: async (method: string, params: { terminal?: string }) => {
    if (method === "terminal.list") return { terminals };
    if (method === "terminal.kill") { killed.push(params.terminal); return {}; }
    throw new Error(method);
  } } as never);
  try {
    expect(await endLeftoverAcpKeepers(state)).toBe(1);
    expect(killed).toEqual(["t1"]);
    expect([existsSync(join(state, "acp")), existsSync(join(state, "agent-tools"))]).toEqual([false, false]);
  } finally { core.mockRestore(); settled.mockRestore(); }
});
