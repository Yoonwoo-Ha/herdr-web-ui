import { afterEach, expect, it, setSystemTime, spyOn } from "bun:test";
import { chmodSync, linkSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Channel, type Place, strangers } from "./channel.ts";
import { born, collieFolder, runtimeFor, runtimeOf, until } from "./collie.fixture.ts";
import { HAND_ON } from "./hands.ts";
import type { Runtime } from "./runtime.ts";

// it runs in a pipe with a name, which Windows has otherwise
const runs = it.skipIf(process.platform === "win32"), open: { close: () => unknown }[] = [];
afterEach(async () => { setSystemTime(); await Promise.all(open.splice(0).reverse().map((one) => one.close())); });
const there = () => { const made = collieFolder(); open.push({ close: made.clear }); return made; };
const channelIn = ({ place }: { place: Place }, runtime = runtimeOf()): Channel => { const channel = new Channel(runtime, place); open.push(channel); return channel; };
/** As if twenty times as much time went by until it is there. */
const soon = async <Of>(what: Promise<Of>): Promise<Of> => { const tick = setInterval(() => setSystemTime(new Date(Date.now() + 1_000)), 50); try { return await what; } finally { clearInterval(tick); } };
const init = { type: "system", subtype: "init", session_id: "one" }, over = { type: "result", subtype: "success" };
const told = (line: any): string => line.request?.subtype ?? line.response?.request_id ?? line.message.content.slice(0, 6);

runs("sends each line whole and one after the other: one that has begun first, then Stop, an answer and the messages", async () => {
  const program = there(), channel = channelIn(program), long = "long. ".repeat(40_000);
  program.says(init);
  const first = channel.say(long);
  await Bun.sleep(60);
  program.says(program.asks("ask", "Bash", { command: "rm a" }));
  await until(() => channel.asks.length === 1);
  const second = channel.say("second"), answer = channel.answer(channel.asks[0]!, { behavior: "allow" }), stop = channel.stop();
  expect((await program.hears(4)).map(told)).toEqual(["long. ", "interrupt", "ask", "second"]);
  expect(await Promise.all([first, answer, second])).toEqual(["all", "all", "all"]);
  program.says(over);
  expect(await stop).toBe("all");
});

runs("gives up a line for which there is no room for ten seconds, and never the rest of one that has begun", async () => {
  const program = there(), channel = channelIn(program), first = channel.say("long. ".repeat(40_000));
  await Bun.sleep(60);
  const second = channel.say("second"), ends = new AbortController(), revoked = channel.say("revoked", ends.signal);
  await Bun.sleep(60);
  // of a device that may not write any more, it does not wait for its turn
  ends.abort();
  expect(await Promise.race([revoked, first, Bun.sleep(1_000)])).toBe("none");
  setSystemTime(new Date(Date.now() + 11_000));
  expect(await Promise.all([first, second])).toEqual(["part", "none"]);
  const third = channel.say("third.");
  expect((await program.hears(2)).map(told)).toEqual(["long. ", "third."]);
  expect(await third).toBe("all");
});

runs("ends a program that never hears of Stop, and the next message goes to a new one in the same conversation", async () => {
  const program = there(), runtime = runtimeFor(program);
  program.ranIn("w0:0");
  runtime.workspaces.push([program.called(), program.home]);
  const channel = channelIn(program, runtime);
  program.says(init);
  await until(() => channel.status === "working");
  const long = channel.say("long. ".repeat(40_000));
  await Bun.sleep(60);
  const stop = channel.stop();
  expect(await soon(Promise.all([stop, long]))).toEqual(["all", "part"]);
  setSystemTime();
  expect([runtime.did, channel.status]).toEqual([[{ do: "close_workspace", workspace: "w0" }], "done"]);
  expect(await channel.say("next")).toBe("all");
  expect((await program.hears(1)).map(told)).toEqual(["next"]);
  expect(readFileSync(join(program.run(), "start"), "utf8")).toContain("--resume 'one'");
}, 60_000);

runs("says that a stop is not certain where the program goes on and cannot be ended either", async () => {
  const program = there(), channel = channelIn(program);
  program.says(init);
  await until(() => channel.status === "working");
  expect(await soon(channel.stop())).toBe("part");
  expect(channel.status).toBe("working");
});

runs("begins no second program beside one that does not end", async () => {
  const program = there(), runtime = runtimeFor(program), channel = channelIn(program, { ...runtime, change: async (wanted) => wanted.do === "close_workspace" ? null : runtime.change(wanted) });
  // whom nobody has signed in is started anew
  program.says({ type: "assistant", error: "authentication_failed" });
  await until(() => channel.status === "idle" && channel.pid === null);
  await Bun.sleep(1_100);
  expect(await soon(channel.say("Hello").catch((error: Error) => error.message))).toBe("What Collie ran in cannot be ended");
  expect(runtime.did).toEqual([]);
});

