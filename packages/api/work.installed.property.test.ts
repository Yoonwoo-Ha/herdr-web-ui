import { afterAll, afterEach, beforeAll, beforeEach, expect, it, jest, type Mock, spyOn } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { AGENTS } from "../agents/index.ts";
import { fc } from "../protocol/property.test-helpers.ts";
import type { Agents } from "../wire/v1.ts";
import type { Next } from "./index.ts";
import { asks, played } from "./played.fixture.ts";

const root = mkdtempSync(join(tmpdir(), "work-")), kept = ["HOME", "PATH", "SHELL"].map((name) => [name, process.env[name]] as const), printenv = Bun.which("printenv")!, SHELL = "/bin/sh";
/** The program that starts each agent. */
const PROGRAMS = new Map(AGENTS.flatMap((agent) => agent.start ? [[agent.id, agent.start({})[0]!] as const] : []));
/** Where a program stands in the home folder of its owner, and what its installer wrote into the file of their shell. In the first two Ovis looks by itself. */
const PLACES: Record<string, (program: string) => [file: string, line?: string]> = {
  given: (program) => [`usr/bin/${program}`],
  usual: (program) => [`.local/bin/${program}`],
  own: (program) => [`.${program}/bin/${program}`, `export PATH="$HOME/.${program}/bin:$PATH"`],
  alias: (program) => [`.${program}/local/${program}`, `alias ${program}="~/.${program}/local/${program}"`],
};
/** By this in its file a shell ends at the first program that fails. */
const STRICT = "set -e";
/** What somebody has their shell start, but not where Ovis only asks it. */
const STARTS = '[ -n "$OVIS_PATH_PROBE" ] || : > "$HOME/started"';

/** What happens on the PC: `undoes` takes the installer's line out, and the program stays. */
interface Step {
  does: "installs" | "removes" | "undoes" | "nothing"; agent: string; where: string;
  /** The seconds until the shell answers, the first time from then on and later; `leaves`: what it started holds its output open. */
  takes: readonly [number, number]; leaves: boolean;
  /** Whoever looks comes from installing it; `meanwhile`: they looked just before, too; `back`: so many seconds the clock is set back by then. */
  fresh: boolean; meanwhile: boolean; back: number;
}
/** One that usually takes longer than this keeps nobody waiting, and nobody waits longer than that for any. */
const SLOW = 5, MOST = 10;
/** So long the page waits for an answer. */
const PATIENCE = 20;

/** `last`: what the last shell took that was over. */
let next: Next, home = "", takes: readonly number[] = [0], last = 0, leaves = false, spawned: Mock<typeof Bun.spawn>;
/** What a shell says to each script, for as long as nothing changes. */
const says = new Map<string, Uint8Array>();
beforeAll(() => { next = played(join(root, "ovis"), { status: "idle", since: 1, asks: null, opens: null }); process.env["SHELL"] = SHELL; });
afterAll(() => { for (const [name, value] of kept) if (value === undefined) delete process.env[name]; else process.env[name] = value; rmSync(root, { recursive: true, force: true }); });
beforeEach(() => {
  // long ago: what is found here is old for whoever asks after it
  jest.useFakeTimers({ now: Date.UTC(2001, 0) });
  spawned = spyOn(Bun, "spawn").mockImplementation((([shell, , script]: string[], { env = process.env }: { env?: NodeJS.ProcessEnv }) => {
    if (shell !== SHELL) throw new Error(`Nobody starts ${shell} here`);
    const [seconds = 0, ...later] = takes, isOpen = leaves;
    if (later.length > 0) takes = later;
    // it reads the file of its owner as it begins, and is done with that only after a while
    if (!says.has(script!)) says.set(script!, Bun.spawnSync([SHELL, "-c", `. "$HOME/.profile"; ${script}`], { env }).stdout);
    const said = says.get(script!)!;
    // no process has this number
    return { pid: 5_000_000, stdout: new ReadableStream({ async start(stream) { await Bun.sleep(seconds * 1_000); stream.enqueue(said); if (!isOpen) stream.close(); last = seconds; }, cancel() { last = seconds; } }) };
  }) as never);
});
afterEach(() => { spawned.mockRestore(); jest.useRealTimers(); });

/** So many seconds go by, with all that happens in them. */
async function goes(seconds: number, step = 1): Promise<void> {
  for (let left = seconds; left > 0; left -= step) { jest.advanceTimersByTime(step * 1_000); for (let n = 0; n < 20; n++) await Promise.resolve(); }
}
/** Which agents new work offers, and after how many seconds. */
async function offers(fresh: boolean): Promise<{ agents: string[]; seconds: number }> {
  const from = Date.now();
  let answer: Response | undefined;
  void asks(next, "GET", `agents${fresh ? "?fresh=1" : ""}`).then((got) => { answer = got; });
  while (!answer) await goes(0.2, 0.2);
  const seconds = (Date.now() - from) / 1_000, { agents } = await answer.json() as Agents;
  return { agents: agents.map(({ id }) => id), seconds };
}

