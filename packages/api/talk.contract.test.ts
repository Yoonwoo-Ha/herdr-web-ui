import { describe, expect, it } from "bun:test";
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Chat, Entity, Pane, Question, Receipt } from "../wire/v1.ts";
import { Chats } from "./chats.ts";
import { createNext, type Until } from "./index.ts";
import { LIVE, until } from "./live.fixture.ts";
import { Questions } from "./questions.ts";
import { Receipts } from "./receipts.ts";
import { scripted } from "./scripted.fixture.ts";
import { Talk } from "./talk.ts";
import { Turns } from "./turns.ts";

/** The promises of the way from a tap to a terminal, each against a real runtime and an agent that keeps every byte it was typed. */
const DOWN = "\x1b[B", ENTER = "\r", pasted = (text: string) => `\x1b[200~${text}\x1b[201~`;

const texts = ({ entries }: Chat): string[] => entries.flatMap((entry) => "text" in entry ? [entry.text] : []);

// herdr-core is there with OVIS_TEST_HC_BIN
for (const { name, here, start } of LIVE) describe.skipIf(!here)(name, () => {
  /** Ovis with an agent in a pane: `restart` ends Ovis and starts it again, `another` opens a second agent. */
  async function open() {
    const live = await start();
    const before = process.env["CLAUDE_CONFIG_DIR"];
    const restore = (): void => { if (before === undefined) delete process.env["CLAUDE_CONFIG_DIR"]; else process.env["CLAUDE_CONFIG_DIR"] = before; };
    process.env["CLAUDE_CONFIG_DIR"] = live.env["CLAUDE_CONFIG_DIR"];
    try {
      let next = createNext(live.runtime, live.root);
      const ask = async (path: string, init?: RequestInit, access?: Until): Promise<unknown> => await (await next.fetch(new Request(`http://pc/v1/${path}`, init), access))!.json();
      /** What a client is told first. */
      const entities = async (): Promise<Entity[]> => {
        const reader = (await next.fetch(new Request("http://pc/v1/events")))!.body!.getReader();
        const { value } = await reader.read();
        await reader.cancel();
        return (JSON.parse(new TextDecoder().decode(value).slice("data: ".length)) as { entities: Entity[] }).entities;
      };
      const another = async () => {
        const socket = join(live.root, `agent-${crypto.randomUUID().slice(0, 8)}.sock`);
        const pane = await live.open(live.root, [process.execPath, join(import.meta.dir, "scripted.fixture.ts"), socket]);
        const agent = scripted(socket);
        await agent();
        const post = (what: string, body: object, access?: Until) =>
          ask(`panes/${encodeURIComponent(pane)}/${what}`, { method: "POST", body: JSON.stringify({ request: crypto.randomUUID(), ...body }) }, access) as Promise<Receipt>;
        return {
          pane, agent, post,
          /** The question the list shows, once it can be read. */
          asked: () => until(async () => (await entities()).find((entity): entity is Question => entity.kind === "question" && entity.pane === pane && entity.options.length > 0)) as Promise<Question>,
          answer: (question: string, option: number, more: object = {}) => post("answer", { question, options: [String(option)], text: null, ...more }),
          message: (text: string, more: object = {}) => post("message", { text, files: [], ...more }),
          view: () => ask(`panes/${encodeURIComponent(pane)}/view`),
          stop: (request: string = crypto.randomUUID()) => post("stop", { request }),
          screen: () => live.runtime.screen(pane),
          listed: async () => (await entities()).find((entity): entity is Pane => entity.kind === "pane" && entity.id === pane)!,
          chat: (from: Record<string, string> = {}) => ask(`panes/${encodeURIComponent(pane)}/chat?${new URLSearchParams(from)}`) as Promise<Chat>,
        };
      };
      return {
        ...await another(), another,
        restart() { next = createNext(live.runtime, live.root); },
        /** A conversation in Claude's records, the person's words and Claude's by turns, as its screen shows it. */
        record(name: string, words: readonly string[]): string[] {
          const lines = words.map((text, at) => JSON.stringify({
            type: at % 2 ? "assistant" : "user", uuid: `${name}-${at}`, parentUuid: at ? `${name}-${at - 1}` : null, promptSource: at % 2 ? undefined : "typed",
            message: { content: [{ type: "text", text }] },
          }));
          const folder = join(live.root, "claude/projects", live.root.replace(/[^A-Za-z0-9]/g, "-"));
          mkdirSync(folder, { recursive: true });
          writeFileSync(join(folder, `${name}.jsonl`), `${lines.join("\n")}\n`);
          return words.map((text, at) => `${at % 2 ? "●" : "❯"} ${text}`);
        },
        [Symbol.asyncDispose]: async () => { restore(); await live[Symbol.asyncDispose](); },
      };
    } catch (error) {
      restore();
      await live[Symbol.asyncDispose]();
      throw error;
    }
  }

  it("types nothing twice for one tap, however often it is sent and also after a restart of Ovis", async () => {
    await using ovis = await open();
    await ovis.agent({ ask: ["npm test"] });
    const { id } = await ovis.asked();
    ovis.restart();
    expect((await ovis.asked()).id).toBe(id);
    const request = crypto.randomUUID(), delivered = { request, result: "delivered" } as const;
    expect(await Promise.all([ovis.answer(id, 3, { request }), ovis.answer(id, 3, { request })])).toEqual([delivered, delivered]);
    ovis.restart();
    expect(await ovis.answer(id, 3, { request })).toEqual(delivered);
    expect(await ovis.agent()).toMatchObject({ typed: DOWN + DOWN + ENTER, answers: ["npm test: No"] });
  }, 60_000);

  it("sends a message once, also twice at the same moment, after a restart, and to an agent at work, which it stops", async () => {
    await using ovis = await open();
    const request = crypto.randomUUID(), delivered = { request, result: "delivered" } as const;
    expect(await Promise.all([ovis.message("Fix it", { request }), ovis.message("Fix it", { request })])).toEqual([delivered, delivered]);
    ovis.restart();
    expect(await ovis.message("Fix it", { request })).toEqual(delivered);
    // another tap with the same words is another message, and two devices do not mix theirs
    expect((await Promise.all([ovis.message("Fix it"), ovis.message("and\nthis")])).map(({ result }) => result)).toEqual(["delivered", "delivered"]);
    expect((await ovis.agent()).messages).toEqual(["Fix it", "Fix it", "and\nthis"]);
    // and it stops when it is told to, once
    expect(await ovis.stop()).toMatchObject({ result: "delivered" });
    expect(await ovis.stop()).toMatchObject({ result: "delivered" });
    expect((await ovis.agent()).typed).toEndWith(`${ENTER}\x1b`);
  }, 60_000);

  it("types over nobody's words, and no message into a question", async () => {
    await using ovis = await open();
    await ovis.agent({ draft: "half a thou" });
    await until(() => ovis.screen(), (screen) => screen.includes("half a thou"));
    expect(await ovis.message("Fix it")).toMatchObject({ result: "refused", why: "draft", draft: "half a thou" });
    // they are cleared only for somebody who has seen all of them
    expect(await ovis.message("Fix it", { over: "half a" })).toMatchObject({ result: "refused", why: "draft", draft: "half a thou" });
    await ovis.agent({ draft: "", ask: ["npm test"] });
    await ovis.asked();
    expect(await ovis.message("Fix it")).toMatchObject({ result: "refused", why: "question" });
    expect(await ovis.agent()).toMatchObject({ typed: "", messages: [], answers: [] });
  }, 60_000);

  it("sends a message that is higher than its terminal, but not behind words that have left the screen with its first rows", async () => {
    await using ovis = await open();
    const text = Array.from({ length: 120 }, (_, at) => `Line ${at + 1}`).join("\n");
    await ovis.agent({ before: "half a thought " });
    expect(await ovis.message(text)).toMatchObject({ result: "unclear", noEnter: true });
    expect(await ovis.screen()).not.toContain("half a thought");
    expect((await ovis.agent({ draft: "" })).messages).toEqual([]);
    expect(await ovis.message(text)).toMatchObject({ result: "delivered" });
    expect((await ovis.agent()).messages).toEqual([text]);
  }, 60_000);

  it("puts a message in the place of the words that stand in the line, once somebody has seen them", async () => {
    await using ovis = await open();
    await ovis.agent({ draft: "half a thou\n\nand ", behind: "more" });
    await until(() => ovis.screen(), (screen) => screen.includes("and more"));
    const refused = await ovis.message("Fix it");
    expect(refused).toMatchObject({ result: "refused", why: "draft", draft: "half a thou and more" });
    expect(await ovis.message("Fix it", { over: "half a thou and more" })).toMatchObject({ result: "delivered" });
    // what is not there any more is no reason to refuse
    expect(await ovis.message("And this", { over: "half a thou and more" })).toMatchObject({ result: "delivered" });
    expect(await ovis.agent()).toMatchObject({ messages: ["Fix it", "And this"] });
  }, 60_000);

  it("tells what an agent put back into its line as it was stopped, and takes it out for the next message", async () => {
    await using ovis = await open();
    await ovis.agent({ holds: true });
    const words = ["The first one", "The second\none (it's longer)"];
    const back: { request: string; text: string }[] = [];
    for (const text of words) back.push({ request: (await ovis.message(text)).request, text });
    // somebody who writes on before the stop is over is not asked either
    const stop = crypto.randomUUID(), [stopped, next] = await Promise.all([ovis.stop(stop), ovis.message("Another one", { stop })]);
    expect([stopped, next]).toMatchObject([{ result: "delivered", back }, { result: "delivered" }]);
    expect((await ovis.agent()).messages).toEqual([...words, "Another one"]);
    // of this turn it gives back what was said in it
    const last = crypto.randomUUID();
    expect(await ovis.stop(last)).toMatchObject({ back: [{ request: next.request, text: "Another one" }] });
    // whoever does not have it is asked
    for (const more of [{}, { stop }]) expect(await ovis.message("Fix it", more)).toMatchObject({ result: "refused", why: "draft", draft: "Another one" });
    // what somebody made of it in the terminal is theirs
    await ovis.agent({ draft: "Anotherone" });
    await until(() => ovis.screen(), (screen) => screen.includes("Anotherone"));
    expect(await ovis.message("Fix it", { stop: last })).toMatchObject({ result: "refused", why: "draft", draft: "Anotherone" });
    await ovis.agent({ draft: "Another one, and more" });
    await until(() => ovis.screen(), (screen) => screen.includes("and more"));
    expect(await ovis.message("Fix it")).toMatchObject({ result: "refused", why: "draft", draft: "Another one, and more" });
  }, 60_000);

  it("says that a command opened a view of its own, and not of one that only drew its screen anew", async () => {
    await using ovis = await open();
    await ovis.agent({ views: "closes" });
    expect(await ovis.message("/clear")).toEqual({ request: expect.any(String), result: "delivered" });
    expect(await ovis.view()).toEqual({ view: false });
    await ovis.agent({ views: "stays" });
    expect(await ovis.message("/config")).toMatchObject({ result: "delivered", opened: true });
    expect(await ovis.view()).toEqual({ view: true });
    expect(await ovis.message("Fix it")).toMatchObject({ result: "refused", why: "no_input" });
  }, 60_000);

  it("sends a message that ends in the sign for a new line", async () => {
    await using ovis = await open();
    expect(await ovis.message("Look into C:\\shop\\")).toMatchObject({ result: "delivered" });
    expect((await ovis.agent()).messages).toEqual(["Look into C:\\shop\\ "]);
  }, 60_000);

  it("never says delivered for a message that was not taken", async () => {
    await using ovis = await open();
    await ovis.agent({ deaf: "enter" });
    expect(await ovis.message("Fix it")).toMatchObject({ result: "unclear" });
    expect(await ovis.agent({ draft: "", deaf: "paste" })).toMatchObject({ typed: pasted("Fix it") + ENTER, messages: [] });
    await until(() => ovis.screen(), (screen) => !screen.includes("Fix it"));
    // the words never came to stand in the line: no Enter for whatever stands there
    expect(await ovis.message("Fix it")).toMatchObject({ result: "unclear" });
    // a question came up over them: Enter would answer it
    await ovis.agent({ interrupt: ["rm -r build"] });
    expect(await ovis.message("Fix it")).toMatchObject({ result: "unclear" });
    expect(await ovis.agent()).toMatchObject({ typed: pasted("Fix it") + ENTER + pasted("Fix it") + pasted("Fix it"), messages: [], answers: [] });
  }, 60_000);

  it("takes no earlier message for the one it sent, when a question came up over that", async () => {
    await using ovis = await open();
    expect(await ovis.message("Fix it")).toMatchObject({ result: "delivered" });
    await ovis.agent({ working: false, deaf: "enter", interrupt: ["rm -r build"] });
    expect(await ovis.message("Fix it")).toMatchObject({ result: "unclear" });
    expect(await ovis.agent()).toMatchObject({ messages: ["Fix it"], answers: [] });
  }, 60_000);

  it("gives no answer to another question, also not to the same one asked again at once", async () => {
    await using ovis = await open();
    await ovis.agent({ ask: ["ls", "ls", "rm -r build"], after: 100 });
    const first = await ovis.asked();
    expect(await ovis.answer(first.id, 1)).toMatchObject({ result: "delivered" });
    const late = await ovis.answer(first.id, 1);
    expect(late).toMatchObject({ result: "gone", now: { text: "Do you want to proceed?", about: "Bash command\n\nls" } });
    // two devices with the same card: the second comes too late
    const { id } = await ovis.asked();
    expect((await Promise.all([ovis.answer(id, 1), ovis.answer(id, 1)])).map(({ result }) => result)).toEqual(["delivered", "gone"]);
    expect((await ovis.agent()).answers).toEqual(["ls: Yes", "ls: Yes"]);
  }, 60_000);

  it("types nothing for a device whose access ended while its request waited", async () => {
    await using ovis = await open();
    const ended: Until = (end) => { queueMicrotask(end); return () => {}; };
    expect(await ovis.post("message", { text: "hello", files: [] }, ended)).toMatchObject({ result: "refused", why: "failed" });
    await ovis.agent({ ask: ["ls"] });
    const { id } = await ovis.asked();
    expect(await ovis.post("answer", { question: id, options: ["1"], text: null }, ended)).toMatchObject({ result: "refused" });
    expect(await ovis.agent()).toMatchObject({ typed: "", answers: [] });
  }, 60_000);

  it("never says delivered for an answer that was not taken", async () => {
    await using ovis = await open();
    await ovis.agent({ ask: ["npm test"], deaf: "enter" });
    const { id } = await ovis.asked();
    expect(await ovis.answer(id, 1)).toMatchObject({ result: "unclear" });
    // it still stands there: another tap may answer it, the old card may not
    const again = await ovis.answer(id, 1);
    expect(again).toMatchObject({ result: "gone", now: { about: "Bash command\n\nnpm test" } });
    expect(await ovis.answer(again.result === "gone" ? again.now!.id : "", 1)).toMatchObject({ result: "delivered" });
    expect(await ovis.agent()).toMatchObject({ typed: ENTER + ENTER, answers: ["npm test: Yes"] });
  }, 60_000);

  it("tells whoever has not read the conversation yet where in it their message went", async () => {
    await using ovis = await open();
    await ovis.agent({ said: ovis.record("a", ["Fix the login", "The login works again."]) });
    const { conversation, entries } = await until(() => ovis.chat(), ({ from }) => from === "record"), place = { conversation, after: entries.at(-1)!.id };
    expect(await ovis.message("And the logout", { conversation: null })).toMatchObject({ result: "delivered", place });
    await ovis.agent({ deaf: "enter" });
    expect(await ovis.message("And the menu", { conversation: null })).toMatchObject({ result: "unclear", place });
  }, 60_000);

  it("shows the conversation that its terminal shows, and sends nothing into another", async () => {
    await using ovis = await open();
    const other = await ovis.another();
    const login = ["Fix the login", "The login works again."], invoice = ["Write the invoice", "The invoice is in out/invoice.pdf."];
    await ovis.agent({ said: ovis.record("a", login) });
    await other.agent({ said: ovis.record("b", invoice) });
    const inRecord = ({ from }: Chat): boolean => from === "record";
    const first = await until(() => ovis.chat(), inRecord), theirs = await until(() => other.chat(), inRecord);
    expect([first, theirs].map(texts)).toEqual([login, invoice]);

    // it goes on, and the list says so
    const from = { conversation: first.conversation!, after: first.after! }, { chat } = await ovis.listed();
    ovis.record("a", [...login, "And the logout"]);
    expect((await ovis.listed()).chat).not.toBe(chat);
    expect(await ovis.chat(from)).toMatchObject({ fresh: false, entries: [{ type: "user", text: "And the logout" }] });

    // it goes on with another conversation, as after /clear or /resume
    const news = ["What is new here?", "Three commits since yesterday."];
    await ovis.agent({ said: ovis.record("c", news) });
    const moved = await until(() => ovis.chat(from), ({ conversation }) => conversation !== null && conversation !== first.conversation);
    expect(moved.fresh).toBe(true);
    expect(texts(moved)).toEqual(news);
    expect(await ovis.message("Go on", { conversation: first.conversation })).toMatchObject({ result: "refused", why: "conversation" });
    expect((await ovis.agent()).typed).toBe("");
    // a conversation that began as this one has the same words already
    ovis.record("fork", [...news, "Go on", "The last one is from today."]);
    expect(await ovis.message("Go on", { conversation: moved.conversation })).toMatchObject({ result: "delivered" });
    ovis.record("c", [...news, "Go on"]);

    // it goes on with another one, or with a new one, just when the words go in: they stand there, and nobody sends them
    const last = invoice[1]!, tries = [["Go on", login], ["Go on", []], [last, []]] as const;
    for (const [words, moves] of tries) {
      await other.agent({ draft: "", said: ovis.record("b", invoice), moves: [...moves] });
      // until its terminal shows that one again a message would be refused, as for the one it moved to before
      await until(() => other.screen(), (screen) => screen.includes(invoice[0]!));
      expect(await other.message(words, { conversation: theirs.conversation })).toMatchObject({ result: "unclear" });
    }
    expect(await other.agent({ draft: "" })).toMatchObject({ typed: tries.map(([words]) => pasted(words)).join(""), messages: [] });

    // a long answer that is not written down yet hides all of it: within one turn it is the same
    await until(() => ovis.listed(), ({ status }) => status === "working");
    expect((await ovis.chat()).conversation).toBe(moved.conversation);
    await ovis.agent({ said: ["● A long answer."] });
    expect((await ovis.chat()).conversation).toBe(moved.conversation);

    // what no record agrees with is its terminal's text, and no other conversation: also when it is at work by then
    await other.agent({ said: ["● Nobody wrote this down."], working: true });
    // the empty line that stood there before is in no record either: the terminal with these words is meant
    const screen = await until(() => other.chat(), (chat) => chat.from === "screen" && texts(chat).join().includes("Nobody wrote this down."), 5_000);
    expect(await other.message("Go on", { conversation: theirs.conversation })).toMatchObject({ result: "refused", why: "conversation" });
    expect(screen).toMatchObject({ conversation: null, fresh: true, entries: [{ type: "text", text: expect.stringContaining("Nobody wrote this down.") }] });
  }, 60_000);
});