runs("starts anew where an Ovis before it wrote half a line: the program would end at the next one", async () => {
  const program = there();
  program.ranIn("w0:0");
  const before = channelIn(program), long = before.say("long. ".repeat(40_000));
  await Bun.sleep(60);
  // the rest of it has a moment, and what has not begun does not go any more
  const closes = before.close(), late = before.say("late");
  expect(await Promise.race([closes, Bun.sleep(1_000).then(() => "waits")])).toBe("waits");
  await closes;
  expect(await late).toBe("none");
  const runtime = runtimeFor(program);
  runtime.workspaces.push([program.called(), program.home]);
  const after = channelIn(program, runtime);
  expect([await after.say("next"), await long]).toEqual(["all", "part"]);
  expect((await program.hears(1)).map(told)).toEqual(["next"]);
  await after.close();
  // one that went in whole leaves the program as it is
  expect(await channelIn(program).say("more")).toBe("all");
});

runs("begins a new conversation at once where the program ends before anybody saw it, as its conversation is gone", async () => {
  const program = there(), runtime = runtimeFor(program);
  program.ends();
  program.notes({ run: undefined, session: "one", title: "The one before", back: true });
  let starts = 0;
  const channel = channelIn(program, { ...runtime, type: async (...given) => {
    if (++starts > 1) return runtime.type(...given);
    const gone = Bun.spawn(["true"]);
    await gone.exited;
    writeFileSync(join(program.run(), "err"), "No conversation found with session ID: one\n");
    writeFileSync(join(program.run(), "pid"), `${gone.pid}\n`);
  } });
  const began = performance.now();
  expect(await channel.say("next")).toBe("all");
  expect([starts, performance.now() - began < 10_000]).toEqual([2, true]);
  expect(JSON.parse(readFileSync(join(program.folder, "session.json"), "utf8"))).toMatchObject({ title: "next" });
}, 30_000);

runs("begins a new conversation where the terminal of the lost one closes by itself just as it is to be closed", async () => {
  const program = there(), runtime = runtimeFor(program);
  program.ends();
  program.notes({ run: undefined, session: "one", title: "The one before", back: true });
  let starts = 0;
  const channel = channelIn(program, { ...runtime, async change(change, ...more) {
    const done = await runtime.change(change, ...more);
    if (change.do === "close_workspace") throw new Error("There is no such workspace");
    return done;
  }, type: async (...given) => {
    if (++starts > 1) return runtime.type(...given);
    const gone = Bun.spawn(["true"]);
    await gone.exited;
    writeFileSync(join(program.run(), "err"), "No conversation found with session ID: one\n");
    writeFileSync(join(program.run(), "pid"), `${gone.pid}\n`);
  } });
  expect([await channel.say("next"), starts]).toEqual(["all", 2]);
}, 30_000);

runs("takes no program for one that has ended because nobody can tell when it began", async () => {
  const program = there(), runtime = runtimeFor(program);
  program.ends();
  program.notes({ run: undefined, session: "one", title: "The one before" });
  let starts = 0;
  const channel = channelIn({ place: { ...program.place, born: () => null } }, { ...runtime, type: async (...given) => {
    starts += 1;
    writeFileSync(join(program.run(), "err"), "No conversation found with session ID: one\n");
    writeFileSync(join(program.run(), "pid"), `${process.pid}\n`);
    // it hears only several looks later
    void Bun.sleep(300).then(() => runtime.type(...given));
  } });
  expect(await channel.say("next")).toBe("all");
  expect([starts, channel.session]).toEqual([1, "one"]);
}, 30_000);

it("closes the home of every other Collie by its name, also of one that is not made yet, and never its own", () => {
  const isShut = (home: string, path: string): boolean => strangers("/p/ovis-collies", home).some((pattern) => new Bun.Glob(`${pattern}/**`).match(path)), own = "/p/ovis-collies/collie-1a2b3c4d";
  for (const other of ["1a2b3c4e", "0a2b3c4d", "ffffffff", "1a2b4c4d"]) expect([isShut(own, `/p/ovis-collies/collie-${other}/MEMORY.md`), isShut("/p/ovis-collie", `/p/ovis-collies/collie-${other}/MEMORY.md`)]).toEqual([true, true]);
  expect([isShut(own, `${own}/MEMORY.md`), isShut("/p/ovis-collie", "/p/ovis-collie/MEMORY.md")]).toEqual([false, false]);
});

runs("asks before it hands anything on while news is still on its way, also where the person writes meanwhile", async () => {
  const program = there(), gate = Promise.withResolvers<void>();
  program.ends();
  program.notes({ run: undefined, allows: "all" });
  const channel = channelIn(program, runtimeFor(program, () => gate.promise)), news = channel.say("[Ovis] One is done", undefined, null, true), mine = channel.say("Thanks");
  gate.resolve();
  expect(await Promise.all([news, mine])).toEqual(["all", "all"]);
  await program.hears(2);
  program.says(program.asks("a", HAND_ON, { name: "Shop", agent: "codex", work: "Mend it" }), program.asks("b", "Bash", { command: "rm a" }));
  expect(await program.hears(1)).toMatchObject([{ response: { request_id: "b", response: { behavior: "allow" } } }]);
  expect(channel.asks.map(({ id }) => id)).toEqual(["a"]);
}, 20_000);

