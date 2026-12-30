import { afterEach, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NEXT_SHARED_KEYS, pickSharedSettings, preferencesConflict as nextConflict, projectNextSettings, SHARED_PREFERENCE_KEYS, UPDATE_HEADER } from "../../../packages/wire/preferences.ts";
import {
  agentDisplayName, statuslineRefusal, AGENT_DISPLAY_NAMES as NEXT_NAMES, AGENT_PERMISSIONS as NEXT_PERMISSIONS, ALL_USAGE_MACHINES as NEXT_ALL_USAGE,
  CLAUDE_EFFORTS as NEXT_CLAUDE_EFFORTS, CLAUDE_LAUNCH_MODES as NEXT_CLAUDE_MODES, CODEX_EFFORTS as NEXT_CODEX_EFFORTS, CODEX_LAUNCH_MODES as NEXT_CODEX_MODES,
  MIN_HC_VERSION as NEXT_MIN_HC, MODEL_NAME as NEXT_MODEL_NAME, PERMISSION_ON as NEXT_PERMISSION_ON, SUPPORTED_AGENT_KINDS as NEXT_SUPPORTED,
} from "../../../packages/wire/settings-agents.ts";
import { AGENT_CATALOG } from "../../../packages/protocol/agent-catalog.ts";
import { MIN_HC_VERSION } from "../../../packages/protocol/hc-version.ts";
import { AGENT_PERMISSIONS, CLAUDE_EFFORTS, CLAUDE_LAUNCH_MODES, CODEX_EFFORTS, CODEX_LAUNCH_MODES, MODEL_NAME, PERMISSION_ON } from "../../../packages/protocol/launch-rules.ts";
import { parsePreferencesConflict, preferencesConflict as hostConflict, SHARED_SETTING_KEYS, sharedPreferencesBody } from "../../../packages/protocol/preferences.ts";
import { SUPPORTED_AGENT_KINDS } from "../../../packages/protocol/supported-agents.ts";
import { createAgentModelsHandler } from "../panes/agent-models.ts";
import { handleAgentSkillsRequest } from "../routes/agent-skills-routes.ts";
import { nextSettings } from "./next-settings.ts";
import { handlePreferencesRequest, PreferenceStore } from "./preferences.ts";
import { updateRequestAllowed } from "./updates/update-api.ts";
import { handleStatuslineRequest, type UsageService } from "./usage/usage.ts";

const dirs: string[] = [];
afterEach(() => { while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true }); });

