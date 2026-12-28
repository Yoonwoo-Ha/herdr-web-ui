import { afterEach, expect, it } from "bun:test";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { until } from "./collie.fixture.ts";
import { RUNNER, Runs } from "./collie-runs.ts";

const runs = it.skipIf(process.platform === "win32"), open: (() => unknown)[] = [];
afterEach(async () => { for (const ends of open.splice(0).reverse()) await ends(); });
/** The runner in a shell of its own, as the terminal of an agent has it. */
async function there() {
  const all = realpathSync(mkdtempSync(join(tmpdir(), "runs-"))), run = join(all, "run"), home = join(all, "ho'me");
  open.push(() => { rmSync(all, { recursive: true, force: true }); });
  for (const folder of [run, home]) mkdirSync(folder);
  const shell = Bun.spawn(["sh", "-c", `${RUNNER}\nwait $R`], { env: { ...process.env, D: run, LC_ALL: "xx_XX.UTF-8" }, stdin: "ignore", stdout: "ignore", stderr: "inherit", detached: true });
  const ends = async (): Promise<void> => { try { process.kill(-shell.pid, "SIGKILL"); } catch { /* it has ended */ } await shell.exited; };
  open.push(ends);
  await until(() => existsSync(join(run, "runs/next")));
  return { run, home, ends, at: new Runs(run), of: (name: string, file: string) => join(run, "runs", name, file) };
}
const lives = (pid: number): boolean => { try { return process.kill(pid, 0); } catch { return false; } };

runs("runs a command in the home as it is written, and tells what it said and how it ended", async () => {
  const { home, at } = await there();
  at.begin("a", `pwd; echo "it's \\"$((1 + 1))\\""; echo lost >&2; exit 3`, home);
  expect(await at.over("a")).toEqual({ text: `${home}\nit's "2"\nlost\n\nIt ended with 3.`, isError: true });
  // and finds the surroundings as they were
  at.begin("b", 'test -z "${PERL_BADLANG+x}${D+x}"', home);
  expect(await at.over("b")).toEqual({ text: "It said nothing.", isError: false });
}, 20_000);

runs("ends with a command what it left running in the background", async () => {
  const { home, at } = await there();
  at.begin("a", "sleep 60 & echo $! > child", home);
  expect(await at.over("a")).toEqual({ text: "It said nothing.", isError: false });
  await until(() => !lives(Number(readFileSync(join(home, "child"), "utf8"))));
}, 20_000);

runs("never runs one twice, and tells another Ovis what came of it", async () => {
  const { run, home, at } = await there(), count = join(home, "count");
  at.begin("a", "echo once >> count", home);
  await at.over("a");
  // neither by the same name nor by a word that comes through the pipe once more
  at.begin("a", "echo once >> count", home);
  appendFileSync(join(run, "runs/next"), "a\n");
  at.begin("b", "true", home);
  await at.over("b");
  expect(await new Runs(run).over("a")).toEqual({ text: "It said nothing.", isError: false });
  expect(readFileSync(count, "utf8")).toBe("once\n");
}, 20_000);