runs("tells what came of a call to no other program that has begun meanwhile", async () => {
  const program = there(), begun = Promise.withResolvers<void>(), gate = Promise.withResolvers<string>(), work = { name: "Shop", agent: "codex", work: "Mend it" };
  program.ends();
  program.notes({ run: undefined, allows: "all" });
  const channel = channelIn(program, runtimeFor(program));
  channel.calls = () => { begun.resolve(); return gate.promise; };
  expect(await channel.say("One")).toBe("all");
  await program.hears(1);
  program.says(program.asks("a", HAND_ON, work));
  await program.hears(1);
  program.says({ type: "control_request", request_id: "call", request: { subtype: "mcp_message", server_name: "ovis", message: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "hand_on", arguments: work, _meta: { "claudecode/toolUseId": "use-a" } } } } });
  await begun.promise;
  program.ends();
  await until(() => channel.status !== "working");
  expect(await channel.say("Two")).toBe("all");
  gate.resolve("Shop has begun");
  await gate.promise;
  await Bun.sleep(0);
  expect(await channel.say("Three")).toBe("all");
  expect(await program.hears(2)).toMatchObject([{ message: { content: "Two" } }, { message: { content: "Three" } }]);
}, 20_000);

runs("takes back a start with Stop: nothing is said, and neither the program nor its terminal is left", async () => {
  const program = there(), goes = Promise.withResolvers<void>(), runtime = runtimeFor(program, () => goes.promise), channel = channelIn(program, runtime);
  program.ends();
  const say = channel.say("Hello");
  await Bun.sleep(60);
  // the runtime is still about to make the terminal
  const stop = channel.stop();
  expect(await Promise.race([stop, Bun.sleep(300).then(() => "waits")])).toBe("waits");
  const again = channel.say("Again");
  goes.resolve();
  expect([await stop, await say]).toEqual(["all", "none"]);
  // what was said after it goes to a program of its own
  expect([await again, (await program.hears(1)).map(told)]).toEqual(["all", ["Again"]]);
  expect(runtime.did.map((change) => change.do)).toEqual(["new_workspace", "close_workspace", "new_workspace"]);
  expect(runtime.workspaces.length).toBe(1);
  expect(readdirSync(program.folder).filter((name) => name !== "session.json")).toEqual([program.run().split("/").at(-1)!]);
}, 60_000);

runs("says that the Stop of a start is not certain while the runtime does not answer, and closes the terminal once that is there", async () => {
  const program = there(), goes = Promise.withResolvers<void>(), runtime = runtimeFor(program, () => goes.promise), channel = channelIn(program, runtime);
  program.ends();
  const say = channel.say("Hello");
  await Bun.sleep(60);
  expect(await channel.stop()).toBe("part");
  expect(runtime.workspaces).toEqual([]);
  goes.resolve();
  expect(await say).toBe("none");
  expect(runtime.did.map((change) => change.do)).toEqual(["new_workspace", "close_workspace"]);
  expect(runtime.workspaces).toEqual([]);
}, 60_000);

runs("knows a terminal for its own until that is closed, also where the runtime did not answer the first time", async () => {
  const program = there(), runtime = runtimeFor(program), channel = channelIn(program, { ...runtime, read: () => isThere ? runtime.read() : Promise.reject(new Error("Nobody answers")) });
  let isThere = true;
  program.ends();
  expect(await channel.say("Hello")).toBe("all");
  const called = program.called();
  program.says(init);
  isThere = false;
  program.ends();
  await until(() => channel.pid === null);
  expect(await channel.say("Again")).toBe("failed");
  expect([channel.owns(called, ["w0:0"]), runtime.workspaces.length]).toEqual([true, 1]);
  isThere = true;
  expect(await channel.say("Again")).toBe("all");
  expect(runtime.workspaces.map(([name]) => name)).toEqual([program.called()]);
}, 60_000);