const [herdr] = LIVE;
it.skipIf(!herdr!.here || process.platform === "win32")("herdr: an agent that was stopped behind its shell while it asked asks nothing until it goes on, and no key goes to the shell", async () => {
  await using live = await herdr!.start();
  const { root, runtime } = live, omp = join(root, "omp"), made = join(root, "made");
  // a program of its name, with a question of its own on the screen
  copyFileSync(Bun.which("sleep")!, omp);
  chmodSync(omp, 0o755);
  writeFileSync(join(root, "asks"), readFileSync(join(import.meta.dir, "../agents/omp/recordings/18.14.0-ask-single.txt"), "utf8").trimEnd());
  const pane = await live.open(root, ["env", "PS1=mine$ ", "bash", "--norc", "--noprofile", "-i"]);
  await until(() => runtime.screen(pane), (screen) => screen.includes("mine$"));
  await runtime.type(pane, { command: `clear; cat asks; ${omp} 300` });
  const chats = new Chats(runtime), questions = new Questions(runtime, chats), talk = new Talk(runtime, questions, chats, new Receipts(null), new Turns());
  const asked = async (): Promise<Question | undefined> => (await questions.look(pane))?.question ?? undefined, { id, options } = await until(asked) as Question, { processes: [own] } = await runtime.running(pane);
  expect([options.length > 0, own!.argv]).toEqual([true, [omp, "300"]]);
  process.kill(own!.pid, "SIGTSTP");
  await until(() => runtime.running(pane), ({ processes }) => processes[0]?.argv[0] === "bash");
  expect(await questions.look(pane)).toBeNull();
  // somebody has begun a command there, which Enter would run
  await runtime.type(pane, { text: "touch made" });
  expect(await talk.answer(pane, { request: "1", question: id, options: ["1"], text: null })).toMatchObject({ result: "gone" });
  await runtime.type(pane, { key: "ctrl+u" });
  await runtime.type(pane, { command: "sleep 300" });
  const { processes: [other] } = await until(() => runtime.running(pane), ({ processes }) => processes[0]?.argv[0] === "sleep");
  expect(await questions.look(pane)).toBeNull();
  process.kill(other!.pid);
  await until(() => runtime.running(pane), ({ processes }) => processes[0]?.argv[0] === "bash");
  await runtime.type(pane, { command: "fg" });
  expect((await until(asked) as Question).options).toEqual(options);
  expect(existsSync(made)).toBe(false);
}, 60_000);
