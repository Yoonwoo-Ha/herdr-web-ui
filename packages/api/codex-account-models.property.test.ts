import { afterAll, expect, it } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { models } from "../agents/codex/models.ts";
import { fc } from "../protocol/property.test-helpers.ts";
import { Chats } from "./chats.ts";
import { runtimeOf } from "./collie.fixture.ts";

const NAMES = ["HOME", "PATH", "SHELL", "CODEX_HOME", "OPENAI_API_KEY"], was = NAMES.map((name) => process.env[name]);
const restore = (): void => { for (const [n, name] of NAMES.entries()) if (was[n] === undefined) delete process.env[name]; else process.env[name] = was[n]; };
afterAll(restore);

/** Says which home it was told to use and with which key, as the one model that it has, and notes that it was asked. */
const CODEX = `#!/bin/sh
read -r asked
home=\${CODEX_HOME:-$HOME/.codex}
echo "\${home%/}" >> "$HOME/asked"
printf '{"id":2,"result":{"data":[{"id":"%s","displayName":"%s","supportedReasoningEfforts":[]}]}}\\n' "\${home%/}" "\${OPENAI_API_KEY:-none}"
`;
const USUAL = ".codex", OTHERS = [".codex-team", ".codex-work", "work/second", "far away/.codex"];
const setup = fc.record({
  /** The home of each pane's Codex: the usual one by itself, or one that it was given. */
  panes: fc.array(fc.constantFrom(undefined, USUAL, ...OTHERS), { minLength: 1, maxLength: 5 }),
  /** What Ovis itself was given. */
  ours: fc.constantFrom(undefined, USUAL, ".codex-team", ".codex-team/", "work/second"),
  atOnce: fc.boolean(),
});

/** A process that was given this. It answers once it has begun: before that the system tells what we were given ourselves. */
async function begun(env: Record<string, string | undefined>): Promise<Bun.Subprocess<"pipe", "pipe">> {
  const one = Bun.spawn(["cat"], { env, stdin: "pipe", stdout: "pipe" });
  void one.stdin.write("\n");
  await one.stdin.flush();
  await one.stdout.getReader().read();
  return one;
}

// Windows tells of no process what it was given, nor macOS of one of its own programs, as `cat` is
it.skipIf(process.platform !== "linux")("has for each Codex the models of the account that it runs on, whatever others are asked about meanwhile and whichever Ovis itself has, and asks once for each (#9013)", async () => {
  await fc.assert(fc.asyncProperty(setup, async ({ panes, ours, atOnce }) => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "accounts-"))), at = (home: string): string => join(root, home);
    for (const folder of ["bin", USUAL, ...OTHERS]) mkdirSync(at(folder), { recursive: true });
    writeFileSync(at("bin/codex"), CODEX, { mode: 0o755 });
    Object.assign(process.env, { HOME: root, PATH: `${at("bin")}:${was[1]}`, SHELL: "/bin/sh", OPENAI_API_KEY: "ours" });
    if (ours === undefined) delete process.env["CODEX_HOME"]; else process.env["CODEX_HOME"] = at(ours);
    const started = await Promise.all(panes.map((home) => begun({ HOME: root, PATH: was[1], ...home && { CODEX_HOME: at(home) } })));
    try {
      const chats = new Chats({ ...runtimeOf(), history: async () => "", running: async (pane) => ({ folder: root, processes: [{ pid: started[Number(pane)]!.pid, argv: ["cat"] }], session: null }) });
      const ask = async (pane: number): Promise<string[] | undefined> => (await models.list(await chats.codexHome(String(pane))))?.map(({ id, name }) => `${id} ${name}`);
      const all = panes.map((_, pane) => pane), told = atOnce ? await Promise.all(all.map(ask)) : [];
      if (!atOnce) for (const pane of all) told.push(await ask(pane));
      const homes = panes.map((home) => at(home ?? USUAL)), own = at(ours ?? USUAL).replace(/\/$/, "");
      // the key of our own surroundings is that of the account that we have, and goes to no other
      expect(told).toEqual(homes.map((home) => [`${home} ${home === own ? "ours" : "none"}`]));
      expect(existsSync(at("asked")) && readFileSync(at("asked"), "utf8").trim().split("\n").sort()).toEqual([...new Set(homes)].sort());
    } finally {
      for (const one of started) one.kill();
      restore();
      rmSync(root, { recursive: true, force: true });
    }
  }), { numRuns: 40, examples: [[{ panes: [".codex-team", undefined], ours: undefined, atOnce: false }], [{ panes: [undefined, ".codex-team"], ours: ".codex-team", atOnce: true }]] });
}, 60_000);

it("asks for no account of this PC for a Codex on another machine", async () => {
  expect(await new Chats({ ...runtimeOf(), elsewhere: "other" }).codexHome("team")).toBeUndefined();
});