runs("takes each file away that it has read, also while words go on and a question is open, and an Ovis that starts anew knows all of it", async () => {
  const program = there(), channel = channelIn(program), part = (event: object): object => ({ type: "stream_event", event }), names = () => program.files().map((path) => path.split("/").at(-1)!);
  program.says(init, part({ type: "content_block_start", content_block: { type: "text" } }), part({ type: "content_block_delta", delta: { type: "text_delta", text: "One " } }), program.asks("ask", "Bash", { command: "rm a" }), program.asks("more", "Write", { file_path: "/a" }), '{"type":"stream_event",');
  await until(() => channel.asks.length === 2);
  await Promise.all([channel.answer(channel.asks[0]!, { behavior: "deny" }), program.hears(1)]);
  // a line that goes on in the next file: the one it began in is needed until it is whole
  program.turns();
  await Bun.sleep(1_200);
  expect([names(), channel.words?.text]).toEqual([["0", "1"], "One "]);
  program.says(`${JSON.stringify({ event: { type: "content_block_delta", delta: { type: "text_delta", text: "two " } } }).slice(1)}\n`);
  program.turns();
  await until(() => names().join() === "2");
  await channel.close();
  // written down before the answer that comes from the next one, and read on by that
  const after = channelIn(program);
  expect([after.status, after.session, after.words, after.asks.map(({ id }) => id)]).toEqual(["blocked", "one", { part: 1, text: "One two " }, ["more"]]);
  await Promise.all([after.answer(after.asks[0]!, { behavior: "deny" }), program.hears(1)]);
  await after.close();
  const last = channelIn(program);
  expect([last.status, last.asks]).toEqual(["working", []]);
  program.says(part({ type: "content_block_delta", delta: { type: "text_delta", text: "three" } }), over);
  await until(() => last.status === "done");
  expect(last.words).toEqual({ part: 1, text: "One two three", over: true });
  // none of it is of another conversation, whose first answer never comes
  program.says({ ...init, session_id: "two" });
  await until(() => last.session === "two");
  program.ends();
  await until(() => last.status === "done");
  expect(last.halves).toMatchObject([{ session: "two", text: "", stopped: false }]);
}, 15_000);

/** A program of its own in place of claude, started as that is: told "Count" it says so many words in one block, as fast as it can, and does not end where nobody takes them; with "hang" it does nothing any more then. `changed`: how its start is another one here. */
function counting(many: number, changed: (start: string, bin: string) => string) {
  const program = there(), bin = join(program.folder, "../bin"), shells: Bun.Subprocess[] = [];
  mkdirSync(bin);
  writeFileSync(join(bin, "claude.ts"), `if (process.argv[2] === "auth") process.exit(0);
    const { writeSync } = await import("node:fs"), tells = (event) => says({ type: "stream_event", event });
    const says = (line) => { let left = Buffer.from(JSON.stringify(line) + "\\n"); while (left.length) try { left = left.subarray(writeSync(1, left)); } catch { Bun.sleepSync(60_000); } };
    let heard = "";
    for await (const some of process.stdin) {
      heard += some;
      if (heard.includes("initialize") && heard.endsWith("\\n")) { says({ type: "control_response", response: { request_id: JSON.parse(heard).request_id } }); heard = ""; }
      if (!heard.includes("Count") || !heard.endsWith("\\n")) continue;
      says({ type: "system", subtype: "init", session_id: "one" });
      tells({ type: "content_block_start", content_block: { type: "text" } });
      for (let i = 0; i < ${many}; i++) {
        if (heard.includes("rest") && i === ${many / 10}) while (!await Bun.file("${bin}/goes-on").exists()) await Bun.sleep(20);
        tells({ type: "content_block_delta", delta: { type: "text_delta", text: i + " " }, more: "x".repeat(300) });
      }
      if (heard.includes("hang")) Bun.sleepSync(60_000);
      says({ type: "result" });
      process.exit(0);
    }`);
  writeFileSync(join(bin, "claude"), `#!/bin/sh\nexec '${process.execPath}' '${join(bin, "claude.ts")}' "$@"\n`, { mode: 0o700 });
  program.ends();
  const runtime: Runtime = { ...runtimeFor(program), async type() {
    const start = join(program.run(), "start");
    writeFileSync(start, changed(readFileSync(start, "utf8"), bin));
    const shell = Bun.spawn(["sh", start], { env: { ...process.env, PATH: `${bin}:${process.env["PATH"]}` }, stdin: "ignore", stdout: "ignore", stderr: "ignore" });
    shells.push(shell);
    open.push({ close: () => { shell.kill("SIGKILL"); } });
  } };
  return { program, runtime, channel: channelIn(program, runtime), shells, counted: (text = ""): number => text.split(" ").length - 1 };
}

runs("hears all that was said on a Mac, whose dd keeps what came until a whole piece of it is there", async () => {
  const { channel, shells } = counting(5, (start, bin) => {
    writeFileSync(join(bin, "uname"), "#!/bin/sh\necho Darwin\n", { mode: 0o700 });
    // as that of a Mac does; a Mac has it by itself
    if (process.platform !== "darwin") writeFileSync(join(bin, "dd"), `#!/bin/sh\nPATH=\${PATH#*:}\ncase " $* " in *" obs=1 "*) exec dd "$@";; esac\nexec dd "$@" iflag=fullblock\n`, { mode: 0o700 });
    return start;
  });
  expect(await channel.say("Count, and hang")).toBe("all");
  await until(() => channel.words?.text === "0 1 2 3 4 ");
  // its start ends once nothing of it is left
  process.kill(channel.pid!, "SIGKILL");
  await shells[0]!.exited;
});