runs("ends all that a command has begun once somebody stops it, or its time is over, also where that takes force, and begins none that was stopped before", async () => {
  const { run, home, at, of } = await there(), pidIn = (name: string): number => Number(existsSync(join(home, name)) && readFileSync(join(home, name), "utf8"));
  at.begin("a", "trap '' TERM; sleep 60 & echo $! > child; while :; do sleep 1; done", home);
  await until(() => pidIn("child") > 0);
  at.stop("a");
  expect(await at.over("a")).toMatchObject({ isError: true, text: expect.stringContaining("The person stopped it.") });
  await until(() => !lives(pidIn("child")));
  // written down, and stopped before its name is through the pipe
  mkdirSync(join(run, "runs/b"));
  writeFileSync(of("b", "command"), `cd '${home.replace("'", "'\\''")}'; echo b > b`);
  writeFileSync(of("b", "seconds"), "9");
  at.stop("b");
  appendFileSync(join(run, "runs/next"), "b\n");
  expect(await at.over("b")).toEqual({ text: "The person stopped it. It had not begun.", isError: true });
  // and just as it begins: its name is through, and nobody is beside it yet
  mkdirSync(join(run, "runs/d"));
  writeFileSync(of("d", "command"), `cd '${home.replace("'", "'\\''")}'; echo d > b`);
  writeFileSync(of("d", "seconds"), "9");
  writeFileSync(of("d", "stop"), "");
  appendFileSync(join(run, "runs/next"), "d\n");
  expect(await at.over("d")).toEqual({ text: "The person stopped it.", isError: true });
  // nobody waits for this one, as while no Ovis is there
  at.begin("c", "echo $$ > last; sleep 60", home, 1_000);
  await until(() => pidIn("last") > 0);
  await until(() => !lives(pidIn("last")));
  expect(await at.over("c")).toMatchObject({ isError: true, text: expect.stringContaining("its time was over") });
  expect(existsSync(join(home, "b"))).toBe(false);
}, 30_000);

runs("ends a command with the shell of its terminal, and says that nobody knows of one that was never seen to begin", async () => {
  const { run, home, at, ends } = await there();
  at.begin("a", "echo $$ > pid; echo begun; sleep 60", home);
  await until(() => existsSync(join(home, "pid")) && readFileSync(join(home, "pid"), "utf8") !== "");
  await ends();
  expect(await at.over("a")).toEqual({ text: "begun\n\nIt was ended with the terminal it ran in.", isError: true });
  await until(() => !lives(Number(readFileSync(join(home, "pid"), "utf8"))));
  // its pipe is there still, and nobody reads from it
  at.begin("b", "echo b > b", home);
  expect(await at.over("b")).toMatchObject({ isError: true });
  expect([existsSync(join(home, "b")), await new Runs(join(run, "none")).over("c")]).toEqual([false, { text: "It was not begun, as Ovis ended or something failed just then.", isError: true }]);
}, 30_000);

runs("says that nobody knows where who was beside a command is gone, and waits no longer", async () => {
  const { home, at, of } = await there(), pid = join(home, "pid");
  at.begin("a", "echo $PPID > pid; sleep 60", home);
  await until(() => existsSync(pid) && readFileSync(pid, "utf8") !== "" && existsSync(of("a", "group")));
  process.kill(Number(readFileSync(pid, "utf8")), "SIGKILL");
  expect(await at.over("a")).toMatchObject({ isError: true, text: expect.stringMatching(/^Nobody knows how it ended/) });
  process.kill(-Number(readFileSync(of("a", "group"), "utf8")), "SIGKILL");
}, 20_000);

runs("ends a command that holds who is beside it, once somebody stops it", async () => {
  const { home, at } = await there(), pid = join(home, "pid");
  at.begin("a", "echo $$ > pid; while :; do kill -STOP $PPID; sleep 0.1; done", home);
  await until(() => existsSync(pid) && readFileSync(pid, "utf8") !== "");
  await Bun.sleep(300);
  at.stop("a");
  expect(await at.over("a")).toEqual({ text: "The person stopped it.", isError: true });
  await until(() => !lives(Number(readFileSync(pid, "utf8"))));
}, 30_000);

runs("tells the end of what is long, and ends one that says too much", async () => {
  const { home, at } = await there();
  at.begin("a", "seq 1 30000; echo last", home);
  const { text, isError } = (await at.over("a"))!;
  expect([text.length < 61_000, text.startsWith("("), text.endsWith("30000\nlast\n"), isError]).toEqual([true, true, true, false]);
  at.begin("b", "yes", home);
  expect(await at.over("b")).toMatchObject({ isError: true, text: expect.stringContaining("it said too much") });
}, 30_000);