const step = fc.record({
  does: fc.constantFrom("installs", "installs", "removes", "undoes", "nothing"), agent: fc.constantFrom("claude", "codex", "opencode"), where: fc.constantFrom(...Object.keys(PLACES)),
  takes: fc.constantFrom([0.2, 0.2], [0.2, 0.2], [4, 4], [7, 0.2], [12, 0.2], [12, 12], [25, 25], [Infinity, 0.2]), leaves: fc.boolean(), fresh: fc.boolean(), meanwhile: fc.boolean(), back: fc.constantFrom(0, 0, 0, 3_600),
}) as fc.Arbitrary<Step>;
const NOTHING: Step = { does: "nothing", agent: "claude", where: "own", takes: [0.2, 0.2], leaves: false, fresh: true, meanwhile: false, back: 0 }, INSTALLS: Step = { ...NOTHING, does: "installs" };

it.skipIf(process.platform === "win32")("offers the agents that the person's own shell finds, soon after that changes and however long it takes to start, and no others (#3723, #4927, #4974, #5199)", async () => {
  let lives = 0;
  await fc.assert(fc.asyncProperty(fc.array(step, { minLength: 1, maxLength: 5 }), fc.boolean(), async (steps, isStrict) => {
    home = join(root, `${lives++}`);
    Object.assign(process.env, { HOME: home, PATH: join(home, "usr/bin") });
    mkdirSync(join(home, "usr/bin"), { recursive: true });
    symlinkSync(printenv, join(home, "usr/bin/printenv"));
    const files = new Set<string>(), lines = new Set([STARTS, ...isStrict ? [STRICT] : []]), isThere = ([file, line]: [string, string?]): boolean => files.has(file) && (!line || lines.has(line)), stands = (): void => { writeFileSync(join(home, ".profile"), [...lines, ""].join("\n")); says.clear(); };
    stands();
    /** What the shell takes by now. */
    let usual = 0;
    try {
      for (const { does, agent, where, fresh, meanwhile, back, ...shell } of steps) {
        const [file, line = ""] = PLACES[where]!(PROGRAMS.get(agent)!), path = join(home, file);
        ({ takes, leaves } = shell);
        if (meanwhile) { void offers(fresh); await goes(0.2, 0.2); }
        if (does === "installs") {
          mkdirSync(dirname(path), { recursive: true });
          writeFileSync(path, "#!/bin/sh\n", { mode: 0o755 });
          files.add(file);
          lines.add(line);
        } else if (does === "removes") { rmSync(path, { force: true }); files.delete(file); } else if (does === "undoes") lines.delete(line);
        stands();
        // whoever does not come from installing one may see what was there a minute ago
        await goes(fresh ? 4 : 61);
        if (back > 0) jest.setSystemTime(Date.now() - back * 1_000);
        const [first, then] = shell.takes, wasSlow = Math.min(last, usual) > SLOW, isSoon = !wasSlow && first + (meanwhile ? then : 0) < MOST;
        usual = then;
        const from = Date.now();
        let seen = await offers(fresh);
        expect(seen.seconds).toBeLessThan(wasSlow && !meanwhile ? 1 : PATIENCE);
        // else whoever looks again finds it within a minute, or two where a slow one was still at it
        for (; !isSoon && Date.now() - from < (wasSlow ? 90_000 : 45_000); seen = await offers(fresh)) await goes(10);
        expect(seen.agents).toEqual([...PROGRAMS].filter(([, program]) => Object.values(PLACES).some((place) => isThere(place(program)))).map(([id]) => id));
      }
      expect(existsSync(join(home, "started"))).toBe(false);
    } finally {
      // all shells are over, one that was quick is the last, and what it said is old: nothing of this life is left for the next one, or for another test
      await goes(90);
      [takes, leaves] = [[0.2], false];
      void offers(true);
      await goes(61);
      rmSync(home, { recursive: true });
    }
  }), {
    numRuns: 60,
    examples: [
      [[NOTHING, { ...INSTALLS, agent: "opencode" }], false],
      [[NOTHING, { ...INSTALLS, fresh: false, back: 3_600 }], false],
      [[{ ...INSTALLS, takes: [7, 0.2] }, { ...INSTALLS, agent: "codex" }], false],
      [[{ ...INSTALLS, takes: [7, 0.2], meanwhile: true }], false],
      [[{ ...INSTALLS, takes: [12, 0.2], fresh: false }, { ...INSTALLS, agent: "codex" }], false],
      [[{ ...INSTALLS, where: "alias" }, { ...NOTHING, does: "removes", where: "alias" }], false],
      [[{ ...INSTALLS, where: "alias" }, { ...NOTHING, does: "undoes", where: "alias" }], false],
      [[{ ...INSTALLS, takes: [4, 4], meanwhile: true }], false],
      [[{ ...INSTALLS, takes: [25, 25], fresh: false }, NOTHING], false],
      [[{ ...INSTALLS, leaves: true }], false],
      [[...PROGRAMS.keys()].map((agent, at) => ({ ...INSTALLS, agent, where: at % 2 ? "own" : "alias" })), false],
      [[{ ...INSTALLS, agent: "opencode", where: "alias" }], true],
    ],
  });
});