runs("loses no word of an answer without an end, and neither does that fill the disk, also while no Ovis runs", async () => {
  // as it is, but with files much shorter
  let most = Infinity;
  const many = 20_000, { program, channel, shells, counted } = counting(many, (start) => { most = [/bs=(\d+)/, /count=(\d+)/, /n - (\d+)/].reduce((all, one) => all * Number(one.exec(start)![1]), 1); return start.replace("count=500", "count=16"); });
  const size = (): number => program.files().reduce((sum, path) => sum + (statSync(path, { throwIfNoEntry: false })?.size ?? 0), 0);
  // it says the first tenth, and the others once no Ovis reads them: one that does may be as fast as it
  expect(await channel.say("Count, with a rest")).toBe("all");
  await until(() => counted(channel.words?.text) === many / 10, 20_000);
  await channel.close();
  writeFileSync(join(program.folder, "../bin/goes-on"), "");
  // it stands still once 64 files wait, which are 64 MB
  expect(most).toBeLessThan(66_000_000);
  let before = -1;
  // not before they are there: a busy computer may rest as long between two words
  await until(() => program.files().length > 60, 20_000);
  for (let now = size(); now !== before; now = size()) { before = now; await Bun.sleep(1_500); }
  expect(shells[0]!.exitCode).toBeNull();
  const files = program.files().length;
  expect([files > 60 && files <= 66, before <= 66 * 16 * 2_048]).toEqual([true, true]);
  // and goes on with the next Ovis, which knows all that the one before it was told
  const next = channelIn(program);
  expect(counted(next.words?.text)).toBeGreaterThan(many / 10);
  await until(() => next.status === "done", 20_000);
  expect(next.words!.text === Array.from({ length: many }, (_, i) => `${i} `).join("")).toBe(true);
  expect(await shells[0]!.exited).toBe(0);
  await until(() => program.files().length === 1);
}, 90_000);

runs("ends the program on a full disk, and keeps all that its answer had by then: for a new Ovis, and through the next message once there is room", async () => {
  // the fifth file finds room for a part of it, and what Ovis writes down for none
  const many = 3_000, { program, runtime, channel, shells } = counting(many, (start, bin) => {
    writeFileSync(join(bin, "dd"), `#!/bin/sh\nPATH=\${PATH#*:}\ncase "$*" in */4) [ -e '${bin}/room' ] || { chmod 500 '${program.folder}'; dd "$@" count=5; exit 1; };; esac\nexec dd "$@"\n`, { mode: 0o700 });
    return start.replace("count=500", "count=16");
  });
  const { folder } = program, all = Array.from({ length: many }, (_, i) => `${i} `).join("");
  open.push({ close: () => { chmodSync(folder, 0o700); } });
  expect(await channel.say("Count")).toBe("all");
  // so many lines take their time on a busy machine
  await until(() => channel.status === "done", 20_000);
  await shells[0]!.exited;
  const files = program.files(), last = readFileSync(files.at(-1)!, "utf8").split("\n").at(-2)!, [half] = channel.halves;
  expect(half).toMatchObject({ session: "one", stopped: false });
  expect([files.length > 0, all.startsWith(half!.text), half!.text.endsWith(` ${JSON.parse(last).event.delta.text}`), channel.pid]).toEqual([true, true, true, null]);
  // still without room nothing goes, and nothing is taken away
  const kept = () => program.files().map((path) => readFileSync(path, "utf8")), before = kept();
  expect(await channel.say("Count").catch((error: Error) => error.message)).toBe("What Collie said last cannot be written down");
  expect([before.length > 0, kept()]).toEqual([true, before]);
  await channel.close();
  const next = channelIn(program, runtime);
  expect(next.halves.map(({ text }) => text)).toEqual([half!.text]);
  chmodSync(folder, 0o700);
  writeFileSync(join(folder, "../bin/room"), "");
  expect(await next.say("Count")).toBe("all");
  await until(() => next.status === "done", 20_000);
  expect([next.words!.text === all, readdirSync(folder).sort()]).toEqual([true, [program.run().split("/").at(-1)!, "session.json"].sort()]);
  await next.close();
  expect(channelIn(program).halves.map(({ text }) => text)).toEqual([half!.text]);
}, 60_000);

