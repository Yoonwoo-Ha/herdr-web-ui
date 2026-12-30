import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { surroundings } from "../../../../packages/agents/homes.fixture.ts";
import { agentOf } from "../../../../packages/agents/index.ts";
import { fc } from "../../../../packages/protocol/property.test-helpers.ts";
import { omoAgentDir, omoSessionFolder } from "./omo.ts";

const root = realpathSync(mkdtempSync(join(tmpdir(), "omo-stores-"))), ours = surroundings(["HOME", "OMO_CODING_AGENT_DIR", "SENPI_CODING_AGENT_DIR", "PI_CODING_AGENT_DIR"]);
afterAll(() => { ours.done(); rmSync(root, { recursive: true, force: true }); });

test.skipIf(process.platform === "win32")("the chat reads the store of an OmO that its pane is held to, and the list that of a new one, whichever of its names moves that (#350, #1494)", async () => {
  const moved = fc.constantFrom("", "$AT/moved", "$AT/home/.omo/agent", "~/moved", "~", "by the way"), records = agentOf("omo")!.records!;
  let runs = 0;
  await fc.assert(fc.asyncProperty(fc.record({ OMO_CODING_AGENT_DIR: moved, SENPI_CODING_AGENT_DIR: moved, PI_CODING_AGENT_DIR: moved }, { requiredKeys: [] }), async (settings) => {
    const at = join(root, String(++runs)), home = join(at, "home"), shop = join(at, "shop"), given = Object.fromEntries(Object.entries(settings).map(([name, value]) => [name, value.replaceAll("$AT", at)]));
    const put = (agent: string): string => {
      const path = join(agent, "sessions", omoSessionFolder(shop), "2026-12-30T10-00-00-000Z_own.jsonl");
      mkdirSync(join(path, ".."), { recursive: true });
      writeFileSync(path, `${JSON.stringify({ type: "session", version: 3, id: "own", timestamp: "2026-12-30T10:00:00.000Z", cwd: shop })}\n`);
      return path;
    };
    put(join(home, ".omo", "agent"));
    const own = put(omoAgentDir(Object.entries(given).map(([name, value]) => `${name}=${value}`), home, shop));
    ours.give({ HOME: home, ...given });
    // nobody has such a number: it is as if this process had started it
    expect(await records.of({ folder: shop, session: null, processes: [{ pid: 2 ** 30, argv: ["omo"] }] })).toEqual([own]);
    expect(await records.of({ folder: shop, session: null, processes: [], past: true })).toEqual([own]);
  }), { examples: [[{ OMO_CODING_AGENT_DIR: "$AT/moved" }], [{ OMO_CODING_AGENT_DIR: "", SENPI_CODING_AGENT_DIR: "$AT/moved" }]] });
});
