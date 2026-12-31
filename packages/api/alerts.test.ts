import { afterEach, beforeEach, expect, it, jest, type Mock, spyOn } from "bun:test";
import { createDecipheriv, createECDH, hkdfSync, randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Alert, AlertDevice, Entity, Event, Pane, Pc, Question } from "../wire/v1.ts";
import { Alerts, type Source } from "./alerts.ts";
import { leadsOut, meant } from "./lib/outside.fixture.ts";
import { type Access, Push } from "./push.ts";

/** A browser that subscribed: it reads what it is sent, as RFC 8291 says, and nobody else can. */
function browser(name: string, more: Partial<AlertDevice> = {}) {
  const ecdh = createECDH("prime256v1"), auth = randomBytes(16), heard: Alert[] = [];
  ecdh.generateKeys();
  const read = (body: Buffer): Alert => {
    const salt = body.subarray(0, 16), sender = body.subarray(21, 86), sealed = body.subarray(86);
    const shared = Buffer.from(hkdfSync("sha256", ecdh.computeSecret(sender), auth, Buffer.concat([Buffer.from("WebPush: info\0"), ecdh.getPublicKey(), sender]), 32));
    const part = (what: string, length: number): Buffer => Buffer.from(hkdfSync("sha256", shared, salt, `Content-Encoding: ${what}\0`, length));
    const open = createDecipheriv("aes-128-gcm", part("aes128gcm", 16), part("nonce", 12));
    open.setAuthTag(sealed.subarray(-16));
    const text = Buffer.concat([open.update(sealed.subarray(0, -16)), open.final()]).toString();
    // what follows the last bracket is padding
    return JSON.parse(text.slice(0, text.lastIndexOf("}") + 1)) as Alert;
  };
  const device: AlertDevice = { endpoint: `https://push.example/${name}`, keys: { p256dh: ecdh.getPublicKey("base64url"), auth: auth.toString("base64url") }, language: "en", wishes: { questions: true, finished: "long", failed: true, off: [] }, over: true, ...more };
  return { device, heard, read };
}

let folder: string, resolves: ReturnType<typeof leadsOut>, service: Mock<typeof fetch>, status: number, posts: { to: string; headers: Record<string, string> }[], browsers: ReturnType<typeof browser>[];
let access: (owner: string | null) => Access, busy: boolean, toldBefore: string[], tell: (event: Event) => void, listening: boolean, others: Source[];

beforeEach(() => {
  jest.useFakeTimers();
  folder = mkdtempSync(join(tmpdir(), "next-alerts-"));
  [status, posts, browsers, access, busy, listening, others, toldBefore] = [201, [], [], () => "all", false, false, [], []];
  resolves = leadsOut();
  service = spyOn(globalThis, "fetch").mockImplementation((async (at: string, init: { headers: Record<string, string>; body: Uint8Array }) => {
    const to = meant(at, init);
    posts.push({ to, headers: init.headers });
    if (status === 201) { const one = browsers.find(({ device }) => device.endpoint === to)!; one.heard.push(one.read(Buffer.from(init.body))); }
    return new Response(null, { status });
  }) as unknown as typeof fetch);
});
afterEach(() => { service.mockRestore(); resolves.mockRestore(); jest.useRealTimers(); rmSync(folder, { recursive: true }); });

/** Ovis as it starts, on a PC that shows `entities`. */
async function start(...entities: Entity[]) {
  const push = new Push(folder, (owner) => access(owner));
  const alerts = new Alerts(push, join(folder, "next-called.json"), () => [{
    id: null, name: "desk", server: "a0",
    listen: async (listener) => { listening = true; tell = listener; listener({ type: "all", entities }); return () => { listening = false; }; },
  }, ...others], () => busy, undefined, { told: (endpoint, pane, pc) => toldBefore.includes(`${endpoint} ${pc} ${pane}`), tell: (endpoint, pane, pc) => { toldBefore.push(`${endpoint} ${pc} ${pane}`); } });
  alerts.follow();
  return { push, alerts };
}
async function subscribe({ push, alerts }: Awaited<ReturnType<typeof start>>, name: string, more?: Partial<AlertDevice>, owner: string | null = null) {
  const one = browser(name, more);
  browsers.push(one);
  expect(push.subscribe(one.device, owner)).toBe("taken");
  alerts.follow();
  await pass(0);
  return one.heard;
}
const pass = async (seconds: number): Promise<void> => {
  for (let i = 0; i <= seconds; i++) { if (i > 0) jest.advanceTimersByTime(1_000); for (let turn = 0; turn < 20; turn++) await Promise.resolve(); }
};
const put = (...entities: Entity[]): void => tell({ type: "change", put: entities, gone: [] });