runs("keeps also what a program said that Stop had to end, and takes for cut off no answer that was finished", async () => {
  const many = 2_000, { program, runtime, channel, shells } = counting(many, (start) => start), all = Array.from({ length: many }, (_, i) => `${i} `).join("");
  expect(await channel.say("Count and hang")).toBe("all");
  await until(() => channel.words?.text === all, 20_000);
  // this one is noted while it starts
  const { pid } = channel;
  expect(JSON.parse(readFileSync(join(program.folder, "session.json"), "utf8")).began).toEqual({ pid, born: born(pid!) });
  expect(await soon(channel.stop())).toBe("all");
  setSystemTime();
  await shells[0]!.exited;
  expect(channel.halves).toMatchObject([{ session: "one", text: all, stopped: true }]);
  await channel.close();
  const next = channelIn(program, runtime);
  expect(await next.say("Count")).toBe("all");
  await until(() => next.pid === null, 20_000);
  expect([next.status, next.words?.text === all, next.halves.length]).toEqual(["done", true, 1]);
}, 60_000);

const event = (event: object): object => ({ type: "stream_event", event }), delta = (text: string): object => event({ type: "content_block_delta", delta: { type: "text_delta", text } });

runs("keeps of an answer that was cut off what its record has not, though the same words stand elsewhere in that", async () => {
  const whole = 'The "whole" of it.\n', line = (type: "user" | "assistant", id: string | undefined, content: unknown): string => `${JSON.stringify({ type, message: { role: type, id, content } })}\n`;
  const text = (text: string) => [{ type: "thinking", thinking: text }, { type: "text", text }], tool = [event({ type: "message_start", message: { id: "msg_3" } }), event({ type: "content_block_start", content_block: { type: "tool_use" } })];
  for (const { asked = "Go", said = whole, has = [], ends = true, over = true, more = [], left = said } of [
    // it has it already, whole or as far as it came: that would stand there twice
    { has: [{ id: "msg_2", said: whole }], left: "" }, { said: "The", has: [{ id: "msg_2", said: "The" }], over: false, left: "" },
    // so also where it was at a tool by then, for which it says nothing
    { has: [{ id: "msg_2", said: whole }], more: tool, left: "" }, { more: tool },
    // without the end of its line nobody reads it there, until that comes
    { has: [{ id: "msg_2", said: whole }], ends: false }, { said: "OK", has: [{ id: "msg_1", said: "OK" }], ends: false },
    // the person's own words, those of an answer before it, and another part of this one
    { asked: "say OK", said: "OK" }, { asked: "OK", said: "OK", has: [{ id: "msg_1", said: "OK" }] }, { said: "msg_2", has: [{ id: "msg_1", said: "msg_2" }] }, { said: "OK", has: [{ id: "msg_2", said: "OK, I look." }] }, { said: "The", over: false, has: [{ id: "msg_1", said: whole }] },
  ]) {
    const program = there(), record = join(program.folder, "../one.jsonl");
    const before = [line("user", undefined, asked), line("user", "msg_2", text(asked))].join(""), last = has.map(({ id, said }) => line("assistant", id, text(said))).join("");
    writeFileSync(record, `${before}${ends ? last : last.slice(0, -1)}`);
    program.notes({ session: "one", record });
    program.says(init, event({ type: "message_start", message: { id: "msg_2" } }), event({ type: "content_block_start", content_block: { type: "text" } }), delta(said), ...over ? [event({ type: "content_block_stop" })] : [], ...more);
    // what was said there is gone for the next Ovis, but not of which message it was
    const first = channelIn(program);
    program.turns();
    await until(() => program.files().length === 1);
    await first.close();
    const channel = channelIn(program);
    expect(channel.words).toEqual({ part: 1, text: said, ...over && { over } });
    program.ends();
    await until(() => channel.status === "done");
    expect(channel.halves).toMatchObject([{ place: statSync(record).size, text: left }]);
    expect(channel.halves[0]!.line).toBe(!ends && has[0]!.id === "msg_2" ? Buffer.byteLength(before) : undefined);
  }
}, 40_000);

runs("reads on after a program has ended for as long as more of what it said is written down", async () => {
  const program = there(), channel = channelIn(program), many = 60;
  program.says(init, event({ type: "content_block_start", content_block: { type: "text" } }));
  await until(() => channel.status === "working");
  program.ends();
  for (let i = 0; i < many; i++) { program.says(delta(`${i} `)); await Bun.sleep(30); }
  await until(() => channel.status === "done");
  expect(channel.halves[0]!.text).toBe(Array.from({ length: many }, (_, i) => `${i} `).join(""));
});

runs("reads a line that is longer than it reads at once, and all that stands around it", async () => {
  const program = there(), channel = channelIn(program), picture = { type: "noise", text: "가".repeat(3_000_000) };
  program.says(init, picture, picture, program.asks("ask", "Bash", {}), picture, program.asks("more", "Bash", {}));
  await until(() => channel.asks.length === 2);
  expect(channel.session).toBe("one");
  // one without an end would fill the memory: from some length on nothing of it is heard, but all that comes after it
  program.says({ ...init, session_id: "long", more: "x".repeat(20_000_000) }, program.asks("last", "Bash", {}));
  await until(() => channel.asks.length === 3);
  expect(channel.session).toBe("one");
});

