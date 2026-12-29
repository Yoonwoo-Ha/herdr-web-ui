import { generateKeyPairSync, randomBytes } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { join } from "node:path";
import { type Browser, chromium, type Locator, type Page, webkit } from "playwright-core";
import { type Ovis, programOf, type RuntimeName, startOvis, until } from "./ovis.ts";

/**
 * `bun apps/web/ways/collie.ts [word…]`: whether Collie works, as a person meets it. Each walk has a real Ovis of its own (ovis.ts), the
 * built client in a browser, and in its terminals a `claude` that speaks the real one's stream-json (collie.claude.ts), and in some a `codex` (collie.codex.ts). Nothing of
 * Collie is put there by hand: it is opened and written to on the screen, and what came of it is read on the screen and in what that
 * `claude` heard. OVIS_WAYS_BROWSER names one of the two browsers, OVIS_WAYS_RUNTIME herdr-core in place of herdr,
 * OVIS_WAYS_COLLIE=off the walks alone whose Ovis has no Collie: they are about terminals on a real runtime, and each pull request has them. And
 * OVIS_WAYS_SHOTS names a folder for a picture of how each walk ended.
 */
interface Heard { at: number; pid: number; args?: string[]; heard?: string; length?: number; asked?: string; input?: { command?: string; url?: string }; answered?: string; behavior?: string; stopped?: string; broken?: string; half?: true; deaf?: boolean; dead?: true; died?: true; result?: string | null; lost?: string; hired?: string; folder?: string }
interface Walk {
  page: Page;
  ovis: Ovis;
  /** What the stand-in heard and did, oldest first. */
  heard: () => Heard[];
  /** Says something to the stand-in by a file in its home. */
  file: (name: string) => void;
  /** What is wrong, though the walk goes on. */
  wrong: (fault: string) => void;
  /** Names what is done now, for whoever reads that it failed. */
  step: (name: string) => void;
}
interface Way { name: string; /** It is about what one of the two runtimes alone does. */ on?: RuntimeName; claude?: "missing" | "signed out"; /** There is a codex beside claude. */ codex?: true; /** For the environment of its Ovis. */ env?: Record<string, string>; walk(walk: Walk): Promise<void> }

const HANGUL = /[가-힣]/, YES = /^(네|예|허용|허락|Yes)/, NO = /^(아니|거부|거절|안 |No)/;
const see = async (what: Locator, name: string, ms = 15_000): Promise<void> => { await what.first().waitFor({ state: "visible", timeout: ms }).catch(() => { throw new Error(`Not seen within ${ms / 1000} s: ${name}`); }); };
const gone = async (what: Locator, name: string, ms = 10_000): Promise<void> => { await until(async () => await what.filter({ visible: true }).count() === 0, `${name} goes away`, ms); };
/** Where the conversation and the message box stand; beside it on a wide screen is the list. */
const main = (page: Page): Locator => page.locator("main").last();
const box = (page: Page): Locator => page.locator("textarea").filter({ visible: true }).last();
const card = (page: Page): Locator => page.getByRole("region", { name: "질문" });
const stop = (page: Page): Locator => page.getByRole("button", { name: /^(콜리 )?멈추기$/ });
const words = (page: Page, text: string | RegExp): Locator => main(page).getByText(text);

/** As somebody comes to Collie: the list, the switch, the row. */
async function openCollie({ page, ovis }: Walk): Promise<void> {
  await page.goto(`${ovis.url}/`);
  const button = page.getByRole("button", { name: "콜리", exact: true });
  await see(button, "the switch 작업 / 콜리");
  await button.click();
  await page.getByRole("link", { name: /콜리/ }).first().click();
  await see(box(page), "Collie's message box");
}
/** Writes as a person does: the button that was one to stop a moment ago, or stood under a question, takes no press at once. */
async function write(page: Page, text: string): Promise<void> {
  await box(page).fill(text);
  await Bun.sleep(1_200);
  await page.getByRole("button", { name: "보내기", exact: true }).last().click();
}
/** Stops as a person does, who has seen for a moment that the button is one to stop. */
async function stops(page: Page): Promise<void> {
  await see(stop(page), "the button to stop");
  await Bun.sleep(1_200);
  await stop(page).last().click();
}
/** A question as the card shows it, and what pressing an answer there needs. */
async function asked({ page, wrong }: Walk, about: string): Promise<(answer: RegExp) => Promise<void>> {
  const shown = card(page).filter({ hasText: about });
  await see(shown, `the card that asks about ${about}`);
  const buttons = shown.getByRole("button").filter({ hasText: /\p{L}/u }), labels = (await buttons.allInnerTexts()).map((label) => label.replace(/^\d+\s*/, "").trim());
  if (!labels.every((label) => HANGUL.test(label))) wrong(`The answers are not Korean: ${labels.join(" / ")}`);
  return async (answer) => {
    const at = labels.findIndex((label) => answer.test(label));
    if (at < 0) throw new Error(`No answer ${answer} among ${labels.join(" / ")}`);
    // a new card takes no press before somebody can have read it
    await until(async () => await buttons.nth(at).getAttribute("aria-disabled") !== "true", "the card takes a press");
    await buttons.nth(at).click();
    await gone(shown, `the card about ${about}`);
  };
}
const same = (what: string, is: unknown, wanted: unknown): void => { if (JSON.stringify(is) !== JSON.stringify(wanted)) throw new Error(`${what}: ${JSON.stringify(is)} in place of ${JSON.stringify(wanted)}`); };
const answers = (heard: Heard[]): string[] => {
  const inputs = new Map(heard.flatMap(({ asked, input }) => asked ? [[asked, input?.command ?? input?.url]] : []));
  return heard.flatMap(({ answered, behavior }) => answered ? [`${inputs.get(answered) ?? "a request nobody made"}: ${behavior}`] : []);
};
/** That it hears and answers as before. */
async function answersStill({ page }: Walk, text: string): Promise<void> {
  await write(page, text);
  await see(words(page, `들은 말은 이것입니다: ${text}`), `the answer to "${text}"`);
}
/** That the words written are still in the box, and why they did not go is said; answers all that is said. */
async function notSent({ page }: Walk, text: string, says: RegExp, not: RegExp): Promise<void> {
  const said = await until(async () => { const all = (await page.locator("body").innerText()).split("\n").filter((line) => /claude|클로드/i.test(line) || says.test(line)); return all.some((line) => says.test(line)) || all.some((line) => not.test(line)) ? all.join(" | ") : ""; }, "a sentence that says why the message did not go", 30_000).catch((error: Error) => error);
  // until they are back in the box they stand in the chat: whichever window is first takes them from there
  await until(async () => await box(page).inputValue() === text, "the words in the box", 5_000).catch(() => undefined);
  const kept = await box(page).inputValue({ timeout: 2_000 }).catch(() => null);
  if (kept !== text) throw new Error(`The words written are ${kept === null ? "gone, and the box too" : `not in the box any more: ${JSON.stringify(kept)}`}. ${said instanceof Error ? said.message : `Said: ${said}`}`);
  if (said instanceof Error) throw said;
  if (not.test(said) || !says.test(said)) throw new Error(`What is said is not true: ${said}`);
}

/** Notes from now on whatever of `what` the page ever draws, also for a moment. Answers how to read it. */
async function watched(page: Page, what: RegExp): Promise<() => Promise<string[]>> {
  await page.evaluate((source) => {
    const seen: string[] = [], what = new RegExp(source), root = globalThis as unknown as { seen: string[]; document: { body: { innerText: string } }; MutationObserver: new (look: () => void) => { observe(at: unknown, how: object): void } };
    const look = (): void => { for (const line of root.document.body.innerText.split("\n")) if (what.test(line) && !seen.includes(line)) seen.push(line); };
    root.seen = seen;
    new root.MutationObserver(look).observe(root.document.body, { subtree: true, childList: true, characterData: true });
    look();
  }, what.source);
  return () => page.evaluate(() => (globalThis as unknown as { seen: string[] }).seen);
}