const pane = (status: Pane["status"], more: Partial<Pane> = {}): Pane => ({ kind: "pane", id: "p", agent: { id: "claude", name: "Claude Code" }, status, title: "Fix the shop", folder: "/shop", since: Date.now(), ...more });
const question = (more: Partial<Question> = {}): Question => ({
  kind: "question", id: "q1", pane: "p", asked: 1, text: "Do you want to proceed?", about: "bun test", many: false, write: false,
  options: ["Yes", "Yes, and don't ask again for: bun *", "No, and tell Claude what to do differently"].map((label, i) => ({ id: String(i), label, detail: null })), ...more,
});

it("calls for a question after ten seconds with a yes and a no, once, and takes that back where the device can when it was answered elsewhere, also over a new start", async () => {
  const ovis = await start(pane("working"));
  expect(listening).toBe(false);
  const phone = await subscribe(ovis, "phone"), safari = await subscribe(ovis, "safari", { over: undefined, language: "ko" }), newer = await subscribe(ovis, "newer", { language: "ja" }), none = await subscribe(ovis, "none", { wishes: { questions: false, finished: "off", failed: false } });
  put(pane("blocked"), question());
  await pass(8);
  expect(phone).toEqual([]);
  await pass(4);
  const call = { kind: "call" as const, language: "en" as const, tag: "p", mark: expect.any(String), pane: "p", title: "Fix the shop", text: "Do you want to proceed?\nbun test", question: "q1", buttons: [{ option: "0", label: "Yes" }, { option: "2", label: "No" }] };
  expect(phone).toEqual([call]);
  expect(newer).toEqual([{ ...call, language: "ja", buttons: [{ option: "0", label: "はい" }, { option: "2", label: "いいえ" }] }]);
  expect(safari).toMatchObject([{ buttons: [{ label: "예" }, { label: "아니요" }] }]);
  // the same question has another id after a new start of Ovis, and is not told again
  await start(pane("blocked"), question({ id: "q2" }));
  await pass(60);
  expect(phone).toHaveLength(1);
  tell({ type: "change", put: [pane("working")], gone: ["question:q2"] });
  await pass(1);
  expect(phone.slice(1)).toEqual([{ kind: "over", language: "en", tag: "p", mark: (phone[0] as { mark: string }).mark }]);
  expect([safari.length, none.length]).toEqual([1, 0]);
  // answered within the ten seconds: nobody hears anything
  put(pane("blocked"), question({ about: "ls" }));
  await pass(5);
  tell({ type: "change", put: [pane("working")], gone: ["question:q1"] });
  await pass(60);
  expect(phone).toHaveLength(2);
});

it("calls again after a new start for a question whose alert was still on its way to the push service, or that did not take it", async () => {
  const ovis = await start(pane("working")), refused = await subscribe(ovis, "refused"), phone = await subscribe(ovis, "phone"), safari = await subscribe(ovis, "safari");
  const sends = service.getMockImplementation()!, no = browsers[0]!.device.endpoint, { endpoint } = browsers[1]!.device;
  let asked = 0;
  // the push service of the phone gives no answer, and another one does not take it
  service.mockImplementation(Object.assign((...given: Parameters<typeof fetch>) => { const to = meant(given[0] as string, given[1] as { headers: Record<string, string> }); return to === endpoint ? (asked += 1, new Promise<Response>(() => {})) : to === no ? Promise.resolve(new Response(null, { status: 400 })) : sends(...given); }, { preconnect: sends.preconnect }));
  put(pane("blocked"), question());
  await pass(12);
  expect([asked, refused.length, phone.length, safari.length]).toEqual([1, 0, 0, 1]);
  ovis.alerts.end();
  service.mockImplementation(sends);
  await start(pane("blocked"), question({ id: "q2" }));
  await pass(12);
  expect([refused.length, phone.length, safari.length]).toEqual([1, 1, 1]);
});

it("lets nobody answer from an alert what it does not show whole, or what has no plain yes and no", async () => {
  const ovis = await start(pane("working")), phone = await subscribe(ovis, "phone"), watcher = await subscribe(ovis, "watcher", {}, "w");
  access = (owner) => owner === "w" ? "watch" : "all";
  const options = (...labels: string[]) => ({ options: labels.map((label, i) => ({ id: String(i), label, detail: null })) });
  const cases: [Partial<Question>, string[] | undefined][] = [
    [{ about: "rm -rf build" }, ["0", "2"]],
    [{ about: `echo ${"x".repeat(300)}; rm -rf ~` }, []],
    [{ about: "a\nb\nc\nd" }, []],
    // what turns the text around, or hides in it
    [{ about: "ls \u202e fr- mr" }, []],
    [{ about: null }, []],
    [{ many: true }, []],
    [options("Yes, and don't ask again for: bun *", "No"), []],
    [options("Yes", "Yes, proceed", "No"), []],
    [options("Red", "Blue"), []],
    [{ write: true }, []],
    [{ options: [] }, []],
  ];
  for (const [i, [more, buttons]] of cases.entries()) {
    put(pane("blocked"), question({ id: `c${i}`, ...more }));
    await pass(12);
    expect([i, phone.at(-1)]).toEqual([i, expect.objectContaining({ kind: "call", question: `c${i}` })]);
    expect((phone.at(-1) as { buttons: { option: string }[] }).buttons.map(({ option }) => option)).toEqual(buttons!);
    expect(watcher.at(-1)).toMatchObject({ kind: "call", buttons: [] });
    tell({ type: "change", put: [pane("working")], gone: [`question:c${i}`] });
  }
});

