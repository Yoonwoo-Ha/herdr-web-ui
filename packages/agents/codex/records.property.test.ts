import { Database } from "bun:sqlite";
import { afterAll, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fc } from "../../protocol/property.test-helpers.ts";
import { codex } from "./agent.ts";

const root = realpathSync(mkdtempSync(join(tmpdir(), "codex-records-"))), before = process.env["CODEX_HOME"];
afterAll(() => {
  if (before === undefined) delete process.env["CODEX_HOME"]; else process.env["CODEX_HOME"] = before;
  rmSync(root, { recursive: true, force: true });
});
const uuid = (n: number): string => `01a2a8d5-814c-7e90-9128-${String(n).padStart(12, "0")}`;
/** Codex's list with an old conversation in it and so many newer ones elsewhere that only its folder or its ID leads there. */
const OLD = uuid(1), path = (id: string): string => join(root, "sessions", `rollout-2026-12-30T10-00-00-${id}.jsonl`), list = new Database(join(root, "state_5.sqlite"));
// nothing of it is to last
list.run("PRAGMA synchronous = OFF");
list.run("CREATE TABLE threads (id TEXT PRIMARY KEY, rollout_path TEXT, cwd TEXT, source TEXT, archived INTEGER, updated_at INTEGER)");
mkdirSync(join(root, "sessions"));
for (let n = 1; n <= 46; n++) {
  writeFileSync(path(uuid(n)), "{}\n");
  list.query("INSERT INTO threads VALUES (?, ?, ?, 'cli', 0, ?)").run(uuid(n), path(uuid(n)), `/srv/other${n}`, n);
}
afterAll(() => list.close());
async function found(folder: string, argv: readonly string[]): Promise<string[]> {
  process.env["CODEX_HOME"] = root;
  return (await codex.records!.of({ folder, processes: [{ pid: 2 ** 30, argv }], session: null })).map((one) => one.slice(-42, -6));
}

const option = fc.constantFrom(
  ["-s", "danger-full-access"], ["--sandbox=read-only"], ["-m", "gpt-6"], ["-c", "model_reasoning_effort=high"], ["-c", `notes="${uuid(7)}"`], ["-C", `/srv/${uuid(8)}/shop`], ["-C", uuid(8)], ["--add-dir", uuid(7)], ["-C", "resume"], ["-p", "work"], ["-a", "never"],
  ["--full-auto"], ["--yolo"], ["--no-alt-screen"], ["--search"], ["-i", `/srv/${uuid(9)}.png`], ["--add-dir", "/srv/resume"],
);
it("a Codex that goes on with a conversation has it among its own, wherever the ID stands among the options, and none that only an option is given (#6715)", async () => {
  await fc.assert(fc.asyncProperty(fc.array(option, { maxLength: 3 }), fc.array(option, { maxLength: 4 }), fc.array(option, { maxLength: 2 }), fc.boolean(), fc.boolean(), async (first, between, then, asks, launched) => {
    const argv = [...launched ? ["node", "/usr/local/bin/codex.js"] : ["codex"], ...first.flat(), "resume", ...between.flat(), OLD, ...then.flat(), ...asks ? [`Look at ${uuid(9)} too`] : []];
    expect((await found("/srv/shop", argv))[0]).toBe(OLD);
    // without it the newest of all comes first, and not one that a folder is called by
    const others = await found("/srv/shop", argv.filter((word) => word !== OLD));
    expect([others[0], others.includes(OLD)]).toEqual([uuid(46), false]);
  }), { examples: [[[], [["-s", "danger-full-access"]], [], false, false], [[["-m", "gpt-6"]], [["--full-auto"]], [], false, false], [[], [["-C", uuid(8)]], [], false, false]] });
});

const letters = fc.string({ unit: fc.constantFrom("a", "b", "k", "z", "é", "한", "ж", "7", " ", "-", "."), minLength: 1, maxLength: 8 }).map((name) => `x${name}x`), LARGE = fc.array(fc.boolean(), { minLength: 40, maxLength: 40 });
const written = (path: string, large: readonly boolean[]): string => Array.from(path, (letter, at) => large[at % large.length] ? letter.toUpperCase() : letter).join("");
/** Codex puts it before every path of Windows. */
const long = (path: string): string => path.startsWith("\\\\") ? `\\\\?\\UNC\\${path.slice(2)}` : `\\\\?\\${path}`;
it("a folder of Windows is the same one in whatever letters it is written down, and one of another name or system is not (#740, #714)", async () => {
  await fc.assert(fc.asyncProperty(fc.constantFrom("d:\\", "\\\\host\\share\\", "/srv/"), fc.array(letters, { minLength: 1, maxLength: 3 }), LARGE, LARGE, fc.boolean(), fc.boolean(), async (at, names, here, there, prefixed, given) => {
    const isWindows = at !== "/srv/", folder = `${at}${names.join(isWindows ? "\\" : "/")}`, asked = written(folder, here), stored = written(folder, there);
    list.query("UPDATE threads SET cwd = ? WHERE id = ?").run(isWindows && prefixed ? long(stored) : stored, OLD);
    expect((await found(isWindows && given ? long(asked) : asked, ["codex"])).indexOf(OLD)).toBe(isWindows || asked === stored ? 0 : -1);
    expect(await found(`${asked}x`, ["codex"])).not.toContain(OLD);
  }), { examples: [["d:\\", ["work", "app"], [false], [true, false], true, false], ["d:\\", ["work", "app"], [true, false], [false], true, false], ["d:\\", ["github", "doyle", "recorde"], [false], [false, false, false, true], true, false]] });
});

it("a command that a program of Codex's runs is told as JavaScript reads it, by whichever signs that is written (#8932)", async () => {
  // as it is written between quotes, and what that is
  const signs = [["\\X41", "X41"], ["\\x41", "A"], ["\\u0042", "B"], ["\\U0042", "U0042"], ["\\u{1f600}", "😀"], ["\\n", "\n"], ["\\t", "\t"], ["\\\\", "\\"], ["\\'", "'"], ["\\q", "q"], ["echo", "echo"], ["41", "41"], [" ", " "], ["한", "한"]] as const;
  await fc.assert(fc.asyncProperty(fc.array(fc.constantFrom(...signs), { minLength: 1, maxLength: 8 }), async (parts) => {
    const file = join(root, "sessions", `rollout-2026-12-30T10-00-00-${uuid(99)}.jsonl`), item = (payload: object): string => `${JSON.stringify({ timestamp: "2026-12-30T10:00:00.000Z", type: "response_item", payload })}\n`;
    writeFileSync(file, item({ type: "custom_tool_call", call_id: "c", name: "exec", input: `await tools.exec_command({cmd: 'do ${parts.map(([written]) => written).join("")}.'})` }));
    const { entries: [call] } = (await codex.records!.read(file))!;
    expect((await codex.records!.detail(file, call!.id))!.given["command"]).toBe(`do ${parts.map(([, is]) => is).join("")}.`);
  }), { numRuns: 100, examples: [[[signs[10], signs[12], signs[0]]]] });
});
