import { afterAll, beforeAll, describe, expect, it, spyOn } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { AgentSkillsResponse } from "../../../packages/protocol/agent-skills.ts";
import { createServer } from "../index.ts";
import { scanPaneCommands } from "../panes/commands.ts";
import { appBuild } from "../services/updates/app-revision.ts";

const TOKEN = "agent-skills-token";

describe("/api/agent-skills", () => {
  let root: string;
  // two Ovis servers of one person on one PC, each with its own state folder (the desktop app and the herdr plugin)
  let servers: ReturnType<typeof createServer>[];
  const ask = (server: ReturnType<typeof createServer>, init: RequestInit = {}) =>
    fetch(`http://127.0.0.1:${server.port}/api/agent-skills`, { ...init, headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" } });
  const read = async (server: ReturnType<typeof createServer>) => await (await ask(server)).json() as AgentSkillsResponse;
  const change = async (server: ReturnType<typeof createServer>, action: string) => {
    const response = await ask(server, { method: "POST", body: JSON.stringify({ action }) });
    return { status: response.status, body: await response.json() as AgentSkillsResponse & { error?: { code: string } } };
  };
  const home = () => join(root, "home");

  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), "ovis-agent-skills-route-"));
    mkdirSync(join(home(), ".claude"), { recursive: true });
    servers = ["state-a", "state-b"].map((state) => createServer({
      port: 0, hostname: "127.0.0.1", stateDir: join(root, state), token: TOKEN, machines: false, sidecar: false, tailscaleOwner: null,
      agentSkillsUser: { home: home(), env: {} },
    }));
  });
  afterAll(async () => {
    for (const server of servers) await server.stop();
    rmSync(root, { recursive: true, force: true });
  });

  it("reads, installs and removes the skills in the home it was given, and a removal holds for the other Ovis of the PC", async () => {
    const [first, second] = servers as [ReturnType<typeof createServer>, ReturnType<typeof createServer>];
    const before = await read(first);
    expect(before.app_version).toBe(appBuild.version());
    expect(before.skills.flatMap((skill) => skill.copies.map((copy) => copy.state))).toEqual(["missing", "missing", "missing", "missing"]);

    const installed = await change(first, "install");
    expect(installed.status).toBe(200);
    expect(installed.body.skills.flatMap((skill) => skill.copies.map((copy) => copy.version))).toEqual(Array(4).fill(appBuild.version()));
    expect(existsSync(join(home(), ".agents", "skills", "ovis-workspace", "SKILL.md"))).toBe(true);
    expect(existsSync(join(home(), ".claude", "skills", "ovis-setup", "SKILL.md"))).toBe(true);

    const removed = await change(first, "remove");
    expect(removed.body.removed).toBe(true);
    expect(existsSync(join(home(), ".agents", "skills", "ovis-workspace"))).toBe(false);
    expect((await read(second)).removed).toBe(true);

    expect((await change(second, "install")).body.removed).toBe(false);
    expect((await read(first)).removed).toBe(false);
  });

  it("lists the skills it installed or removed at once, also where the last list is still kept", async () => {
    const homeBefore = process.env["HOME"];
    process.env["HOME"] = home();
    let now = performance.now();
    using _clock = spyOn(performance, "now").mockImplementation(() => now);
    const lists = async () => {
      const scan = scanPaneCommands("claude", root);
      now += 1_000; // a slow scan, whose list is kept for 15 s
      return (await scan).some((command) => command.name === "ovis-setup");
    };
    try {
      await change(servers[0]!, "remove");
      expect(await lists()).toBe(false);
      await change(servers[0]!, "install");
      expect(await lists()).toBe(true);
      await change(servers[0]!, "remove");
      expect(await lists()).toBe(false);
    } finally {
      if (homeBefore === undefined) delete process.env["HOME"]; else process.env["HOME"] = homeBefore;
    }
  });

  it("refuses an action it does not know", async () => {
    const refused = await change(servers[0]!, "replace");
    expect([refused.status, refused.body.error?.code]).toEqual([400, "invalid_action"]);
  });
});