it("tells no secret on a locked phone: not in what is asked, which has no buttons then, nor in a title, in last words, or in why a page was handed over", async () => {
  const ovis = await start(pane("working")), phone = await subscribe(ovis, "phone"), key = ["sk", "-ant-", "api03-a1B2c3D4e5F6g7H8"].join("");
  const last = async (...entities: Entity[]): Promise<unknown> => { put(...entities); await pass(130); return phone.at(-1); };
  expect(await last(pane("blocked"), question({ about: `curl -H "x-api-key: 1" -H "Authorization: Bearer ${key}" https://api.example.com` })))
    .toMatchObject({ text: 'Do you want to proceed?\ncurl -H "x-api-key: 1" -H "Authorization: Bearer •••" https://api.example.com', buttons: [] });
  tell({ type: "change", put: [pane("working")], gone: ["question:q1"] });
  // one that is cut in the middle of what an alert shows is found before that
  expect(await last(pane("blocked"), question({ id: "q2", about: `${"x".repeat(265)} ${key}` }))).toMatchObject({ text: expect.stringMatching(/^[^•]*•••$/), buttons: [] });
  tell({ type: "change", put: [pane("working")], gone: ["question:q2"] });
  // nor has one whose title alone lost something: it does not say all of what it is about
  expect(await last(pane("blocked", { title: `Use ${key}` }), question({ id: "q3", about: "ls" }))).toMatchObject({ title: "Use •••", text: expect.stringContaining("ls"), buttons: [] });
  tell({ type: "change", put: [pane("working")], gone: ["question:q3"] });
  expect(await last(pane("blocked", { handed: { at: Date.now(), reason: `Sign in with password=${key}` } }))).toMatchObject({ text: expect.stringMatching(/^“Sign in with password=•••”/) });
  put(pane("working"));
  await pass(61);
  expect(await last(pane("done", { said: `The key is ${key}.` }))).toMatchObject({ text: "The key is •••." });
  expect(JSON.stringify(phone)).not.toContain(key.slice(0, 12));
});

it("asks in their own words whether an agent may work in their Chrome, with a yes and a no where the page is told whole", async () => {
  const languages = ["en", "ko", "ja", "zh"] as const, ovis = await start(pane("working")), phones = await Promise.all(languages.map((language) => subscribe(ovis, language, { language })));
  const asks = (id: string, about: string): Question => question({ id, text: "", about, topic: "MacBook", tool: "my Chrome", options: [{ id: "yes", label: "Yes", detail: null }, { id: "no", label: "No", detail: null }] });
  put(pane("blocked"), asks("one", "https://shop.test/"));
  await pass(12);
  expect(phones.map((heard) => { const call = heard.at(-1) as Alert & { kind: "call" }; return [call.text, call.buttons?.map(({ option, label }) => `${option}: ${label}`).join()]; })).toEqual([
    ["Work in your own Chrome on MacBook?\nhttps://shop.test/", "yes: Yes,no: No"], ["MacBook의 내 Chrome에서 작업해도 될까요?\nhttps://shop.test/", "yes: 예,no: 아니요"],
    ["MacBook の自分の Chrome で作業してもよいですか？\nhttps://shop.test/", "yes: はい,no: いいえ"], ["允许在 MacBook 上你自己的 Chrome 中工作吗？\nhttps://shop.test/", "yes: 是,no: 否"],
  ]);
  // another conversation there asks for the same page: the buttons of the first answer nothing any more
  const [{ mark }] = phones[0]!.slice(-1) as [Alert & { kind: "call" }];
  tell({ type: "change", put: [asks("next", "https://shop.test/")], gone: ["question:one"] });
  await pass(12);
  expect(phones[0]!.slice(-2)).toMatchObject([{ kind: "over", mark }, { kind: "call", question: "next", buttons: [{ option: "yes" }, { option: "no" }] }]);
  tell({ type: "change", put: [pane("working")], gone: ["question:next"] });
  put(pane("blocked"), asks("two", `https://shop.test/${"x".repeat(300)}`));
  await pass(12);
  expect(phones[0]!.at(-1)).toMatchObject({ question: "two", buttons: [] });
});