describe("packages/wire/preferences matches the real host contract", () => {
  it("keeps the exact shared setting list, drops device keys, and matches host 409 conflict shape", async () => {
    expect([...SHARED_PREFERENCE_KEYS]).toEqual([...SHARED_SETTING_KEYS]);
    for (const key of NEXT_SHARED_KEYS) expect(SHARED_SETTING_KEYS).toContain(key);
    expect(NEXT_SHARED_KEYS).not.toContain("alertInput" as never);
    expect(NEXT_SHARED_KEYS).not.toContain("alertDone" as never);

    const mixed = { theme: "light", alertInput: false, alertDone: "always", unknownKey: 1 };
    expect(pickSharedSettings(mixed)).toEqual(sharedPreferencesBody({ settings: mixed })!.settings);
    expect(pickSharedSettings(mixed)).toEqual({ theme: "light" });

    const dir = mkdtempSync(join(tmpdir(), "next-settings-contract-"));
    dirs.push(dir);
    const store = new PreferenceStore(dir);
    const first = await handlePreferencesRequest(new Request("http://127.0.0.1/api/preferences", {
      method: "PUT", headers: { "content-type": "application/json" },
      body: JSON.stringify({ settings: { theme: "light", alertInput: false, alertDone: "always" } }),
    }), store);
    expect(first.status).toBe(200);
    const saved = await first.json() as { revision: number; settings: Record<string, unknown> };
    expect(saved.settings).toEqual({ theme: "light" });

    const conflict = await handlePreferencesRequest(new Request("http://127.0.0.1/api/preferences", {
      method: "PUT", headers: { "content-type": "application/json" },
      body: JSON.stringify({ settings: { quickReplies: ["x"] }, expected_revision: 0 }),
    }), store);
    expect(conflict.status).toBe(409);
    const body = await conflict.json();
    expect(parsePreferencesConflict(body)).not.toBeNull();
    expect(body.error.code).toBe(nextConflict({ revision: saved.revision, settings: saved.settings }).error.code);
    expect(body.current.revision).toBe(saved.revision);
    expect(nextConflict({ revision: 2, settings: { theme: "dark" } })).toEqual(hostConflict({ revision: 2, settings: { theme: "dark" } }));
  });

  it("matches nextSettings projection and updateRequestAllowed header", () => {
    const stored = { theme: "dark", showUsage: true, customThemes: { themes: [{ id: "imp", name: "Mine" }], dark: "imp", light: null } };
    expect(projectNextSettings(stored)).toEqual(nextSettings(stored));
    expect("showUsage" in projectNextSettings(stored)).toBe(false);
    expect(projectNextSettings(stored)["customThemes"]).toEqual({ dark: "imp", light: null });

    expect(updateRequestAllowed(new Request("http://127.0.0.1/api/telemetry", { method: "POST" }))).toBe(false);
    expect(updateRequestAllowed(new Request("http://127.0.0.1/api/telemetry", { method: "POST", headers: { [UPDATE_HEADER]: "1" } }))).toBe(true);
  });

  it("refuses the same requests to Claude's status line as the real host", async () => {
    const service = { statusline: () => ({ installed: false, supported: true }), setStatusline: (installed: boolean) => ({ installed, supported: true }) } as unknown as UsageService;
    const asked: readonly (readonly [method: string, body?: unknown])[] = [["GET"], ["POST", { enabled: true }], ["POST", { enabled: false }], ["POST", { enabled: true, extra: 1 }], ["POST", { enabled: "yes" }], ["POST", {}], ["POST", []], ["POST", null], ["PUT", { enabled: true }], ["DELETE"]];
    for (const [method, body] of asked) {
      const real = await handleStatuslineRequest(new Request("http://127.0.0.1/api/usage/statusline", { method, ...body !== undefined && { body: JSON.stringify(body) } }), service);
      const mine = statuslineRefusal(method, body);
      expect([method, body, mine && { status: mine.status, error: { code: mine.code, message: mine.message } }]).toEqual([method, body, real.ok ? null : { status: real.status, error: ((await real.json()) as { error: unknown }).error }]);
    }
  });

  it("tells every open page what may be done without asking, pi's included", () => {
    expect(nextSettings({ claudeLaunchMode: "plan", codexLaunchMode: "readOnly", piApprovals: false, agentPermissions: { agy: "on" } })).toEqual({ claudeLaunchMode: "plan", codexLaunchMode: "readOnly", piApprovals: false, agentPermissions: { agy: "on" } });
  });

  it("matches launch rules, supported agents, capabilities, and host endpoint refusals", async () => {
    expect([...NEXT_CLAUDE_MODES]).toEqual([...CLAUDE_LAUNCH_MODES]);
    expect([...NEXT_CODEX_MODES]).toEqual([...CODEX_LAUNCH_MODES]);
    expect([...NEXT_CLAUDE_EFFORTS]).toEqual([...CLAUDE_EFFORTS]);
    expect([...NEXT_CODEX_EFFORTS]).toEqual([...CODEX_EFFORTS]);
    expect(NEXT_PERMISSIONS).toEqual(AGENT_PERMISSIONS);
    expect(NEXT_PERMISSION_ON).toBe(PERMISSION_ON);
    expect([...NEXT_SUPPORTED]).toEqual([...SUPPORTED_AGENT_KINDS]);
    expect(NEXT_NAMES).toEqual(Object.fromEntries(AGENT_CATALOG.map(({ id, name }) => [id, name])));
    for (const kind of ["constructor", "toString", "__proto__"]) expect(agentDisplayName(kind)).toBe(kind);
    expect(NEXT_MODEL_NAME.source).toBe(MODEL_NAME.source);
    expect(NEXT_MIN_HC).toBe(MIN_HC_VERSION);
    // as 0.5.19 keeps it (packages/protocol/usage-merge.ts there)
    expect(NEXT_ALL_USAGE).toBe("*");

    const dir = mkdtempSync(join(tmpdir(), "next-skills-contract-"));
    dirs.push(dir);
    const badSkill = await handleAgentSkillsRequest(new Request("http://127.0.0.1/api/agent-skills", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "bogus" }),
    }), "/api/agent-skills", () => ({ home: dir, env: {}, version: "0.5.19" }));
    expect(badSkill?.status).toBe(400);

    const modelsHandler = createAgentModelsHandler(async () => null, async (a) => a === "codex" ? "not_installed" : a === "claude" ? "signed_out" : null);
    const missing = await modelsHandler(new Request("http://127.0.0.1/api/agents/models"), new URL("http://127.0.0.1/api/agents/models"));
    expect(missing.status).toBe(400);
    const notInst = await modelsHandler(new Request("http://127.0.0.1/api/agents/models?agent=codex"), new URL("http://127.0.0.1/api/agents/models?agent=codex"));
    expect(notInst.status).toBe(404);
    expect(((await notInst.json()) as { error: { code: string } }).error.code).toBe("agent_not_installed");
    const signedOut = await modelsHandler(new Request("http://127.0.0.1/api/agents/models?agent=claude"), new URL("http://127.0.0.1/api/agents/models?agent=claude"));
    expect(signedOut.status).toBe(404);
    expect(((await signedOut.json()) as { error: { code: string } }).error.code).toBe("agent_signed_out");
  });
});