runs("knows all again after a restart: the conversation, the words, and which question was answered and which was not", async () => {
  const program = there(), before = channelIn(program), delta = (text: string): object => ({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text } } });
  program.says(init, { type: "stream_event", event: { type: "content_block_start", content_block: { type: "text" } } }, delta("half "), delta("an answer"), program.asks("a", "Bash", {}), program.asks("b", "Write", {}));
  await until(() => before.asks.length === 2);
  await Promise.all([before.answer(before.asks[0]!, { behavior: "allow" }), program.hears(1)]);
  await before.close();
  // cut off by a crash, and whole a moment later
  program.says('{"type":"control_cancel_request",');
  const after = channelIn(program);
  expect(after).toMatchObject({ session: "one", status: "blocked", asks: [{ id: "b", tool: "Write" }], words: { text: "half an answer" } });
  program.says('"request_id":"b"}\n');
  await until(() => after.asks.length === 0);
  expect(after.status).toBe("working");
});

runs("waits for nobody any more once the program has ended, and says nothing to it then", async () => {
  const program = there(), channel = channelIn(program);
  program.says(init, program.asks("ask", "Bash", {}));
  await until(() => channel.status === "blocked");
  const [ask] = channel.asks;
  program.ends();
  await until(() => channel.status === "done");
  expect([channel.asks, channel.pid, await channel.answer(ask!, { behavior: "allow" })]).toEqual([[], null, "gone"]);
});

runs("takes for its own the workspace alone that has the mark of this start and its one terminal, from the first moment, and no other after that has ended", async () => {
  const program = there(), { home } = program, seen: boolean[] = [];
  const runtime = runtimeFor(program, async () => { seen.push(channel.owns("Collie", ["w1:0"]), channel.owns(program.called(), ["w1:0"]), channel.owns(program.called(), ["w1:0", "w1:1"])); }), channel = channelIn(program, runtime);
  // called as Collie is and in its folder, but somebody has made it, before it starts or while that is under way
  runtime.workspaces.push(["Collie", home]);
  program.ends();
  expect(await channel.say("Hello")).toBe("all");
  expect(seen).toEqual([false, true, false]);
  const first = program.called(), looks = (one: Channel) => [["Collie", "w1:0"], [first, "w1:0"], [first, "w1:0", "w1:1"], [first, "w9:0"], [first], ["Shop", "w1:0"]].map(([name, ...panes]) => one.owns(name!, panes));
  expect([looks(channel), looks(channelIn(program))]).toEqual([[false, true, false, false, false, false], [false, true, false, false, false, false]]);
  program.ends();
  await until(() => channel.pid === null);
  expect(await channel.say("Again")).toBe("all");
  expect(runtime.did.map((change) => change.do === "close_workspace" ? change.workspace : change.do)).toEqual(["new_workspace", "w1", "new_workspace"]);
  // the runtime may give the same id to somebody's terminal then
  expect([program.called() === first, ...looks(channel)]).toEqual([false, false, false, false, false, false, false]);
});

runs("ends the program of this very start alone, whoever has the number that it had", async () => {
  const program = there(), others = join(program.folder, "deadbeef/settings.json"), own = join(program.run(), "settings.json");
  const begins = (settings: string) => { mkdirSync(join(settings, ".."), { recursive: true }); writeFileSync(settings, ""); const one = Bun.spawn(["tail", "-f", settings], { stdout: "ignore" }); open.push({ close: () => { one.kill("SIGKILL"); } }); return one; };
  const somebodys = begins(others), reads = begins(own), collies = begins(own);
  program.says(init);
  /** An Ovis that starts with this written down stops it. */
  const stops = async (began: object | undefined, pid = 0): Promise<void> => {
    program.notes({ began });
    writeFileSync(join(program.run(), "pid"), `${pid}\n`);
    const channel = channelIn(program);
    expect([channel.status, await soon(channel.stop())]).toEqual(["working", "part"]);
    await channel.close();
  };
  // somebody else has the number by now: one that was begun with other settings, one that reads the very same but began at another time, and one of whom nothing is noted
  await stops({ pid: somebodys.pid, born: born(somebodys.pid) }, somebodys.pid);
  await stops({ pid: reads.pid, born: born(reads.pid)! - 1_000 }, reads.pid);
  await stops(undefined, reads.pid);
  expect([somebodys, reads].map(({ exitCode, signalCode }) => [exitCode, signalCode])).toEqual([[null, null], [null, null]]);
  await stops({ pid: collies.pid, born: born(collies.pid) });
  await collies.exited;
  expect([collies, somebodys, reads].map(({ signalCode }) => signalCode)).toEqual(["SIGKILL", null, null]);
}, 60_000);