it("says in their own words that something waits where it is out of sight in the terminal, and has nothing to press for it", async () => {
  const ovis = await start(pane("working")), phones = await Promise.all((["en", "ko", "ja", "zh"] as const).map((language) => subscribe(ovis, language, { language })));
  put(pane("blocked"), question({ text: "The question is out of view in the terminal.", away: true, about: null, options: [{ id: "1", label: "Show the question", detail: null }] }));
  await pass(12);
  expect(phones.map((heard) => { const { text, buttons } = heard.at(-1) as Alert & { kind: "call" }; return [text, buttons]; })).toEqual([["Waits for an answer", []], ["답을 기다려요", []], ["回答を待っています", []], ["正在等待回答", []]]);
});

it("calls for the end of a long turn and for an error, not for what was there before, is muted, or while somebody uses Ovis", async () => {
  const ovis = await start(), phone = await subscribe(ovis, "phone"), always = await subscribe(ovis, "always", { wishes: { questions: true, finished: "always", failed: true } });
  tell({ type: "all", entities: [pane("working"), pane("working", { id: "short" }), pane("working", { id: "muted" })] });
  await pass(30);
  put(pane("done", { id: "short", said: "Hi" }));
  await pass(12);
  expect([phone.length, always.length]).toEqual([0, 1]);
  await pass(50);
  const muted = pane("done", { id: "muted", quiet: true });
  put(pane("done", { said: "All tests pass." }), muted);
  await pass(55);
  expect(phone).toEqual([]);
  await pass(10);
  expect(phone).toEqual([{ kind: "call", language: "en", tag: "p", mark: expect.any(String), pane: "p", title: "Fix the shop", text: "All tests pass." }]);
  // heard again, it says nothing of what it did meanwhile
  const told = always.length;
  put({ ...muted, quiet: undefined });
  await pass(70);
  expect([phone.length, always.length]).toEqual([1, told]);
  busy = true;
  put(pane("done", { failed: true }));
  await pass(120);
  expect(phone).toHaveLength(1);
  await pass(200);
  expect(phone).toHaveLength(2);
  busy = false;
  await start(pane("done", { id: "old", failed: true }));
  await pass(5);
  put(pane("working", { id: "new" }));
  await pass(120);
  expect(phone).toHaveLength(2);
});

it("calls while there is time to answer for what is denied by itself, though somebody uses Ovis", async () => {
  const ovis = await start(pane("working")), phone = await subscribe(ovis, "phone");
  busy = true;
  put(pane("blocked"), question({ ends: Date.now() + 120_000 }));
  await pass(55);
  expect(phone).toEqual([]);
  await pass(10);
  expect(phone).toMatchObject([{ kind: "call", question: "q1" }]);
});

it("leaves the end of handed over work to the agent that gave it, and calls for it after all where that one tells none", async () => {
  const ovis = await start(pane("working"), pane("working", { id: "left" }), pane("working", { id: "boss" })), phone = await subscribe(ovis, "phone"), every = await subscribe(ovis, "every", { wishes: { questions: true, finished: "long", failed: true, workers: true } });
  await pass(70);
  const since = Date.now(), left = { id: "left", since };
  put(pane("done", { since, finish: "held" }), pane("done", { ...left, finish: "held" }));
  await pass(65);
  expect([phone, every.length]).toEqual([[], 2]);
  // whoever gave it the work has told of the whole: this one is no news any more, whoever gives it work next
  put(pane("done", { since, finish: "told" }), pane("done", { id: "boss" }));
  await pass(65);
  put(pane("done", { since }));
  await pass(2);
  expect(phone).toMatchObject([{ pane: "boss" }]);
  put(pane("done", left));
  await pass(2);
  expect(phone.slice(1)).toMatchObject([{ pane: "left" }]);
  // its own turn was short, and stands for a long one
  put(pane("working", { id: "boss" }));
  await pass(5);
  put(pane("done", { id: "boss", finish: "long" }));
  await pass(65);
  expect(phone.slice(2)).toMatchObject([{ pane: "boss" }]);
});

it("calls once for the end of a turn, also where a little later it is told better when that was, and again for the next one that nobody saw begin", async () => {
  const ovis = await start(pane("working")), phone = await subscribe(ovis, "phone"), always = await subscribe(ovis, "always", { wishes: { questions: true, finished: "always", failed: true } });
  await pass(70);
  put(pane("done"));
  await pass(2);
  put(pane("done", { since: Date.now() - 3_000 }));
  await pass(65);
  expect([phone.length, always.length]).toEqual([1, 1]);
  put(pane("done"));
  await pass(12);
  expect([phone.length, always.length]).toEqual([1, 2]);
});