const WAYS: Way[] = [
  { name: "1 the words of an answer are seen while they come, then the whole answer, once", async walk(walk) {
    const { page, heard, file, step } = walk, first = "첫 문장은 여기까지입니다.", second = "둘째 문장으로 끝났습니다.", mine = "보리에게 인사해 줘 [half]";
    step("Collie is opened"); await openCollie(walk);
    step("the first message is sent"); await write(page, mine);
    await until(() => heard().some(({ half }) => half), "claude has said the first half");
    step("claude waits in the middle of its answer"); await see(words(page, first), "the first half of the answer, while claude still writes");
    same("The second half is there before it was said", await words(page, second).count(), 0);
    file("go-on");
    step("claude has finished"); await see(words(page, second), "the whole answer");
    await until(() => heard().some(({ result }) => result), "claude has finished");
    await Bun.sleep(2_500);
    // above a conversation may stand what it is about, in the words it began with
    const all = await main(page).innerText(), above = (await main(page).locator("header").allInnerTexts()).join("\n"), times = (text: string): number => all.split(text).length - above.split(text).length;
    same("So often stand my words, the first and the second half", [times(mine), times(first), times(second)], [1, 1, 1]);
    same("The button to stop is there after the answer", await stop(page).filter({ visible: true }).count(), 0);
  } },

  { name: "2 a permission is asked on the normal card, in Korean, and No and Yes reach claude", async walk(walk) {
    const { page, heard, step } = walk;
    step("Collie is opened"); await openCollie(walk);
    step("claude asks for the first time"); await write(page, "build 폴더를 지워 줘 [ask]");
    await (await asked(walk, "rm -r build"))(NO);
    await see(words(page, "허락하지 않아 그대로 두었습니다."), "what claude says after No");
    step("claude asks again"); await write(page, "그래도 지워 줘 [ask]");
    await (await asked(walk, "rm -r build"))(YES);
    await see(words(page, "허락을 받아 지웠습니다."), "what claude says after Yes");
    same("What claude was answered", answers(heard()), ["rm -r build: deny", "rm -r build: allow"]);
    same("What it may run", heard().findLast(({ behavior }) => behavior === "allow")?.input?.command, "rm -r build");
  } },

  { name: "3 of two permissions at once each is asked, and answered by its own id", async walk(walk) {
    const { page, heard, step } = walk;
    step("Collie is opened"); await openCollie(walk);
    step("claude asks twice at once"); await write(page, "두 곳을 읽어 줘 [two]");
    await see(card(page), "a card");
    const one = (await card(page).first().innerText()).includes("one.example"), order = one ? ["one", "two"] as const : ["two", "one"] as const;
    await (await asked(walk, `${order[0]}.example`))(order[0] === "one" ? YES : NO);
    step("the second one is asked"); await (await asked(walk, `${order[1]}.example`))(order[1] === "one" ? YES : NO);
    await see(words(page, "첫째는 읽었고 둘째는 안 읽었습니다."), "what claude says after both");
    same("What claude was answered", answers(heard()).sort(), ["https://one.example/: allow", "https://two.example/: deny"]);
  } },

  { name: "4a Stop ends a long answer, and the next message is answered", async walk(walk) {
    const { page, heard, step } = walk;
    step("Collie is opened"); await openCollie(walk);
    step("claude talks for long"); await write(page, "길게 이야기해 줘 [long]");
    await see(words(page, "5번째 말"), "the words of the long answer");
    await stops(page);
    step("Stop was pressed"); await until(() => heard().some(({ stopped }) => stopped), "claude hears of it", 10_000);
    await gone(stop(page), "the button to stop");
    step("the next message"); await answersStill(walk, "멈췄으면 답해 줘");
  } },

  { name: "4b Stop ends a long answer also while the pipe to claude is full", async walk(walk) {
    const { page, heard, file, step } = walk;
    step("Collie is opened"); await openCollie(walk);
    step("claude talks and reads nothing"); await write(page, "듣지 말고 길게 이야기해 줘 [deaf]");
    await see(words(page, "5번째 말"), "the words of the long answer");
    // a pipe holds 64 KiB, and a message 20,000 letters of three bytes each
    for (const letter of ["가", "나"]) { await write(page, letter.repeat(19_990)); await Bun.sleep(1_000); }
    step("the pipe is full"); await stops(page);
    await Bun.sleep(3_000);
    file("hears");
    step("claude reads again"); await until(() => heard().some(({ stopped, broken }) => stopped || broken), "claude hears of Stop", 15_000);
    await Bun.sleep(1_000);
    const broken = heard().find(({ broken }) => broken);
    if (broken) throw new Error(`claude got a line that was cut or mixed with another, and ended: ${broken.length} signs, ${broken.broken!.slice(0, 80)}…`);
    await gone(stop(page), "the button to stop", 20_000);
    step("the next message"); await answersStill(walk, "이제 들리면 답해 줘");
  } },

  { name: "4c Stop ends also a claude that never reads again, and the conversation goes on", async walk(walk) {
    const { page, heard, step } = walk, first = "먼저 이 말을 기억해 줘";
    step("Collie is opened"); await openCollie(walk);
    step("the first message"); await answersStill(walk, first);
    step("claude does nothing any more"); await write(page, "그대로 멈춰 줘 [dead]");
    await until(() => heard().some(({ dead }) => dead), "claude is dead");
    for (const letter of ["가", "나"]) { await write(page, letter.repeat(19_990)); await Bun.sleep(1_000); }
    step("the pipe is full"); await stops(page);
    await gone(stop(page), "the button to stop", 15_000);
    step("the next message"); await write(page, "처음에 뭐라고 했지? [first]");
    await see(words(page, `처음 들은 말은 이것입니다: ${first}`), "an answer that knows the first message", 25_000);
    const [one, two, ...more] = [...new Set(heard().filter(({ args }) => args?.includes("--input-format")).map(({ pid }) => pid))];
    same("So many were started after the first and the second", [one === undefined, two === undefined, more.length], [false, false, 0]);
    let lives = true;
    try { process.kill(one!, 0); } catch { lives = false; }
    same("The one that did nothing any more is still there", lives, false);
  } },

  { name: "4d Stop takes back a claude that is only starting, and leaves neither it nor its terminal", async walk(walk) {
    const { page, ovis, heard, step } = walk, work = await page.context().newPage();
    await work.goto(`${ovis.url}/`);
    step("Collie is opened"); await openCollie(walk);
    const sees = await watched(work, /Collie/);
    step("the first message"); await write(page, "이 말은 하지 마");
    await Bun.sleep(300);
    // from another device: nothing is at work yet, so that this one offers no button for it
    const at = Date.now(), result = await work.evaluate(async () => (await (await fetch("/v1/panes/collie/stop", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ request: crypto.randomUUID() }) })).json() as { result: string }).result);
    step(`Stop was answered after ${Date.now() - at} ms`); same("What Stop came to", result, "delivered");
    await Bun.sleep(4_000);
    same("So many were started", heard().filter(({ args }) => args?.includes("--input-format")).length, 0);
    same("What is left of the start", readdirSync(join(ovis.home, "ovis/collie")), ["session.json"]);
    same("What of its terminal was seen in Work", await sees(), []);
    step("the next message"); await answersStill(walk, "이 말에는 답해 줘");
    same("What claude was told", heard().flatMap(({ heard: text }) => text?.includes("하지 마") ? [text] : []), []);
  } },

  { name: "5 after a restart of Ovis it is the same conversation, and it stands nowhere in Work, the counts or the alerts", async walk(walk) {
    const { page, ovis, heard, wrong, step } = walk, first = "기억해 둘 말은 보리입니다";
    step("a terminal of Work is there"); const waits = await ovis.terminal("가게");
    const { publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" }), { x, y } = publicKey.export({ format: "jwk" });
    const p256dh = Buffer.concat([Buffer.from([4]), Buffer.from(x!, "base64url"), Buffer.from(y!, "base64url")]).toString("base64url"), endpoint = "https://push.ways-of-collie.dev/one";
    const wants = await fetch(`${ovis.url}/v1/alerts`, { method: "PUT", body: JSON.stringify({ endpoint, keys: { p256dh, auth: randomBytes(16).toString("base64url") }, language: "ko", wishes: { questions: true, permissions: true, finished: "always", failed: true } }) });
    if (!wants.ok) throw new Error(`No device could ask for alerts: ${wants.status} ${await wants.text()}`);
    step("Collie is opened"); await openCollie(walk);
    step("the first message"); await write(page, first);
    await see(words(page, `들은 말은 이것입니다: ${first}`), "the first answer");
    await ovis.restart();
    step("Ovis was started again"); await openCollie(walk);
    await see(words(page, `들은 말은 이것입니다: ${first}`), "the answer from before the restart");
    step("the next message"); await write(page, "처음에 뭐라고 했지? [first]");
    await see(words(page, `처음 들은 말은 이것입니다: ${first}`), "an answer that knows the first message");
    const lost = heard().find(({ lost }) => lost);
    if (lost) wrong(`claude was started with a conversation that is not there: ${lost.lost}`);
    step("Work is open in another window"); const work = await page.context().newPage();
    await work.goto(`${ovis.url}/`);
    await see(work.getByText("가게"), "the terminal of Work");
    step("claude asks something"); await write(page, "build 폴더를 지워 줘 [ask]");
    await see(card(page), "the card");
    const open = Date.now();
    await Bun.sleep(2_000);
    for (const [where, one] of [["Work", work], ["Collie, over the card itself,", page]] as const) if (await one.locator(".note").filter({ visible: true }).count() > 0) wrong(`${where} shows a notice of Collie's question`);
    const waiting = await work.getByText("응답 필요").filter({ visible: true }).allInnerTexts();
    if (waiting.length > 0) wrong(`Work says that somebody has to answer: ${waiting.join(" | ")}`);
    const panes = new Set(await work.locator('a[href*="/pane/"]').evaluateAll((all) => all.map((one) => /\/pane\/([^/]+)/.exec((one as unknown as { href: string }).href)?.[1])));
    if (panes.size !== 1) wrong(`Work leads to ${panes.size} panes in place of the one that is there: ${[...panes].join(", ")}`);
    const named = await work.getByText("콜리").filter({ visible: true }).allInnerTexts();
    if (named.some((text) => text.trim() !== "콜리") || named.length !== 1) wrong(`Work names Collie beside the switch: ${named.join(" | ")}`);
    if (/^\(\d+\)/.test(await work.title())) wrong(`Collie's question is counted: ${await work.title()}`);
    // alerts wait while somebody uses Ovis, and ten seconds after a question came
    await Promise.all([work.close(), page.goto("about:blank")]);
    step("its question is open and nobody looks"); await Bun.sleep(Math.max(0, open + 25_000 - Date.now()));
    const alerts = (): number => ovis.reached.filter(({ host }) => endpoint.includes(host)).length;
    if (alerts() > 0) wrong("Collie's question is told as an alert");
    // and that they do go out is seen by one of an agent in Work
    const before = alerts();
    await waits();
    step("an agent of Work asks"); await until(() => alerts() > before, "an alert of an agent in Work, without which nothing is known of Collie's", 40_000);
  } },

  { name: "6 claude ends with a question open, and Collie takes the next message", async walk(walk) {
    const { page, heard, file, wrong, step } = walk, first = "먼저 이 말을 기억해 줘";
    step("Collie is opened"); await openCollie(walk);
    step("the first message"); await answersStill(walk, first);
    step("claude asks"); await write(page, "build 폴더를 지워 줘 [die]");
    await see(card(page).filter({ hasText: "rm -r build" }), "the card");
    file("die");
    await until(() => heard().some(({ died }) => died), "claude has ended");
    step("claude has ended"); await gone(card(page), "the card of the question that nobody waits for", 15_000).catch((error: Error) => wrong(error.message));
    step("the next message"); await write(page, "처음에 뭐라고 했지? [first]");
    await see(words(page, `처음 들은 말은 이것입니다: ${first}`), "an answer that knows the first message", 25_000);
  } },

  { name: "7a without claude the words stay in the box, and that it is missing is said", claude: "missing", async walk(walk) {
    const { page, step } = walk, text = "안녕, 거기 있어?";
    step("Collie is opened"); await openCollie(walk);
    step("a message is sent"); await write(page, text);
    await notSent(walk, text, /(claude|클로드).*(설치|없|찾)|(설치|없|찾).*(claude|클로드)/i, /로그인/);
  } },

  { name: "7b with nobody signed in the words stay in the box, and that is said", claude: "signed out", async walk(walk) {
    const { page, step } = walk, text = "안녕, 거기 있어?";
    step("Collie is opened"); await openCollie(walk);
    step("a message is sent"); await write(page, text);
    await notSent(walk, text, /로그인/, /설치/);
  } },

  { name: "7c what could not be said comes back in the order it was written, before what was begun since", claude: "missing", async walk(walk) {
    const { page, step } = walk, messages = /\/v1\/panes\/collie\/message$/;
    step("Collie is opened"); await openCollie(walk);
    step("two messages wait, as none gets through"); await page.route(messages, (route) => route.abort());
    for (const text of ["첫째 말", "둘째 말"]) await write(page, text);
    await box(page).fill("그 뒤에 쓰던 말");
    await page.getByRole("button", { name: "작업", exact: true }).click();
    step("they get through once it is opened again"); await page.goto("about:blank");
    await page.unroute(messages);
    await openCollie(walk);
    await until(async () => await box(page).inputValue() === "첫째 말\n둘째 말\n그 뒤에 쓰던 말", "all three stand in the box, in their order", 30_000).catch(async (error: Error) => { throw new Error(`${error.message} In it stands ${JSON.stringify(await box(page).inputValue())}`); });
  } },

  { name: "7d what could not be said comes back also while a syllable is put together", claude: "missing", async walk(walk) {
    const { page, step } = walk, text = "안녕, 거기 있어?";
    step("Collie is opened"); await openCollie(walk);
    step("a message is sent, and the next one begun"); await write(page, text);
    // as a Korean keyboard does: no browser lets a program press its keys
    const puts = (part: string, ...events: string[]): Promise<void> => box(page).evaluate((field, [part, events]) => {
      const box = field as unknown as { value: string; focus: () => void; dispatchEvent: (event: Event) => void };
      if (events.includes("compositionstart")) { box.focus(); box.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true })); }
      // past what React has put over it, which would take this for no change
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(box), "value")!.set!.call(box, box.value.replace(/[가-힣]?$/, "") + part);
      box.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertCompositionText", data: part, isComposing: true }));
      if (events.includes("compositionend")) box.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: part }));
    }, [part, events] as const);
    await puts("그", "compositionstart");
    step("it was refused"); await see(main(page).getByText(/Claude Code가 이 PC에 없어요/), "that claude is missing", 30_000);
    await puts("글", "compositionend");
    await Bun.sleep(500);
    same("What stands in the box", await box(page).inputValue(), `${text}\n글`);
  } },

  { name: "7e where its memory is a link to a key claude is not started, that is said, and the same words go once it is none", async walk(walk) {
    const { page, ovis, heard, step } = walk, text = "안녕, 거기 있어?", key = join(ovis.home, "id_rsa"), memory = join(ovis.home, "ovis-collie/MEMORY.md");
    step("its memory is a link"); writeFileSync(key, "비밀 열쇠"); symlinkSync(key, memory);
    step("Collie is opened"); await openCollie(walk);
    step("a message is sent"); await write(page, text);
    await notSent(walk, text, /MEMORY\.md.*링크/, /설치|로그인/);
    same("So often claude was started to talk", heard().filter(({ args }) => args?.includes("--input-format")).length, 0);
    step("it is an ordinary file"); rmSync(memory); writeFileSync(memory, "보리는 개 이름이다.\n");
    await page.getByRole("button", { name: "보내기", exact: true }).last().click();
    await see(words(page, `들은 말은 이것입니다: ${text}`), "the answer");
    same("What stands in its memory", readFileSync(memory, "utf8"), "보리는 개 이름이다.\n");
  } },

  { name: "8 a question of its own is asked on the card, one after the other, and the answers reach claude", async walk(walk) {
    const { page, heard, step } = walk;
    step("Collie is opened"); await openCollie(walk);
    step("claude asks two things"); await write(page, "집을 칠해 줘 [choose]");
    await (await asked(walk, "무슨 색으로 할까요?"))(/^파랑/);
    step("the second thing"); const second = card(page).filter({ hasText: "어디에 칠할까요?" });
    await see(second, "the second question");
    for (const place of ["문", "지붕"]) {
      const one = second.getByRole("button").filter({ hasText: place });
      await until(async () => await one.getAttribute("aria-disabled") !== "true", "the card takes a press");
      await one.click();
    }
    await second.getByRole("button", { name: /^답 보내기/ }).click();
    await see(words(page, "고른 것은 이것입니다: 파랑 그리고 문, 지붕"), "what claude says to the answers");
    same("So often claude was answered", heard().filter(({ answered }) => answered).length, 1);
  } },

  { name: "9 a picture goes with a message, and is seen in the chat", async walk(walk) {
    const { page, heard, ovis, step } = walk;
    step("Collie is opened"); await openCollie(walk);
    step("a picture is attached"); await page.locator("input[type=file]").first().setInputFiles({ name: "빨강.png", mimeType: "image/png", buffer: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAoAAAAKCAIAAAACUFjqAAAAEklEQVR42mP8z8CABzCOSmNIAwAgHQn3nbVfWAAAAABJRU5ErkJggg==", "base64") });
    await until(async () => await box(page).inputValue() === "[Image #1] ", "its label stands in the box");
    await box(page).press("End");
    await page.keyboard.type("이 그림을 봐 줘");
    await page.keyboard.press("Enter");
    const got = await until(() => heard().find(({ heard }) => heard), "claude hears the message"), path = /@"?([^"\n]+\.png)/.exec(got.heard!)?.[1];
    if (!path || !existsSync(path) || !path.startsWith(join(ovis.home, "ovis-collie/"))) throw new Error(`claude was told of no picture in its folder: ${got.heard}`);
    step("the picture in the chat"); const picture = main(page).locator("img").filter({ visible: true });
    await until(() => picture.evaluateAll((all) => all.some((one) => (one as unknown as { naturalWidth: number }).naturalWidth > 0)), "the picture is drawn");
    // once its record is what is shown, it comes from the PC
    await see(words(page, "들은 말은 이것입니다"), "the answer");
    await page.reload();
    step("the page is opened again"); await until(() => picture.evaluateAll((all) => all.some((one) => (one as unknown as { naturalWidth: number }).naturalWidth > 0)), "the picture is drawn");
  } },

  { name: "10 a new conversation is empty, and goes on after a restart", async walk(walk) {
    const { page, ovis, step } = walk;
    step("Collie is opened"); await openCollie(walk);
    step("the first message"); await answersStill(walk, "앞의 대화");
    step("a new conversation"); await write(page, "/clear");
    await gone(words(page, "들은 말은 이것입니다: 앞의 대화"), "the conversation before");
    step("its first message"); await answersStill(walk, "뒤의 대화");
    await ovis.restart();
    step("Ovis was started again"); await openCollie(walk);
    await see(words(page, "들은 말은 이것입니다: 뒤의 대화"), "the answer from before the restart");
    same("The conversation before is there too", await words(page, "앞의 대화").count(), 0);
    step("the next message"); await write(page, "처음에 뭐라고 했지? [first]");
    await see(words(page, "처음 들은 말은 이것입니다: 뒤의 대화"), "an answer that knows the first message of the new conversation");
  } },

  { name: "16 a button begins a new conversation, and the one before is gone back to, on a phone too", async walk(walk) {
    const { page, step } = walk, anew = page.getByRole("button", { name: "새 대화", exact: true }), heard = (text: string) => words(page, `들은 말은 이것입니다: ${text}`);
    step("Collie is opened"); await openCollie(walk);
    await see(anew, "the button for a new conversation");
    await page.getByRole("button", { name: "이전 대화", exact: true }).click(); await see(page.getByText("아직 없어요", { exact: true }), "that there is nothing to go back to yet"); await page.keyboard.press("Escape"); await gone(page.getByText("아직 없어요", { exact: true }), "that word");
    step("the first message"); await answersStill(walk, "앞의 대화");
    step("a new conversation"); await anew.click(); await gone(heard("앞의 대화"), "the conversation before");
    step("its first message"); await answersStill(walk, "뒤의 대화");
    await page.setViewportSize({ width: 390, height: 844 });
    step("the one before is chosen"); await page.getByRole("button", { name: "이전 대화", exact: true }).click(); await page.getByRole("button", { name: /^앞의 대화/ }).click();
    await see(heard("앞의 대화"), "the answer of the conversation before"); await gone(heard("뒤의 대화"), "that of the one after it");
    step("it goes on there"); await write(page, "처음에 뭐라고 했지? [first]");
    await see(words(page, "처음 들은 말은 이것입니다: 앞의 대화"), "an answer that knows the first message of that conversation");
  } },

  { name: "16b where the record of a conversation is gone, the new one in its place has a name of its own", async walk(walk) {
    const { page, ovis, step } = walk, anew = page.getByRole("button", { name: "새 대화", exact: true }), before = page.getByRole("button", { name: "이전 대화", exact: true }), records = join(ovis.home, ".claude/projects");
    step("Collie is opened"); await openCollie(walk);
    step("the first message"); await answersStill(walk, "앞의 대화");
    step("a new conversation"); await anew.click(); await answersStill(walk, "뒤의 대화");
    step("the one before is chosen"); await before.click(); await page.getByRole("menuitem", { name: /^앞의 대화/ }).click();
    await see(words(page, "들은 말은 이것입니다: 앞의 대화"), "the answer of the conversation before");
    const own = readdirSync(records).filter((name) => name.endsWith("-ovis-collie"));
    same("Folders of Collie's records", own.length, 1);
    rmSync(join(records, own[0]!), { recursive: true });
    step("its record is gone, and somebody writes"); await page.reload(); await answersStill(walk, "다시 처음부터");
    step("that one is left"); await anew.click(); await before.click();
    await see(page.getByRole("menuitem", { name: /^다시 처음부터/ }), "the conversation by its own first words");
    same("Conversations by the name of the one that is gone", await page.getByRole("menuitem", { name: /^앞의 대화/ }).count(), 0);
  } },

  { name: "19 a second Collie has a name, a memory and a conversation of its own, also after a restart, and is put away with its notes left", async walk(walk) {
    const { page, ovis, step } = walk, list = page.locator(".list"), dogs = (name: string): Locator => list.getByRole("link", { name: new RegExp(name) }), shot = async (name: string): Promise<void> => { if (SHOTS) { await Bun.sleep(600); await page.screenshot({ path: join(SHOTS, `19-${name}.png`) }); } };
    step("Collie is opened"); await openCollie(walk);
    step("the first one is told something"); await answersStill(walk, "첫째에게");
    step("a new one is made"); await page.getByRole("button", { name: "새 콜리", exact: true }).click();
    const made = page.getByRole("dialog", { name: "새 콜리" });
    await made.getByRole("button", { name: "가계부 정리" }).click(); same("The name that was chosen", await made.getByLabel("이름").inputValue(), "가계부 정리"); await made.getByLabel("회색").check({ force: true });
    await made.getByLabel("이름").fill("홈페이지 담당"); await made.getByLabel("맡길 일").fill("가게 홈페이지와 메뉴판을 돌봐요");
    await shot("new-pc");
    await made.getByRole("button", { name: "만들기" }).click();
    await see(main(page).locator("header").getByText("홈페이지 담당"), "its name over its chat");
    step("it is told something else"); await answersStill(walk, "둘째에게");
    same("What the first one was told stands there", await words(page, /첫째에게/).count(), 0);
    const homes = join(ovis.home, "ovis-collies"), [id] = readdirSync(homes);
    same("What it knows of itself", readFileSync(join(homes, id!, "ABOUT.md"), "utf8").includes("가게 홈페이지와 메뉴판을 돌봐요"), true);
    step("it asks, and somebody goes to the first one"); await write(page, "build 폴더를 지워 줘 [ask]");
    await see(dogs("홈페이지 담당").getByText("Delete the build folder"), "what it asks, in the list");
    await shot("asks-pc");
    step("a phone has the list alone"); await page.setViewportSize({ width: 390, height: 844 }); await page.goto(`${ovis.url}/`); await page.getByRole("button", { name: "콜리", exact: true }).click();
    await see(dogs("홈페이지 담당").getByText("Delete the build folder"), "what it asks, in the list of a phone"); await shot("asks-phone");
    await page.getByRole("button", { name: "새 콜리", exact: true }).click(); await see(made.getByLabel("이름"), "the window on a phone"); await shot("new-phone");
    await page.keyboard.press("Escape"); await gone(made, "the window");
    await page.setViewportSize({ width: 1280, height: 800 }); await page.goto(`${ovis.url}/pane/${id}`);
    await dogs("콜리").first().waitFor();
    await list.locator("a[href$='/pane/collie']").click();
    await see(words(page, "들은 말은 이것입니다: 첫째에게"), "the conversation of the first one");
    same("The card of the other one stands there", await card(page).count(), 0);
    step("Ovis is started again"); await ovis.restart(); await page.reload();
    await dogs("홈페이지 담당").click();
    await (await asked(walk, "rm -r build"))(YES);
    await see(words(page, "허락을 받아 지웠습니다."), "what it says after Yes");
    step("it gets another name"); await main(page).getByRole("button", { name: "더 보기", exact: true }).click(); await page.getByRole("menuitem", { name: "이름, 맡길 일, 에이전트" }).click();
    const change = page.getByRole("dialog", { name: "이름, 맡길 일, 에이전트" });
    await change.getByLabel("이름").fill("가게 담당"); await change.getByRole("button", { name: "저장" }).click();
    await see(dogs("가게 담당"), "its other name in the list");
    step("it is put away"); await main(page).getByRole("button", { name: "더 보기", exact: true }).click(); await page.getByRole("menuitem", { name: "치우기…" }).click();
    const sure = page.getByRole("alertdialog"); await see(sure.getByText(join("ovis-collies", id!)), "where its notes stay"); await Bun.sleep(700);
    await sure.getByRole("button", { name: "치우기", exact: true }).click();
    await gone(dogs("가게 담당"), "the one that was put away");
    same("Its notes are still there", existsSync(join(homes, id!, "MEMORY.md")), true);
    step("the first one goes on"); await list.locator("a[href$='/pane/collie']").click(); await answersStill(walk, "아직 있지?");
  } },

  { name: "19b a new Collie whose answer was lost with the connection is made once, and what one waits for is not the other's", async walk(walk) {
    const { page, ovis, step } = walk, list = page.locator(".list"), anew = list.getByText("새 콜리", { exact: true }), made = page.getByRole("dialog", { name: "새 콜리" }), homes = join(ovis.home, "ovis-collies");
    // what goes through that in WebKit nobody here holds back
    await page.addInitScript("delete Navigator.prototype.serviceWorker");
    step("Collie is opened"); await openCollie(walk); await answersStill(walk, "첫째에게");
    step("a new one is made, and the answer is lost"); await anew.click(); await made.getByLabel("이름").fill("홈페이지 담당");
    let isLost = false;
    await page.route(/\/v1\/collies$/, async (route) => { if (route.request().method() !== "POST" || isLost) return route.continue(); isLost = true; await route.fetch(); await route.abort(); });
    await made.getByRole("button", { name: "만들기" }).click(); await see(made.getByRole("alert"), "that nobody knows whether it was made");
    step("the PC is away for a moment"); await page.context().setOffline(true); await ovis.restart(); await gone(anew, "the button of a PC that is away", 60_000); await page.context().setOffline(false); await see(anew, "the PC again", 40_000);
    same("What was written in the window", await made.getByLabel("이름").inputValue({ timeout: 2_000 }), "홈페이지 담당");
    step("the same is pressed again"); await made.getByRole("button", { name: "만들기" }).click(); await see(main(page).locator("header").getByText("홈페이지 담당"), "its name over its chat", 30_000);
    same("How many were made", readdirSync(homes).length, 1);
    step("the first one begins a new conversation, which takes long"); await list.locator("a[href$='/pane/collie']").click(); await see(words(page, "들은 말은 이것입니다: 첫째에게"), "the conversation of the first one");
    const begins = main(page).getByRole("button", { name: "새 대화", exact: true }), over = Promise.withResolvers<void>();
    await page.route(/\/v1\/panes\/collie\/conversation$/, async (route) => { await over.promise; await route.abort(); });
    await begins.click(); await until(async () => await begins.isDisabled(), "the first one is at it");
    step("somebody goes to the other one"); await list.getByRole("link", { name: /홈페이지 담당/ }).click(); await see(main(page).locator("header").getByText("홈페이지 담당"), "the other one");
    same("Whether the other one can begin a new conversation", await begins.isEnabled(), true);
    over.resolve(); await Bun.sleep(1_000);
    same("What is said of the first one there", await main(page).locator("header p[role=status]").allInnerTexts().then((all) => all.filter(Boolean)), []);
  } },

  { name: "20 a Collie is made with Codex, runs a command by the same card, shows what that says as it comes, and is another agent with a new conversation", codex: true, async walk(walk) {
    const { page, ovis, file, step } = walk, made = page.getByRole("dialog", { name: "새 콜리" }), agent = (name: string): Locator => page.getByRole("dialog").getByRole("radio", { name }), count = join(ovis.home, "go-on");
    const more = async (name: string | RegExp): Promise<void> => { await main(page).getByRole("button", { name: "더 보기", exact: true }).click(); await page.getByRole("menuitem", { name }).click(); };
    // what goes through that in WebKit nobody here holds back
    await page.addInitScript("delete Navigator.prototype.serviceWorker");
    step("Collie is opened"); await openCollie(walk);
    step("the PC has not said yet which agents it has"); file("codex-signed-out"); let isLost = false; const tells = Promise.withResolvers<void>(), all = /\/v1\/collies$/; await page.route(all, async (route) => { if (!isLost) { isLost = true; return route.abort(); } await tells.promise; await route.continue(); });
    await page.getByRole("button", { name: "새 콜리", exact: true }).click(); await see(made, "the window"); await made.getByLabel("이름").fill("너무 이른 이름"); await made.getByLabel("이름").press("Enter");
    await see(made.getByText("PC에 어떤 에이전트가 있는지 아직 몰라요. 다시 묻고 있어요."), "that the PC is asked again");
    same("Whether one can be made before that", await made.getByRole("button", { name: "만들기" }).isEnabled(), false); tells.resolve();
    step("nobody is signed in with Codex");
    await see(made.getByText("이 PC에서 로그인하거나, 쓸 제공자를 설정해 주세요"), "why Codex cannot be taken");
    same("Whether each can be taken, and is", await Promise.all(["Claude", "Codex"].map(async (name) => [await agent(name).isEnabled(), await agent(name).isChecked()])), [[true, true], [false, false]]);
    same("Collies that were made too early", readdirSync(ovis.home).includes("ovis-collies"), false); await page.unroute(all);
    await page.keyboard.press("Escape"); await gone(made, "the window"); rmSync(join(ovis.home, "codex-signed-out"));
    step("one is made with Codex"); await page.getByRole("button", { name: "새 콜리", exact: true }).click();
    await made.getByLabel("이름").fill("코덱스 담당"); await see(made.getByText("Codex", { exact: true }), "Codex to choose"); await agent("Codex").check({ force: true });
    if (SHOTS) { await Bun.sleep(600); await page.screenshot({ path: join(SHOTS, "20-new-pc.png") }); }
    await made.getByRole("button", { name: "만들기" }).click(); await see(main(page).locator("header").getByText("코덱스 담당"), "its name over its chat"); await see(page.getByRole("link", { name: /코덱스 담당\s*codex/ }), "its row, which says which agent it is");
    step("it is told something"); await write(page, "안녕"); await see(words(page, "코덱스가 들은 말: 안녕"), "what Codex says", 30_000);
    const [id] = readdirSync(join(ovis.home, "ovis-collies")), home = join(ovis.home, "ovis-collies", id!), build = join(home, "build");
    step("it wants to run a command"); mkdirSync(build); await write(page, "치워 줘 [run]");
    const yes = await asked(walk, "rm -r build"); same("The folder before the yes", existsSync(build), true); await yes(YES);
    await see(words(page, "명령의 답: It said nothing."), "what came of the command"); same("The folder after the yes", existsSync(build), false);
    step("a command says something as it goes on"); await write(page, "천천히 [slow]"); await (await asked(walk, "echo 첫 줄"))(YES);
    const row = main(page).getByRole("button", { name: /한 줄씩 말해 보기/ }).last(); await see(row, "the row of the command, by what it is for");
    if (await row.getAttribute("aria-expanded") !== "true") await row.click();
    await see(main(page).getByText("첫 줄", { exact: true }), "what it has said so far"); same("Whether it is over", existsSync(count), false);
    step("two looks at it are lost on the way"); let lost = 0, after = 0; const looks = /\/chat\/[^/?]+(?:\?.*)?$/;
    await page.route(looks, (route) => { if (lost < 2) { lost += 1; return route.abort(); } after += 1; return route.continue(); });
    await until(() => after > 0, "it is looked at once more", 20_000); await see(main(page).getByText("첫 줄", { exact: true }), "what it had said, still"); same("Looks that were lost", lost, 2); await page.unroute(looks);
    step("Ovis is started again meanwhile"); await ovis.restart(); await page.reload(); file("go-on");
    await see(words(page, /명령의 답: 첫 줄\s*둘째 줄/), "what came of it, once", 30_000);
    step("it is Claude from now on"); await more("이름, 맡길 일, 에이전트"); await see(page.getByText("에이전트를 바꾸면 새 대화로 시작해요."), "what a change does");
    await agent("Claude").check({ force: true }); await page.getByRole("dialog").getByRole("button", { name: "저장" }).click(); await gone(words(page, "코덱스가 들은 말: 안녕"), "the conversation with Codex");
    await answersStill(walk, "이제 클로드");
    await ovis.restart(); await page.reload(); await see(words(page, /이제 클로드/), "the conversation with Claude");
    step("somebody goes back to the one with Codex"); await page.getByRole("button", { name: "이전 대화", exact: true }).click(); await page.getByRole("menuitem", { name: /^안녕/ }).click();
    await see(words(page, "코덱스가 들은 말: 안녕"), "the conversation with Codex"); await write(page, "아직 있지?"); await see(words(page, "코덱스가 들은 말: 아직 있지?"), "what Codex says in it", 30_000);
  } },

  { name: "20b a codex with a tool that Ovis does not know hears nothing, and why is said", codex: true, async walk(walk) {
    const { page, file, heard, step } = walk, made = page.getByRole("dialog", { name: "새 콜리" });
    file("codex-extra"); step("Collie is opened"); await openCollie(walk); await page.getByRole("button", { name: "새 콜리", exact: true }).click();
    await made.getByLabel("이름").fill("코덱스 담당"); await see(made.getByText("Codex", { exact: true }), "Codex to choose"); await made.getByRole("radio", { name: "Codex" }).check({ force: true }); await made.getByRole("button", { name: "만들기" }).click();
    await see(main(page).locator("header").getByText("코덱스 담당"), "its name over its chat");
    step("it is told something"); await write(page, "안녕"); await see(page.getByText(/Ovis가 모르는 도구가 있어/), "why it was not started", 40_000);
    same("What Codex heard", heard().filter((one) => one.heard !== undefined).length, 0);
  } },

  { name: "20d a Codex that goes by a provider of the person's own can be chosen without a sign-in, once the shell has what that asks for, and no key of it is written down", codex: true, async walk(walk) {
    const { page, ovis, heard, step } = walk, made = page.getByRole("dialog", { name: "새 콜리" }), agent = made.getByRole("radio", { name: "Codex" }), NAME = "MADE_UP_PROVIDER_KEY";
    writeFileSync(join(ovis.home, "codex-provider"), `${NAME}\n`);
    const opens = async (): Promise<void> => { await page.getByRole("button", { name: "새 콜리", exact: true }).click(); await see(made.locator("label").filter({ hasText: "Codex" }), "Codex to choose", 30_000); };
    step("the variable is nowhere"); await openCollie(walk); await opens(); await see(made.getByText(NAME, { exact: true }), "which variable is missing"); same("Whether it can be taken", await agent.isEnabled(), false);
    if (SHOTS) { await Bun.sleep(600); await page.screenshot({ path: join(SHOTS, "20d-pc.png") }); }
    await page.keyboard.press("Escape"); await gone(made, "the window");
    step("a shell of the person has it, and Ovis has not"); appendFileSync(join(ovis.home, ".bashrc"), `export ${NAME}=MADE-UP-SECRET-3\n`);
    await opens(); await made.getByLabel("이름").fill("제공자 담당"); await agent.check({ force: true }); await made.getByRole("button", { name: "만들기" }).click(); await see(main(page).locator("header").getByText("제공자 담당"), "its name over its chat");
    await write(page, "안녕"); await see(words(page, "코덱스가 들은 말: 안녕"), "what Codex says", 40_000);
    const start = heard().find((one) => "hasKey" in one) as unknown as { hasKey: boolean; servers: object } | undefined;
    same("What the program had, and what became of the person's servers of tools", [start?.hasKey, start?.servers], [true, { "the shop": { enabled: false } }]);
    step("nothing of Ovis has a key in it"); const found = [...new Bun.Glob("ovis{,-*}/**/*").scanSync({ cwd: ovis.home, dot: true })].filter((path) => { try { return readFileSync(join(ovis.home, path), "latin1").includes("MADE-UP-SECRET"); } catch { return false; } });
    same("Files of Ovis with a key in them", found, []);
  } },

  { name: "20c where nobody is signed in with Claude the first Collie is Codex, as nobody has chosen", claude: "signed out", codex: true, async walk(walk) {
    const { page, step } = walk;
    step("Collie is opened"); await openCollie(walk);
    step("it is told something"); await write(page, "안녕"); await see(words(page, "코덱스가 들은 말: 안녕"), "what Codex says", 40_000);
  } },

  { name: "22 what Collie did and what it noted stand as cards in its chat, also after the page is loaded anew and on a phone", async walk(walk) {
    const { page, step } = walk, did = main(page).getByRole("button", { name: /한 일$/ }), noted = main(page).getByRole("button", { name: /^기억에 적어 둠/ });
    const shot = async (name: string): Promise<void> => { if (SHOTS) { await Bun.sleep(700); await page.screenshot({ path: join(SHOTS, `22-${name}.png`) }); } };
    step("Collie is opened"); await openCollie(walk);
    step("it is to remember something"); await write(page, "우리 강아지 이름은 보리야. 기억해 줘 [note]"); await see(words(page, "강아지 이름과 병원 날짜를 적어 두었습니다."), "what claude says then");
    await see(did.filter({ has: page.locator("b", { hasText: /^폴더 보기$/ }) }).filter({ has: page.locator("small", { hasText: /^명령 1개$/ }) }), "the card of what it did, by its purpose, and counted below"); await see(noted.filter({ hasText: "우리 집 강아지 이름은 보리 · 다음 주 목요일 예방접종" }), "the card of what it noted"); await shot("pc");
    step("both are opened"); await noted.click(); await see(main(page).getByRole("listitem").filter({ hasText: /^다음 주 목요일 예방접종$/ }), "what was noted, line by line"); await did.click(); const ran = main(page).getByRole("button", { name: /^실행함/ }); await see(ran, "the steps of the card");
    const top = async (one: Locator): Promise<number> => (await one.boundingBox())!.y; same("The steps stand between their card and the note", await top(did) < await top(ran) && await top(ran) < await top(noted), true); await shot("open");
    step("the page is loaded anew, on a phone"); await page.setViewportSize({ width: 390, height: 844 }); await page.reload(); await see(noted, "the card of what it noted, again"); await shot("phone");
    step("it says something, and does nothing but note"); await write(page, "산책은 저녁 여덟 시야 [only]"); await see(words(page, "산책 시간을 적어 두었습니다."), "what claude says then");
    await page.reload(); await see(noted.filter({ hasText: "산책은 저녁 여덟 시" }), "the card of the second note"); await did.last().click(); await see(words(page, "먼저 적어 둘게요."), "what it had said on the way"); await see(noted.filter({ hasText: "산책은 저녁 여덟 시" }), "the note, still there beside that");
    step("it thinks, and does nothing but note, where somebody wants to see what it thinks"); await write(page, "비 오면 쉬자 [mull]"); await see(words(page, "비 오는 날도 적어 두었습니다."), "what claude says then");
    await page.evaluate(() => localStorage.setItem("ovis:settings", JSON.stringify({ ...JSON.parse(localStorage.getItem("ovis:settings") ?? "{}") as object, showThinking: true }))); await page.reload();
    await see(noted.filter({ hasText: "비 오는 날은 산책을 쉼" }), "the card of the third note"); await did.last().click();
    // what it changed comes below that a moment later, and moves it
    await see(main(page).getByText("- 비 오는 날은 산책을 쉼").last(), "what the step changed"); await main(page).locator("summary", { hasText: /^생각$/ }).click(); await see(words(page, "비 오는 날은 어떻게 할지 생각해 봅니다."), "what it had thought");
  } },

  { name: "11 the terminal it runs in is seen neither in Work nor in today's screens, also not for a moment", async walk(walk) {
    const { page, ovis, file, heard, step } = walk;
    step("a terminal of Work is there"); await ovis.terminal("가게");
    const [work, today] = [await page.context().newPage(), await page.context().newPage()];
    await Promise.all([work.goto(`${ovis.url}/`), today.goto(`${ovis.url}/`)]);
    step("today's screens are open"); await see(today.getByText("가게"), "the terminal of Work in today's screens", 30_000);
    await see(work.getByText("가게"), "the terminal of Work");
    const seen = [["Work", await watched(work, /Collie/)], ["Today's screens", await watched(today, /Collie/)]] as const;
    const none = async (when: string): Promise<void> => { for (const [where, seen_] of seen) { const lines = await seen_(); if (lines.length > 0) throw new Error(`${where} showed ${when}: ${lines.join(" | ")}`); } };
    step("Collie is opened"); await openCollie(walk);
    step("it starts"); await answersStill(walk, "안녕");
    await Bun.sleep(3_000); await none("its terminal");
    step("it asks"); await write(page, "build 폴더를 지워 줘 [die]"); await see(card(page), "the card");
    await Bun.sleep(3_000); await none("its question");
    file("die"); await until(() => heard().some(({ died }) => died), "claude has ended");
    step("it has ended"); await Bun.sleep(3_000); await none("its end");
    step("both still show what is there"); await see(today.getByText("가게"), "the terminal of Work in today's screens"); await see(work.getByText("가게"), "the terminal of Work");
  } },

  { name: "13 an answer whose program ends in the middle stays as far as it came, that it was cut off is said, and it goes on", async walk(walk) {
    const { page, ovis, heard, step } = walk, half = "첫 문장은 여기까지입니다.", says = words(page, "답이 여기서 끊겼어요");
    step("Collie is opened"); await openCollie(walk);
    step("claude is in the middle of an answer"); await write(page, "보리에게 인사해 줘 [half]");
    await until(() => heard().some(({ half }) => half), "claude has said the first half");
    process.kill(heard().find(({ half }) => half)!.pid, "SIGKILL");
    step("claude has ended"); await see(says, "that the answer was cut off");
    const stands = async (when: string): Promise<void> => same(`So often stand the first half and that it was cut off ${when}`, [await words(page, half).count(), await says.count()], [1, 1]);
    // words that are written no more go after three seconds, where no record has them
    await Bun.sleep(5_000); await stands("after a while");
    step("the next message"); await answersStill(walk, "이어서 말해 줘");
    await stands("above the next answer");
    same("So often stands what claude puts in the place of the rest", await words(page, "No response requested").count(), 0);
    await ovis.restart();
    step("Ovis was started again"); await openCollie(walk);
    await see(words(page, "들은 말은 이것입니다: 이어서 말해 줘"), "the answer from before the restart");
    await stands("after a restart");
  } },

  { name: "14 what only looks is not asked, and nothing is once that is chosen in the message box, also after a restart", async walk(walk) {
    const { page, ovis, heard, step } = walk, pill = (now: string): Locator => page.getByRole("button", { name: `콜리가 묻지 않고 하는 일: ${now}` });
    step("Collie is opened"); await openCollie(walk);
    await see(pill("중요할 때만"), "how much it asks");
    step("claude looks at a folder"); await write(page, "폴더를 봐 줘 [look]");
    await see(words(page, "폴더를 봤습니다."), "what claude says once it has looked");
    step("claude wants to delete"); await write(page, "build 폴더를 지워 줘 [ask]");
    await (await asked(walk, "rm -r build"))(NO);
    await see(words(page, "허락하지 않아 그대로 두었습니다."), "what claude says after No");
    step("nothing is to be asked"); await pill("중요할 때만").click();
    await page.getByRole("menuitem", { name: "묻지 않고 모두 실행" }).click();
    await see(pill("묻지 않기"), "that nothing is asked");
    step("claude wants to delete again"); await write(page, "그래도 지워 줘 [ask]");
    await see(words(page, "허락을 받아 지웠습니다."), "what claude says once it has deleted");
    same("What claude was answered", answers(heard()), ["ls -la /usr: allow", "rm -r build: deny", "rm -r build: allow"]);
    await ovis.restart();
    step("Ovis was started again"); await openCollie(walk);
    await see(pill("묻지 않기"), "that nothing is asked, after a restart");
  } },

  { name: "15 the switch turns the screen beside the list too, and back to what stood there; a phone's list alone", async walk({ page, ovis, step }) {
    const turns = (to: string): Promise<void> => page.getByRole("button", { name: to, exact: true }).click(), at = (): string => new URL(page.url()).pathname;
    step("a terminal of Work is there"); await ovis.terminal("가게");
    await page.goto(`${ovis.url}/`);
    await until(() => /\/pane\//.test(at()), "the terminal of Work stands beside the list");
    const work = at();
    step("the switch is turned to Collie"); await turns("콜리");
    await until(() => at().endsWith("/pane/collie"), "Collie's chat stands beside the list");
    await see(box(page), "Collie's message box");
    step("and back"); await turns("작업");
    await until(() => at() === work, "the terminal of Work stands there again");
    step("back by the browser"); await turns("콜리");
    await until(() => at().endsWith("/pane/collie"), "Collie's chat stands there once more");
    await page.goBack();
    await until(async () => at() === work && await page.getByRole("button", { name: "작업", exact: true }).getAttribute("aria-pressed") === "true", "Work stands on both sides");
    step("on a phone"); await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("about:blank"); await page.goto(`${ovis.url}/`);
    await until(() => /\/pane\//.test(at()), "the phone opens what was looked at last");
    step("the phone's list is opened"); await page.getByRole("link", { name: /^뒤로/ }).click();
    await until(() => at() === "/", "the phone shows its list");
    step("the phone's switch is turned"); await turns("콜리");
    await see(page.getByRole("link", { name: /콜리/ }), "Collie's row");
    same("The phone stays at its list", at(), "/");
  } },

  { name: "17 work is handed to another agent once somebody said yes, and what came of it is told once, also after a restart", async walk(walk) {
    const { page, ovis, heard, file, step } = walk, hired = () => heard().filter(({ hired }) => hired !== undefined), news = () => heard().filter(({ heard }) => heard?.startsWith("[Ovis "));
    step("Collie is opened"); await openCollie(walk);
    step("Collie wants to hand work on, and may not"); await write(page, "홈페이지를 맡겨 줘 [hand]");
    await see(card(page).getByText("다른 에이전트에게 이 일을 맡길까요?"), "what it asks, in words of a person");
    await (await asked(walk, "가게 홈페이지 초안을 두 개 만들어 줘"))(NO);
    await see(words(page, "맡기지 않았습니다."), "what claude says after No");
    same("Nobody was begun", hired().length, 0);
    step("Collie wants to hand work on, and may"); await write(page, "그래도 맡겨 줘 [hand]");
    await (await asked(walk, "가게 홈페이지 초안을 두 개 만들어 줘"))(YES);
    await see(words(page, /맡긴 결과는 이것입니다: 홈페이지 has begun/), "that it has begun", 40_000);
    const one = await until(() => hired()[0], "the other agent has its work");
    same("What it was told", one.hired, "가게 홈페이지 초안을 두 개 만들어 줘");
    same("Where it works", one.folder, join(ovis.home, "ovis-collie-work/홈페이지"));
    // by then the runtime knows its conversation, and a look has come after that
    step("the other agent is at work"); const hands = page.getByRole("region", { name: "맡긴 일" });
    await see(hands.getByRole("link", { name: /홈페이지.*일하는 중/ }), "the work and how it stands");
    if (SHOTS) for (const [size, width, height] of [["pc", 1280, 800], ["phone", 390, 844]] as const) { await page.setViewportSize({ width, height }); await Bun.sleep(500); await page.screenshot({ path: join(SHOTS, `17-works-${size}.png`) }); }
    await page.setViewportSize({ width: 390, height: 844 });
    await until(async () => { const [row, below] = await Promise.all([hands.boundingBox(), page.locator(".composer").last().boundingBox()]); return row && below && row.y + row.height <= below.y + 1; }, "on a phone the work stands clear of the message box");
    await page.setViewportSize({ width: 1280, height: 800 });
    await Bun.sleep(8_000);
    same("Nothing is told before it is done", news().length, 0);
    await ovis.restart();
    step("Ovis was started again, and the work is done"); file("work-done");
    await until(() => news().length > 0, "the news comes to Collie", 30_000);
    await openCollie(walk);
    await see(words(page, /들은 말은 이것입니다: \[Ovis [0-9a-f]{16}\] .홈페이지. is done/), "what Collie says to the news");
    await gone(hands, "the work that is done");
    await see(main(page).locator("details.told").filter({ hasText: "홈페이지" }).filter({ hasText: "초안 두 개를 만들었습니다." }), "what came of it, as a card and not as words of the person");
    if (!news()[0]!.heard!.includes("초안 두 개를 만들었습니다.")) throw new Error(`The last words of the other agent are not in the news: ${news()[0]!.heard}`);
    await ovis.restart();
    step("Ovis was started once more"); await openCollie(walk);
    await Bun.sleep(6_000);
    same("How often it was begun and told", [hired().length, news().length], [1, 1]);
  } },

  { name: "18 news of work goes into no other conversation, where the one that handed it on is lost", async walk(walk) {
    const { page, ovis, heard, file, step } = walk, records = join(ovis.home, ".claude/projects"), starts = () => heard().filter(({ args }) => args?.includes("-p")).length;
    step("Collie is opened"); await openCollie(walk);
    step("Collie hands work on"); await write(page, "홈페이지를 맡겨 줘 [hand]");
    await (await asked(walk, "가게 홈페이지 초안을 두 개 만들어 줘"))(YES);
    await see(words(page, /맡긴 결과는 이것입니다: 홈페이지 has begun/), "that it has begun", 40_000);
    step("Collie's claude ends, and its record is gone"); await write(page, "build 폴더를 지워 줘 [die]");
    await see(card(page), "the card");
    file("die");
    await until(() => heard().some(({ died }) => died), "claude has ended");
    const own = readdirSync(records).filter((name) => name.endsWith("-ovis-collie"));
    same("Folders of Collie's records", own.length, 1);
    rmSync(join(records, own[0]!), { recursive: true });
    const before = starts();
    step("the work is done"); file("work-done");
    await until(() => heard().some(({ lost }) => lost), "that the conversation is lost is found", 40_000);
    await until(() => starts() > before + 1, "a new one has begun", 30_000);
    await Bun.sleep(6_000);
    same("What the new conversation was told", heard().filter(({ heard }) => heard?.startsWith("[Ovis ")).length, 0);
    step("somebody goes on"); await answersStill(walk, "새 대화에서 인사해 줘");
  } },

  { name: "18b work whose runtime was started anew is told as gone, once, and given to nobody else there", async walk(walk) {
    const { page, ovis, heard, step } = walk, news = () => heard().filter(({ heard }) => heard?.startsWith("[Ovis "));
    step("Collie is opened"); await openCollie(walk);
    step("Collie hands work on"); await write(page, "홈페이지를 맡겨 줘 [hand]");
    await (await asked(walk, "가게 홈페이지 초안을 두 개 만들어 줘"))(YES);
    await see(words(page, /맡긴 결과는 이것입니다: 홈페이지 has begun/), "that it has begun", 40_000);
    await until(() => heard().some(({ hired }) => hired !== undefined), "the other agent has its work");
    await see(page.getByRole("region", { name: "맡긴 일" }).getByRole("link", { name: /홈페이지.*일하는 중/ }), "the work and how it stands");
    step("the runtime is started anew"); await ovis.runtimeAnew();
    await until(() => news().length > 0, "the news comes to Collie", 60_000);
    if (!news()[0]!.heard!.includes("is gone: the terminals of this PC were started anew")) throw new Error(`Another news: ${news()[0]!.heard}`);
    await gone(page.getByRole("region", { name: "맡긴 일" }), "the work that is gone");
    await Bun.sleep(8_000);
    same("How often it was begun and told", [heard().filter(({ hired }) => hired !== undefined).length, news().length], [1, 1]);
  } },

  // nothing of Collie's: here is the one real runtime that is started anew under a page
  { name: "19 a terminal that is open comes back by itself once its runtime was started anew, and an Enter from before asks first", env: { OVIS_COLLIE: "" }, async walk({ page, ovis, step }) {
    const ran = (): string[] => { try { return readFileSync(join(ovis.home, "ran"), "utf8").split("\n").filter(Boolean); } catch { return []; } };
    const type = async (what: string): Promise<void> => { await page.locator(".pane-terminal").click(); await page.keyboard.type(what); await page.keyboard.press("Enter"); };
    step("a terminal is opened");
    const { pane } = await (await fetch(`${ovis.url}/v1/layout`, { method: "POST", headers: { origin: ovis.url }, body: JSON.stringify({ do: "new_workspace", folder: join(ovis.home, "shop"), name: "가게" }) })).json() as { pane: string };
    await page.goto(`${ovis.url}/pane/${encodeURIComponent(pane)}/terminal`);
    await until(async () => /[$#]/.test(await page.locator("section.terminal").innerText()), "its prompt");
    await type("echo before $$ >> ~/ran");
    await until(() => ran().length === 1, "the first command has run");
    await page.evaluate("globalThis.same = true");
    step("the runtime is started anew");
    await ovis.runtimeAnew(runtime === "herdr" ? async () => {
      await see(page.getByText("herdr가 꺼져 있어요. PC에서 herdr를 시작하세요."), "that herdr is not running");
      await type("echo away >> ~/ran");
    } : async () => {});
    if (runtime === "herdr") {
      const now = page.getByRole("button", { name: "지금 입력", exact: true });
      await until(async () => await now.isVisible() || ran().length > 1, "the question about what was typed", 30_000);
      await Bun.sleep(3_000);
      same("What ran before somebody said so", ran().slice(1), []);
      await now.click();
      await until(() => ran().length > 1, "what was typed meanwhile runs");
    }
    step("somebody goes on");
    const had = ran().length;
    // the shell of before may take a last word while it ends: only another one is the new one
    await until(async () => { if (ran().length === had) await type("echo after $$ >> ~/ran"); await Bun.sleep(1_500); return ran().length > had; }, "a command runs in the terminal of now", 30_000);
    const [before, ...after] = ran().filter((line) => /^(?:before|after)/.test(line)).map((line) => line.split(" ")[1]);
    if (after.includes(before)) throw new Error("It is the shell of before: nothing was started anew");
    same("The shells it ran in since", new Set(after).size, 1);
    same("What ran while it was away", ran().filter((line) => line === "away").length, runtime === "herdr" ? 1 : 0);
    same("The page is the one of before", [await page.evaluate("globalThis.same"), new URL(page.url()).pathname], [true, `/pane/${encodeURIComponent(pane)}/terminal`]);
  } },

  { name: "20 many lines of any script that are pasted into a terminal arrive in its program byte for byte, with and without a mark around them", env: { OVIS_COLLIE: "" }, async walk({ page, ovis, step }) {
    step("a terminal is opened");
    const { pane } = await (await fetch(`${ovis.url}/v1/layout`, { method: "POST", headers: { origin: ovis.url }, body: JSON.stringify({ do: "new_workspace", folder: join(ovis.home, "shop"), name: "가게" }) })).json() as { pane: string };
    await page.goto(`${ovis.url}/pane/${encodeURIComponent(pane)}/terminal`);
    await until(async () => /[$#]/.test(await page.locator("section.terminal").innerText()), "its prompt");
    const text = Array.from({ length: 1_500 }, (_, n) => `${n} 한글과 日本語 \u{1f469}\u200d\u{1f4bb}\u{1f1f0}\u{1f1f7} e\u0301 العربية \t|${"가나다라".repeat(n % 9)}\n`).join("");
    for (const marks of [false, true]) {
      step(marks ? "it is pasted where the program asks for marks" : "it is pasted");
      const file = join(ovis.home, marks ? "with" : "without"), read = (): string => existsSync(file) ? readFileSync(file, "utf8") : "", wanted = marks ? `\x1b[200~${text}\x1b[201~\n` : text;
      await page.locator(".pane-terminal").click();
      // the program says by its own words that it reads, and by others than the one before, which may stand there yet
      await page.keyboard.type(`clear; stty -echo; ${marks ? "printf '\\033[?2004h'; " : ""}echo reads-$((${marks ? 50 : 40}+2)); cat > ${file}; stty echo; ${marks ? "printf '\\033[?2004l'; " : ""}echo ended-$((40+3))`);
      await page.keyboard.press("Enter");
      await see(page.locator("section.terminal").getByText(marks ? "reads-52" : "reads-42"), "that the program reads");
      await page.evaluate((text) => { const data = new DataTransfer(); data.setData("text/plain", text); document.activeElement!.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true })); }, text);
      if (marks) await page.keyboard.press("Enter");
      await until(() => read().length >= wanted.length, "all of it", 40_000).catch(() => {});
      const got = read();
      if (got === wanted) {
        await page.keyboard.press("Control+d");
        await see(page.locator("section.terminal").getByText("ended-43"), "that the program has ended");
        continue;
      }
      let at = 0;
      while (at < got.length && got[at] === wanted[at]) at++;
      throw new Error(`${got.length} for ${wanted.length} signs, another one from ${at} on: ${JSON.stringify(got.slice(Math.max(0, at - 20), at + 20))}`);
    }
  } },

  { name: "21 the keys that are held with Ctrl, Alt or Shift reach a real program as it asked for them", env: { OVIS_COLLIE: "" }, async walk({ page, ovis, step }) {
    step("a terminal is opened");
    const { pane } = await (await fetch(`${ovis.url}/v1/layout`, { method: "POST", headers: { origin: ovis.url }, body: JSON.stringify({ do: "new_workspace", folder: join(ovis.home, "shop"), name: "가게" }) })).json() as { pane: string };
    await page.goto(`${ovis.url}/pane/${encodeURIComponent(pane)}/terminal`);
    await until(async () => /[$#]/.test(await page.locator("section.terminal").innerText()), "its prompt");
    const always = [["Enter", "\r"], ["Shift+Enter", "\x1b\r"], ["Alt+Enter", "\x1b\r"], ["Control+Backspace", "\x17"], ["Shift+Tab", "\x1b[Z"]] as const;
    const plain = [["Control+Enter", "\r"], ["Alt+k", "\x1bk"], ["Alt+Shift+K", "\x1bK"]] as const;
    for (const [n, asks, ends, keys] of [
      [51, "", "", plain],
      // xterm's modifyOtherKeys, as Codex and vim ask for it
      [52, "\\033[>4;2m", "\\033[>4m", [["Control+Enter", "\x1b[27;5;13~"], ["Alt+k", "\x1b[27;3;107~"], ["Alt+Shift+K", "\x1b[27;4;75~"]]],
      // and the next one is not typed into as the one before asked for
      [53, "", "", plain],
    ] as const) {
      step(asks ? "they are pressed where a program asks for them in full" : n === 51 ? "they are pressed where it asks for nothing" : "they are pressed in the one after it");
      const file = join(ovis.home, `keys-${n}`), all = [...always, ...keys], wanted = all.map(([, bytes]) => `${bytes}|`).join(""), read = (): string => existsSync(file) ? readFileSync(file, "latin1") : "";
      await page.locator(".pane-terminal").click();
      await page.keyboard.type(`clear; stty raw -echo; printf '${asks}reads-%s' $((${n}+20)); dd bs=1 count=${wanted.length} of=${file} 2> /dev/null; printf '${ends}'; stty sane; echo; echo ended-$((${n}+20))`);
      await page.keyboard.press("Enter");
      await see(page.locator("section.terminal").getByText(`reads-${n + 20}`), "that the program reads");
      for (const [key] of all) { await page.keyboard.press(key); await page.keyboard.type("|"); }
      await until(() => read().length >= wanted.length, "all of them", 10_000).catch(() => {});
      // what it asked for is taken back by then, or the next command would be typed with it
      await see(page.locator("section.terminal").getByText(`ended-${n + 20}`), "that the program has ended");
      const said = (bytes: string): Record<string, string> => Object.fromEntries(bytes.split("|").slice(0, -1).map((one, at) => [all[at]?.[0] ?? `another one ${at}`, one]));
      same("What the program got", said(read()), said(wanted));
    }
  } },

  { name: "23 whoever reads further up while lines come is led to the newest one by the button", env: { OVIS_COLLIE: "" }, async walk({ page, ovis, step }) {
    const { pane } = await (await fetch(`${ovis.url}/v1/layout`, { method: "POST", headers: { origin: ovis.url }, body: JSON.stringify({ do: "new_workspace", folder: join(ovis.home, "shop"), name: "가게" }) })).json() as { pane: string };
    const go = join(ovis.home, "go"), came = join(ovis.home, "came"), canvas = page.locator("section.terminal .pane-canvas"), newest = page.getByRole("button", { name: "맨 아래로", exact: true });
    const shows = async (text: string): Promise<boolean> => (await canvas.locator(".ghostty-row").allTextContents()).some((row) => row.trim() === text);
    await page.goto(`${ovis.url}/pane/${encodeURIComponent(pane)}/terminal`);
    await until(async () => /[$#]/.test(await canvas.innerText()), "its prompt");
    await canvas.click();
    await page.keyboard.type(`seq 1 300; while [ ! -e ${go} ]; do sleep 0.1; done; seq 1001 1200; echo the-end; touch ${came}`);
    await page.keyboard.press("Enter");
    await until(() => shows("300"), "its lines");
    step("somebody turns the wheel up");
    await canvas.hover();
    await until(async () => { await page.mouse.wheel(0, -100); await Bun.sleep(100); return !await shows("300"); }, "that the newest line is out of sight");
    await see(newest, "the button");
    step("two hundred lines come, and the button is pressed");
    writeFileSync(go, "");
    await until(() => existsSync(came), "the lines");
    await newest.click();
    await until(() => shows("the-end"), "the newest line");
    await until(async () => await newest.count() === 0, "that the button has gone");
  } },

  { name: "24 what a program draws in one go is shown in one go, and never two halves of it", env: { OVIS_COLLIE: "" }, async walk({ page, ovis, step }) {
    const { pane } = await (await fetch(`${ovis.url}/v1/layout`, { method: "POST", headers: { origin: ovis.url }, body: JSON.stringify({ do: "new_workspace", folder: join(ovis.home, "shop"), name: "가게" }) })).json() as { pane: string };
    const canvas = page.locator("section.terminal .pane-canvas"), program = join(ovis.home, "draws");
    // each row is written by itself, and all of them between the marks of one update
    writeFileSync(program, `i=0
while [ $i -lt 120 ]; do i=$((i+1)); printf '\\033[?2026h\\033[H'; n=0
while [ $n -lt 12 ]; do n=$((n+1)); printf 'frame %s of it\\033[K\\r\\n' $i; done
printf '\\033[?2026l'; sleep 0.03; done
printf 'all drawn'; exec cat\n`);
    await page.addInitScript(() => { localStorage.setItem("ovis:renderer", JSON.stringify("dom")); });
    await page.goto(`${ovis.url}/pane/${encodeURIComponent(pane)}/terminal`);
    await until(async () => /[$#]/.test(await canvas.innerText()), "its prompt");
    await page.evaluate(() => {
      const seen = { looks: 0, frames: new Set<string>(), mixed: [] as string[] }, canvas = document.querySelector("section.terminal .pane-canvas")!;
      Object.assign(window, { seen });
      new MutationObserver(() => {
        const rows = [...canvas.querySelectorAll(".ghostty-row")].flatMap((row) => /^frame (\d+) of it/.exec(row.textContent!)?.[1] ?? []), frames = new Set(rows);
        if (frames.size === 0) return;
        seen.looks += 1;
        for (const frame of frames) seen.frames.add(frame);
        // also the first of them, over rows that were empty
        if (frames.size > 1 || rows.length !== 12) seen.mixed.push(`${[...frames].join("+")} in ${rows.length} rows`);
      }).observe(canvas, { subtree: true, childList: true, characterData: true });
    });
    step("it draws");
    await canvas.click();
    await page.keyboard.type(`clear; exec sh ${program}`);
    await page.keyboard.press("Enter");
    await until(async () => (await canvas.innerText()).includes("all drawn"), "its end");
    const { frames, mixed } = await page.evaluate(() => { const { frames, mixed } = (window as unknown as { seen: { frames: Set<string>; mixed: string[] } }).seen; return { frames: frames.size, mixed }; });
    if (frames < 20) throw new Error(`only ${frames} of 120 were looked at`);
    same("Those that were shown in halves", mixed.join(", "), "");
  } },

  // herdr alone gives a terminal another number as it goes to another workspace
  { name: "22 a terminal that somebody takes to another workspace in herdr itself keeps who looks at it and what they wrote", on: "herdr", env: { OVIS_COLLIE: "" }, async walk({ page, ovis, step }) {
    const made = async (name: string): Promise<string> => (await (await fetch(`${ovis.url}/v1/layout`, { method: "POST", headers: { origin: ovis.url }, body: JSON.stringify({ do: "new_workspace", folder: join(ovis.home, "shop"), name }) })).json() as { pane: string }).pane;
    const asks = (method: string, params: object): Promise<string> => new Promise((done, fail) => {
      let said = "";
      void Bun.connect({ unix: join(ovis.home, "run/herdr.sock"), socket: {
        open(socket) { socket.write(`${JSON.stringify({ id: "1", method, params })}\n`); },
        data(socket, part) { said += part.toString(); if (said.includes("\n")) { socket.end(); done(said); } },
        error(_, error) { fail(error); },
      } }).catch(fail);
    });
    step("a terminal is opened, with its line for words");
    const pane = await made("가게"), other = await made("둘째"), file = join(ovis.home, "ran"), ran = (): string[] => existsSync(file) ? readFileSync(file, "utf8").trim().split("\n") : [];
    await page.addInitScript(() => { localStorage.setItem("ovis:settings", JSON.stringify({ ...JSON.parse(localStorage.getItem("ovis:settings") ?? "{}") as object, terminalInputMode: "line" })); });
    await page.goto(`${ovis.url}/pane/${encodeURIComponent(pane)}/terminal`);
    const screen = page.locator("section.terminal"), line = page.getByRole("textbox", { name: "입력 줄" });
    await until(async () => /[$#]/.test(await screen.innerText()), "its prompt");
    await page.locator(".pane-terminal").click();
    await page.keyboard.type("echo first $$ >> ~/ran");
    await page.keyboard.press("Enter");
    await until(() => ran().length === 1, "its shell");
    step("half a command stands in it, and words in the line");
    await page.keyboard.type("echo half $$ >> ~/ran");
    await see(screen.getByText("echo half"), "the half command");
    await line.fill("echo line $$ >> ~/ran");
    step("herdr takes it to the other workspace");
    const moved = await asks("pane.move", { pane_id: pane, destination: { type: "new_tab", workspace_id: other.split(":")[0], label: null }, focus: false });
    const { pane_id: now, workspace_id: where } = (JSON.parse(moved) as { result?: { move_result: { pane: { pane_id: string; workspace_id: string } } } }).result?.move_result.pane ?? { pane_id: moved, workspace_id: "" };
    same("The workspace it is in", where, other.split(":")[0]);
    if (now === pane) throw new Error(`herdr gave it no other number than ${now}`);
    // the workspace that it leaves empty is closed, and the page has heard of it
    await until(async () => await page.getByText("가게", { exact: true }).count() === 0, "that the page knows");
    same("Where the page stands", new URL(page.url()).pathname, `/pane/${encodeURIComponent(pane)}/terminal`);
    same("What the line holds", await line.inputValue(), "echo line $$ >> ~/ran");
    step("both are sent");
    await page.locator(".pane-terminal").click();
    await page.keyboard.press("Enter");
    await until(() => ran().length > 1, "the half command runs");
    await line.press("Enter");
    await until(() => ran().length > 2, "the words of the line run");
    const shell = ran()[0]!.split(" ")[1];
    await page.reload();
    await until(async () => (await screen.innerText()).includes("echo line"), "it is there after a reload");
    same("What ran, and in which shell", ran(), ["first", "half", "line"].map((word) => `${word} ${shell}`));
    step("what is asked of herdr for it goes to it as well");
    const split = await fetch(`${ovis.url}/v1/layout`, { method: "POST", headers: { origin: ovis.url }, body: JSON.stringify({ do: "split", pane, to: "right" }) });
    if (!split.ok) throw new Error(`It was not split: ${split.status} ${await split.text()}`);
    await until(async () => await page.locator(".pane-canvas").count() === 2, "that it stands beside another one");
    const { panes } = (JSON.parse(await asks("session.snapshot", {})) as { result: { snapshot: { panes: { pane_id: string; tab_id: string }[] } } }).result.snapshot;
    const tab = panes.find(({ pane_id }) => pane_id === now)?.tab_id;
    same("The terminals in its tab, and all of them", [panes.filter(({ tab_id }) => tab_id === tab).length, panes.length], [2, 3]);
  } },

  { name: "12 without OVIS_COLLIE there is nothing of it", env: { OVIS_COLLIE: "" }, async walk({ page, ovis, heard, step }) {
    step("a terminal of Work is there"); await ovis.terminal("가게");
    const loaded: string[] = [];
    page.on("request", (request) => loaded.push(new URL(request.url()).pathname));
    await page.goto(`${ovis.url}/`);
    await see(page.getByText("가게"), "the terminal of Work");
    await Bun.sleep(3_000);
    same("So often stands 콜리 on the screen", await page.getByText("콜리").count(), 0);
    same("What was loaded for it", loaded.filter((path) => /collie/i.test(path)), []);
    same("What the server answers of it", (await fetch(`${ovis.url}/v1/panes/collie/chat`)).status, 404);
    same("Its folders are there", ["ovis/collie", "ovis-collie"].filter((folder) => existsSync(join(ovis.home, folder))), []);
    // Ovis asks any claude for its version
    same("So often claude was started to talk", heard().filter(({ args }) => args?.includes("--input-format")).length, 0);
  } },
];

const only = process.env["OVIS_WAYS_BROWSER"], runtime = (process.env["OVIS_WAYS_RUNTIME"] ?? "herdr") as RuntimeName, picked = process.argv.slice(2);
if (!["chromium", "webkit", undefined].includes(only)) throw new Error("OVIS_WAYS_BROWSER is chromium, webkit, or both without it");
const without = process.env["OVIS_WAYS_COLLIE"] === "off";
if (!["index.html", "next/index.html"].every((page) => existsSync(join(import.meta.dir, "../../../dist", page)))) throw new Error("Build the client first: bun run build");
const programs = programOf("claude", join(import.meta.dir, "collie.claude.ts")), both = programOf("codex", join(import.meta.dir, "collie.codex.ts"), programOf("claude", join(import.meta.dir, "collie.claude.ts"))), LIMIT_MS = 120_000, SHOTS = process.env["OVIS_WAYS_SHOTS"];

async function walk(browser: Browser, way: Way): Promise<string[]> {
  // where Collie looks beside the home, which is a new one
  const other = way.claude === "missing" && Bun.which("claude", { PATH: "/usr/local/bin:/usr/bin:/bin:/opt/homebrew/bin" });
  if (other) throw new Error(`This PC has a claude for everybody, ${other}: it is never missing here`);
  const ovis = await startOvis(runtime, way.claude === "missing" ? null : way.codex ? both : programs, way.env);
  try { return await walkIn(ovis, browser, way); } finally { await ovis.end(); }
}
/** WebKit alone says this of a page that is left while it asks its cache for something, also where the page has caught that. */
const LEFT = "Cache API operation failed: Context is stopped";
async function walkIn(ovis: Ovis, browser: Browser, way: Way): Promise<string[]> {
  const faults: string[] = [], context = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: "ko-KR", colorScheme: "dark" });
  const heard = (): Heard[] => { try { return readFileSync(join(ovis.home, "stand-in.jsonl"), "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as Heard); } catch { return []; } };
  const file = (name: string): void => writeFileSync(join(ovis.home, name), "");
  let now = "it is opened";
  try {
    if (way.claude === "signed out") file("signed-out");
    context.setDefaultTimeout(10_000);
    const page = await context.newPage();
    page.on("pageerror", (error) => { if (!/access control checks|ResizeObserver loop/.test(error.message) && !(browser.browserType().name() === "webkit" && String(error) === LEFT)) faults.push(`On the page: ${error}`); });
    const walked = way.walk({ page, ovis, heard, file, wrong: (fault) => faults.push(`${now}: ${fault}`), step: (name) => { now = name; } });
    await Promise.race([walked, Bun.sleep(LIMIT_MS).then(() => { throw new Error(`Took more than ${LIMIT_MS / 1000} s`); })]).catch(async (error: unknown) => {
      faults.push(`${now}: ${error instanceof Error ? error.message.split("\n")[0] : String(error)}`);
      const shown = await page.locator("body").innerText().catch(() => ""), typed = await box(page).inputValue({ timeout: 500 }).catch(() => null), last = heard().slice(-4).map(({ args, ...what }) => JSON.stringify({ ...what, at: undefined, ...args && { started: args.join(" ").slice(-60) } }).slice(0, 160));
      faults.push(`  on the screen, ${new URL(page.url()).pathname}: ${shown.replace(/\s*\n\s*/g, " | ").slice(0, 600)}`, `  in the message box: ${typed === null ? "there is none" : JSON.stringify(typed.slice(0, 60))}`, `  claude: ${last.join(" ") || "was never started"}`);
    });
  } finally {
    if (SHOTS) await Promise.all(context.pages().map((page) => page.screenshot({ path: join(SHOTS, `${way.name.split(" ")[0]}-${browser.browserType().name()}.png`) }).catch(() => {})));
    await context.close();
  }
  return faults;
}

let failed = 0, walked = 0;
await Promise.all(([["chromium", chromium], ["webkit", webkit]] as const).filter(([name]) => (only ?? name) === name).map(async ([engine, type]) => {
  const browser = await type.launch(engine === "chromium" && process.env["CHROME_PATH"] ? { executablePath: process.env["CHROME_PATH"] } : {});
  const queue = WAYS.filter(({ name, on = runtime, env }) => on === runtime && (!without || env?.["OVIS_COLLIE"] === "") && picked.every((word) => name.includes(word)));
  await Promise.all(Array.from({ length: Math.min(5, Math.ceil(availableParallelism() / 4)) }, async () => {
    for (let way = queue.shift(); way; way = queue.shift()) {
      const start = performance.now(), faults = await walk(browser, way).catch((error: unknown) => [String(error)]);
      walked += 1;
      if (faults.length > 0) failed += 1;
      console.log(`${faults.length > 0 ? "FAIL" : "ok  "} ${engine.padEnd(8)} ${way.name} (${((performance.now() - start) / 1000).toFixed(1)} s)${faults.map((fault) => `\n       ${fault}`).join("")}`);
    }
  }));
  await browser.close();
}));
for (const folder of [programs, both]) rmSync(folder, { recursive: true, force: true });
console.log(`${walked} walked with ${runtime}, ${failed} failed`);
process.exit(failed > 0 || walked === 0 ? 1 : 0);