runs("writes nothing into a home that is another one by now", async () => {
  const program = there(), channel = channelIn(program, runtimeFor(program)), other = join(program.home, "../project"), says = () => channel.say("Hello").catch((error: Error) => error.message);
  // where new folders are open to a group, this one would be refused for that
  mkdirSync(other, { mode: 0o700 });
  program.ends();
  renameSync(program.home, `${program.home}-old`);
  symlinkSync(other, program.home);
  expect(await says()).toBe(`${program.home} is no folder of Collie's own`);
  // and neither does an Ovis that looked before the link was there, and begins after that
  expect(() => channelIn(program)).toThrow("is no folder of Collie's own");
  expect(readdirSync(other)).toEqual([]);
  rmSync(program.home);
  renameSync(other, program.home);
  expect(await says()).toBe(`${program.home} is not the folder it was`);
  expect(readdirSync(program.home)).toEqual([]);
});

runs("hands over nothing at its start that is a link or no ordinary file, whoever put it there, and writes nothing then", async () => {
  const program = there(), channel = channelIn(program, runtimeFor(program)), key = join(program.home, "../id_rsa"), at = (name: string) => join(program.home, name);
  writeFileSync(key, "KEY");
  mkdirSync(at(".claude/rules"), { recursive: true });
  program.ends();
  const said = spyOn(console, "error").mockImplementation(() => {});
  try {
    for (const name of ["MEMORY.md", "AGENTS.md", "CLAUDE.md", "CLAUDE.local.md", ".mcp.json", ".claude/settings.json", ".claude/rules/more.md"]) for (const puts of [symlinkSync, linkSync, (_: string, path: string) => mkdirSync(join(path, "one"), { recursive: true })]) {
      if (puts !== symlinkSync && puts !== linkSync && name.startsWith(".claude/")) continue;
      puts(key, at(name));
      expect([name, await channel.say("Hello")]).toEqual([name, "linked"]);
      expect(said.mock.calls.at(-1)).toEqual([`Collie does not start: ${at(name)} is a link, or no file of its own`]);
      rmSync(at(name), { recursive: true });
    }
  } finally { said.mockRestore(); }
  expect([readdirSync(program.home), readFileSync(key, "utf8")]).toEqual([[".claude"], "KEY"]);
  writeFileSync(at(".claude/rules/more.md"), "Be kind.");
  writeFileSync(at("MEMORY.md"), "The dog is called Bori.");
  expect(await channel.say("Hello")).toBe("all");
  expect(readFileSync(at("MEMORY.md"), "utf8")).toBe("The dog is called Bori.");
});

runs("closes to it where keys and passwords lie and all that is Ovis's, and works outside of that", async () => {
  const program = there(), channel = channelIn(program, runtimeFor(program)), ovis = join(program.folder, "..");
  program.ends();
  expect(await channel.say("Hello")).toBe("all");
  const { permissions } = JSON.parse(readFileSync(join(program.run(), "settings.json"), "utf8")) as { permissions: Record<"allow" | "ask" | "deny", string[]> };
  // of a search from above `ask` leaves nothing out, so none of these may be there
  expect(permissions.ask.filter((rule) => rule.startsWith("Read"))).toEqual([]);
  for (const place of ["~/.ssh/**", "~/.aws/**", "~/.claude*/**", "~/.codex*/**", "//**/.env", "//**/.env.*", "//**/*.key", "//**/devices.json", "//proc/**", `/${ovis}/**`, `/${program.folder}/**`]) expect(permissions.deny).toContain(`Read(${place})`);
  expect(channel.home.startsWith(`${ovis}/`)).toBe(false);
  // what it remembers it is shown in every conversation, and nothing closes that to it
  expect(readFileSync(join(program.home, "AGENTS.md"), "utf8")).toMatch(/MEMORY\.md.*never a password, a key or a token/);
});

runs("lets no message past a question that came up while it waited, and nothing at all once whoever wants it may not any more", async () => {
  const program = there(), channel = channelIn(program), ends = new AbortController(), first = channel.say("long. ".repeat(40_000));
  await Bun.sleep(60);
  const second = channel.say("second"), third = channel.say("third", ends.signal);
  await Bun.sleep(60);
  ends.abort();
  program.says(init, program.asks("ask", "Bash", {}));
  expect((await program.hears(1)).map(told)).toEqual(["long. "]);
  expect(await Promise.all([first, second, third])).toEqual(["all", "question", "none"]);
  expect(await channel.stop(ends.signal).catch(() => "nothing")).toBe("nothing");
  expect(channel.status).toBe("blocked");
  // one that crossed the question on its way has answered nothing: that is still open
  expect(channel.asks.map(({ id }) => id)).toEqual(["ask"]);
});

runs("says that an answer went also where it cannot be written down", async () => {
  const program = there(), channel = channelIn(program);
  program.says(init, program.asks("ask", "Bash", {}));
  await until(() => channel.asks.length === 1);
  chmodSync(program.folder, 0o500);
  try { expect(await channel.answer(channel.asks[0]!, { behavior: "allow" })).toBe("all"); } finally { chmodSync(program.folder, 0o700); }
  expect(channel.asks).toEqual([]);
});