it("calls once for what waits on another PC, by its name, and neither while that one is away nor where somebody wants to hear nothing of it", async () => {
  let say: (event: Event) => void = () => {}, left = false;
  const mini: Source = { id: "b", name: "Mini", server: "b0", listen: (listener) => { say = listener; return () => { left = true; }; } };
  others = [mini];
  const ovis = await start(pane("working")), phone = await subscribe(ovis, "phone");
  const wishes = { questions: true, finished: "always", failed: true } as const, deaf = [await subscribe(ovis, "server", { wishes: { ...wishes, off: ["b0"] } }), await subscribe(ovis, "name", { wishes: { ...wishes, off: ["Mini"] } })];
  // a client from before does not know that an alert may be of another PC
  deaf.push(await subscribe(ovis, "older", { wishes }));
  const asks = (...entities: Entity[]): void => say({ type: "all", pc: "b", entities: [pane("blocked"), ...entities] });
  asks(question());
  await pass(12);
  expect(phone).toMatchObject([{ kind: "call", tag: "b p", pc: "b", pane: "p", title: "Mini · Fix the shop", question: "q1", buttons: [{ option: "0" }, { option: "2" }] }]);
  // the pane of the same name here is another one
  put(pane("blocked"), question());
  await pass(12);
  expect(phone.slice(1)).toMatchObject([{ kind: "call", tag: "p", title: "Fix the shop" }]);
  // a short cut is no news, and one that was asked just before it calls when it can be answered
  say({ type: "away", pc: "b", why: "off" });
  await pass(60);
  asks(question({ id: "q2" }));
  await pass(12);
  expect(phone).toHaveLength(2);
  asks(question({ id: "q3", about: "ls" }));
  say({ type: "away", pc: "b", why: "off" });
  await pass(60);
  expect(phone.slice(2)).toMatchObject([{ kind: "over", tag: "b p" }]);
  asks(question({ id: "q4", about: "ls" }));
  await pass(1);
  expect(phone.slice(3)).toMatchObject([{ kind: "call", tag: "b p", question: "q4" }]);
  // its Ovis is started anew and has not read what is there; then the question is gone
  const pc: Pc = { kind: "pc", name: "Mini", runtime: "herdr", version: null, problem: "no answer yet", workspaces: [] };
  say({ type: "all", pc: "b", entities: [pc] });
  await pass(20);
  expect(phone).toHaveLength(4);
  say({ type: "change", pc: "b", put: [], gone: ["limit:claude"] });
  await pass(1);
  expect(phone).toHaveLength(4);
  say({ type: "all", pc: "b", entities: [{ ...pc, version: "1", problem: null }, pane("working", { id: "other" })] });
  await pass(1);
  expect(phone.slice(4)).toMatchObject([{ kind: "over", tag: "b p" }]);
  asks(question({ id: "q5", about: "ls" }));
  await pass(12);
  expect(phone).toHaveLength(6);
  // Ovis is started anew here, and that PC says only later what still waits there
  jest.clearAllTimers();
  await start(pane("blocked"), question());
  await pass(60);
  expect(phone).toHaveLength(6);
  asks(question({ id: "q6", about: "ls" }));
  await pass(12);
  expect(phone).toHaveLength(6);
  // it is taken out of the list
  others = [];
  await pass(1);
  expect([phone.slice(6), left]).toEqual([[{ kind: "over", language: "en", tag: "b p", mark: (phone[5] as { mark: string }).mark }], true]);
  expect(deaf.map((heard) => heard.map(({ tag }) => tag))).toEqual([["p"], ["p"], ["p"]]);
});

it("tries again while the push service is busy, and lets go of a device that is gone, was locked out, or ends it", async () => {
  const ovis = await start(pane("working")), phone = await subscribe(ovis, "phone", {}, "d1");
  status = 503;
  put(pane("blocked"), question());
  await pass(13);
  status = 201;
  await pass(12);
  expect([phone.length, posts.length]).toEqual([1, 3]);
  expect(posts[0]!.headers).toMatchObject({ Urgency: "high", TTL: "43200", Topic: expect.stringMatching(/^[\w-]{32}$/) });
  access = () => null;
  tell({ type: "change", put: [pane("working")], gone: ["question:q1"] });
  await pass(5);
  expect(posts).toHaveLength(3);
  // let in again, as after a list of devices that could not be read for a while
  access = () => "all";
  await pass(60);
  // muted between two tries
  status = 503;
  put(pane("blocked"), question({ about: "pwd" }));
  await pass(12);
  const tried = posts.length;
  put(pane("blocked", { quiet: true }));
  await pass(60);
  expect(tried).toBeGreaterThan(3);
  expect(posts).toHaveLength(tried);
  tell({ type: "change", put: [pane("working")], gone: ["question:q1"] });
  ovis.push.unsubscribe("https://push.example/phone", "d2");
  expect(ovis.push.devices()).toHaveLength(1);
  status = 410;
  put(pane("blocked"), question({ about: "ls" }));
  await pass(12);
  expect(ovis.push.devices()).toEqual([]);
  await pass(1);
  expect(listening).toBe(false);
  expect(ovis.push.subscribe(browsers[0]!.device, null)).toBe("gone");
  // the way into the PC's own network
  for (const endpoint of ["http://push.example/x", "https://192.168.0.1/admin", "https://[::1]/", "https://2130706433/", "https://router/", "https://printer.local/"]) expect(ovis.push.subscribe({ ...browser("x").device, endpoint }, null)).toBe("invalid");
});

