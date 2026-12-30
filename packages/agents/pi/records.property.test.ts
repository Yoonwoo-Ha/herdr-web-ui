import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { fc } from "../../protocol/property.test-helpers.ts";
import type { Running } from "../agent.ts";
import { beside, surroundings } from "../homes.fixture.ts";
import { agentOf } from "../index.ts";

const root = realpathSync(mkdtempSync(join(tmpdir(), "pi-store-"))), ours = surroundings(["HOME", "USERPROFILE", "PI_CODING_AGENT_DIR", "PI_CODING_AGENT_SESSION_DIR"]);
afterAll(() => { ours.done(); rmSync(root, { recursive: true, force: true }); });

test.skipIf(process.platform !== "linux")("the conversations of a Pi are looked for where its own surroundings say, and those of a folder where ours do (#3832)", async () => {
  let runs = 0;
  const place = fc.constantFrom(null, "", "~/moved", "/moved", "by the way", "file:///moved", "file:///a%20folder%20of%20one's%20own");
  await fc.assert(fc.asyncProperty(place, place, fc.boolean(), async (agent, sessions, isOurs) => {
    const at = join(root, String(++runs)), folder = join(at, "shop"), name = `--${folder.slice(1).replaceAll("/", "-")}--`, to = (path: string): string => path.startsWith("file://") ? `${pathToFileURL(at).href}${path.slice("file://".length)}` : path.startsWith("/") ? join(at, path) : path;
    const env: Record<string, string> = { HOME: join(at, "home"), ...agent !== null && { PI_CODING_AGENT_DIR: to(agent) }, ...sessions !== null && { PI_CODING_AGENT_SESSION_DIR: to(sessions) } };
    const whole = (path: string): string => path.startsWith("file://") ? join(at, decodeURIComponent(path.slice("file://".length))) : path.startsWith("~") ? join(at, "home", path.slice(1)) : path.startsWith("/") ? join(at, path) : join(folder, path);
    // a store somebody chose has no folders in it
    const own = join(sessions ? whole(sessions) : join(agent ? whole(agent) : join(at, "home", ".pi", "agent"), "sessions", name), "2026-12-30T10-00-00-000Z_own.jsonl"), usual = join(at, "home/.pi/agent/sessions", name, "2026-12-30T10-00-00-000Z_usual.jsonl");
    for (const path of [folder, join(own, ".."), join(usual, "..")]) mkdirSync(path, { recursive: true });
    for (const [path, id] of [[usual, "usual"], [own, "own"]] as const) writeFileSync(path, `${JSON.stringify({ type: "session", version: 3, id, timestamp: "2026-12-30T10:00:00.000Z", cwd: folder })}\n`);
    ours.give(isOurs ? env : { HOME: join(at, "home") });
    const look = async (running: Running): Promise<void> => {
      const records = agentOf("pi")!.records!, found = await records.of(running);
      expect(found).toContain(own);
      // the usual one is another one's, where this one was told another
      expect(found.includes(usual)).toBe(!agent && !sessions);
      expect(await records.reported!(running, { agent: "pi", source: "herdr:pi", kind: "path", value: own })).toBe(own);
    };
    if (isOurs) await look({ folder, session: null, processes: [], past: true });
    else await beside(env, (pid) => look({ folder, session: null, processes: [{ pid, argv: ["pi"] }] }));
  }), { numRuns: 60, examples: [["/moved", null, false], [null, "/moved", true], ["file:///moved", null, false], [null, "file:///a%20folder%20of%20one's%20own", true]] });
});