it("knows whose last alert the push service refused, until that takes one or the device has a new address", async () => {
  const ovis = await start(pane("working")), phone = "https://push.example/phone", refused = (owner: string | null = "d1") => ovis.push.refused(phone, owner);
  await subscribe(ovis, "phone", {}, "d1");
  status = 503;
  put(pane("blocked"), question());
  await pass(12);
  expect(refused()).toBe(false);
  status = 403;
  await pass(12);
  expect([refused(), refused(null), refused("d2")]).toEqual([true, true, false]);
  // it says at each start that it is there, which mends nothing
  expect(ovis.push.subscribe(browsers[0]!.device, "d1")).toBe("taken");
  expect(new Push(folder, () => "all").refused(phone, "d1")).toBe(true);
  expect(ovis.push.devices()).toHaveLength(1);
  status = 201;
  put(question({ id: "q2", about: "pwd" }));
  await pass(12);
  expect(refused()).toBe(false);
  // gone for good: a page that stays open hears of it as well
  status = 410;
  put(question({ id: "q3", about: "id" }));
  await pass(12);
  expect([refused(), refused("d2"), ovis.push.devices()]).toEqual([true, false, []]);
});

it("tells a device that changed over once of each question, whichever screens it was told by, and nothing once those have it again", async () => {
  // its own question was told by the earlier screens, the one of the other pane was still to be told
  toldBefore = ["https://push.example/first null p"];
  const ovis = await start(pane("blocked"), question(), pane("blocked", { id: "late" }), question({ id: "q2", pane: "late", about: "bun lint" }));
  const first = await subscribe(ovis, "first"), tells = (name: string, asks = true): boolean[] => ["p", "other"].map((pane) => ovis.alerts.tells(`https://push.example/${name}`, null, pane, asks));
  await pass(11);
  expect([first.map(({ tag }) => tag), toldBefore[1], tells("first"), tells("nobody"), ovis.alerts.tells("https://push.example/first", "b", "p", true)]).toEqual([["late"], "https://push.example/first null late", [true, false], [false, false], false]);
  // another question in the same pane is news, whatever they had told
  put(question({ about: "pwd" }));
  await pass(11);
  expect(first).toHaveLength(2);
  // a finish that somebody saw here calls for nothing, and is no business of theirs; a question that is not seen here is
  tell({ type: "change", put: [pane("idle", { id: "late" })], gone: ["question:q2"] });
  expect([ovis.alerts.tells("https://push.example/first", null, "late", false), ovis.alerts.tells("https://push.example/first", null, "late", true)]).toEqual([true, false]);
  // what it wishes for is changed in the earlier screens, and then it is back with those
  ovis.push.wish("https://push.example/first", { questions: false, finished: "off", failed: false, off: [] });
  put(question({ about: "bun lint" }));
  await pass(11);
  const heard = first.filter(({ kind }) => kind === "call").length;
  ovis.push.drop("https://push.example/first");
  ovis.push.drop("https://push.example/nobody");
  expect([heard, tells("first")]).toEqual([2, [false, false]]);
});

it("tells a device once of a pane that went to another workspace, which the earlier screens know by another id", async () => {
  toldBefore = ["https://push.example/first null w2:p5"];
  const ovis = await start(pane("blocked", { id: "w1:p1", own: "w2:p5" }), question({ pane: "w1:p1" })), first = await subscribe(ovis, "first");
  await pass(11);
  expect([first, ...["w2:p5", "w1:p1"].map((pane) => ovis.alerts.tells("https://push.example/first", null, pane, true))]).toEqual([[], true, false]);
  put(question({ pane: "w1:p1", about: "pwd" }));
  await pass(11);
  expect([first.length, toldBefore[1]]).toEqual([1, "https://push.example/first null w2:p5"]);
});

it("asks for a permission or for a word, as each device wishes", async () => {
  const wishes = { finished: "off" as const, failed: false, off: [] }, ovis = await start(pane("working"));
  const both = await subscribe(ovis, "both", { wishes: { ...wishes, questions: true } }), words = await subscribe(ovis, "words", { wishes: { ...wishes, questions: true, permissions: false } });
  put(pane("blocked"), question());
  await pass(11);
  put(question({ text: "Which colour?", about: null, options: [{ id: "0", label: "Red", detail: null }] }));
  await pass(11);
  const texts = (heard: Alert[]): number => heard.filter(({ kind }) => kind === "call").length;
  expect([texts(both), texts(words)]).toEqual([2, 1]);
});

it("calls for a page that an agent handed over, with the way there on a computer and a word that it waits at one elsewhere, until it is given back", async () => {
  const ovis = await start(pane("working")), handed = { at: Date.now(), reason: "Check it, then press Apply" }, waits = pane("blocked", { since: handed.at, handed });
  access = (owner) => owner === "w" ? "watch" : "all";
  const computer = await subscribe(ovis, "computer", { pages: true }), phone = await subscribe(ovis, "phone", { language: "ko" }), watcher = await subscribe(ovis, "watcher", { pages: true }, "w");
  const off = await subscribe(ovis, "off", { wishes: { questions: false, finished: "always", failed: true } });
  put(waits);
  await pass(8);
  expect(computer).toEqual([]);
  // also once its turn is over, which the list does not tell
  put({ ...waits, title: "Fix the shop" });
  await pass(4);
  const call = { kind: "call", language: "en", tag: "p", mark: `page ${handed.at}`, pane: "p", title: "Fix the shop", text: "“Check it, then press Apply”" } as const;
  expect([computer, phone, watcher, off]).toEqual([[{ ...call, page: true }], [{ ...call, language: "ko", text: "“Check it, then press Apply”\n컴퓨터에서 할 수 있어요." }], [call], []]);
  // it asks something on its screen as well, and still waits for the page once that is answered
  put(pane("blocked", { handed }), question());
  await pass(12);
  tell({ type: "change", put: [waits], gone: ["question:q1"] });
  await pass(12);
  expect(computer.map((alert) => [alert.kind, alert.mark === call.mark])).toEqual([["call", true], ["over", true], ["call", false], ["over", false], ["call", true]]);
  // told already over a new start, and taken back as the agent has it again
  await start(waits);
  await pass(60);
  expect(computer).toHaveLength(5);
  put(pane("working"));
  await pass(60);
  expect(computer.slice(5)).toEqual([{ kind: "over", language: "en", tag: "p", mark: call.mark }]);
  expect(off).toEqual([]);
  // another one
  put(pane("blocked", { since: 1, handed: { at: 1, reason: "Sign in" } }));
  await pass(12);
  expect(computer.at(-1)).toMatchObject({ text: "“Sign in”", page: true });
  // its turn ended meanwhile: one that goes on once it has the page back tells nothing of that, and one that does not is told of as any that finished
  for (const goesOn of [true, false]) {
    put(pane("done", { since: 2 }));
    await pass(5);
    if (goesOn) put(pane("working"));
    await pass(6);
    expect(off.map(({ kind }) => kind)).toEqual(goesOn ? [] : ["call"]);
  }
});

it("calls for a question of a newer PC that is made otherwise, with no buttons, and for all else there", async () => {
  const ovis = await start(pane("blocked"), { ...question(), options: { from: 0, to: 10 } } as unknown as Question), heard = await subscribe(ovis, "phone");
  put(pane("blocked", { id: "o" }), { ...question({ id: "q2", pane: "o" }), options: [{ id: "1", says: "Yes" }] } as unknown as Question);
  await pass(12);
  expect(heard.map((alert) => [alert.kind === "call" && alert.pane, alert.kind === "call" && alert.text, alert.kind === "call" && alert.buttons])).toEqual([["p", "Do you want to proceed?", []], ["o", "Do you want to proceed?", []]]);
});

it("keeps the devices it can read where one has a wish of a newer version", async () => {
  const { device } = browser("phone"), kept = { ...device, owner: null, tone: "low" };
  await Bun.write(join(folder, "next-alerts.json"), JSON.stringify([{ ...kept, endpoint: "https://push.example/other", wishes: { ...device.wishes, finished: "at night" } }, kept]));
  const push = new Push(folder, () => "all"), file = (): Promise<{ endpoint: string }[]> => Bun.file(join(folder, "next-alerts.json")).json();
  expect(push.devices().map(({ endpoint }) => endpoint)).toEqual([device.endpoint]);
  // and it writes over nothing that only the newer one reads, until that device subscribes here
  push.wish(device.endpoint, { ...device.wishes, finished: "off" });
  expect(await file()).toMatchObject([{ endpoint: device.endpoint, wishes: { finished: "off" }, tone: "low" }, { endpoint: "https://push.example/other", wishes: { finished: "at night" } }]);
  expect(push.subscribe({ ...device, endpoint: "https://push.example/other" }, null)).toBe("taken");
  expect((await file()).map(({ endpoint }) => endpoint)).toEqual([device.endpoint, "https://push.example/other"]);
});

it("calls once when a turn leaves a watch, and still calls for a failure on a wake", async () => {
  const ovis = await start(pane("working")), phone = await subscribe(ovis, "phone", { wishes: { questions: true, finished: "always", failed: true, workers: true } });
  put(pane("done", { backgroundCount: 2 }));
  await pass(1);
  expect(phone).toHaveLength(1);
  put(pane("working"));
  put(pane("done", { continued: true, backgroundCount: 1 }));
  await pass(70);
  expect(phone).toHaveLength(1);
  put(pane("working"));
  put(pane("done", { continued: true, failed: true }));
  await pass(12);
  expect(phone).toHaveLength(2);
});

it("tells the good end of what stopped on an error that nobody wanted to hear of, though the one before was told", async () => {
  const ovis = await start(pane("working")), phone = await subscribe(ovis, "phone", { wishes: { questions: true, finished: "always", failed: false } });
  put(pane("done", { backgroundCount: 1 }));
  await pass(2);
  expect(phone).toHaveLength(1);
  // an error on the way of that one leaves it told
  for (const continued of [{ continued: true as const }, {}]) {
    put(pane("working"));
    put(pane("done", { ...continued, failed: true, backgroundCount: 1 }));
    await pass(12);
    put(pane("working"));
    put(pane("done", { continued: true, backgroundCount: 1 }));
    await pass(70);
    expect(phone).toHaveLength("continued" in continued ? 1 : 2);
  }
});

it("tells the end of what somebody asked for beside a watch also where nobody saw it begin, seconds after the one before", async () => {
  const ovis = await start(pane("working")), phone = await subscribe(ovis, "phone", { wishes: { questions: true, finished: "always", failed: true } }), at = Date.now();
  put(pane("done", { since: at, backgroundCount: 1 }));
  await pass(2);
  put(pane("done", { since: at + 2_000, backgroundCount: 1 }));
  await pass(2);
  expect(phone).toHaveLength(2);
  // one job less, and an end of the watch's own, are no such
  put(pane("done", { since: at + 2_000, backgroundCount: 2 }));
  put(pane("done", { since: at + 4_000, continued: true, backgroundCount: 1 }));
  await pass(12);
  expect(phone).toHaveLength(2);
});

it("sends one finish once to each device though the push service takes its time while a watch wakes and ends, and again only where it was refused", async () => {
  const ovis = await start(pane("working")), wishes = { questions: true, finished: "always" as const, failed: true };
  for (const name of ["one", "two"]) await subscribe(ovis, name, { wishes });
  const sent: string[] = [], answers: ((status: number) => void)[] = [];
  service.mockImplementation(((to: string) => { sent.push(to.slice(-3)); return new Promise<Response>((answer) => { answers.push((status) => { answer(new Response(null, { status })); }); }); }) as unknown as typeof fetch);
  const wakes = async (): Promise<void> => { put(pane("working")); await pass(1); put(pane("done", { continued: true, backgroundCount: 1 })); await pass(6); };
  put(pane("done", { backgroundCount: 1 }));
  await pass(2);
  await wakes();
  expect(sent).toEqual(["one", "two"]);
  answers[0]!(400);
  answers[1]!(201);
  await pass(1);
  await wakes();
  expect(sent).toEqual(["one", "two", "one"]);
  answers[2]!(201);
  await pass(1);
  await wakes();
  expect(sent).toEqual(["one", "two", "one"]);
});

it("tells each device the first finish it wants, including a long wake after a short turn", async () => {
  const ovis = await start(pane("working")), long = await subscribe(ovis, "long"), always = await subscribe(ovis, "always", { wishes: { questions: true, finished: "always", failed: true } });
  await pass(20);
  put(pane("done", { backgroundCount: 1 }));
  await pass(2);
  expect([always.length, long.length]).toEqual([1, 0]);
  for (let i = 0; i < 2; i++) {
    put(pane("working"));
    await pass(70);
    put(pane("done", { continued: true, backgroundCount: 1 }));
    await pass(2);
    expect([always.length, long.length]).toEqual([1, 1]);
  }
  put(pane("working"));
  await pass(70);
  put(pane("done", { backgroundCount: 1 }));
  await pass(2);
  expect([always.length, long.length]).toEqual([2, 2]);
});

it("does not push a pre-existing finish found after a slow first list", async () => {
  const ovis = await start(pane("working")), phone = await subscribe(ovis, "phone", { wishes: { questions: true, finished: "always", failed: true } });
  put(pane("done", { previous: true, backgroundCount: 1 }));
  await pass(70);
  expect(phone).toEqual([]);
});
