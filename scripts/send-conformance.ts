/**
 * Send conformance: Chat sends generated messages to the real Claude Code, Codex, Pi and OpenCode CLIs in the isolated
 * test herdr session, through the message box of the new screens (apps/web/client) and the PC's real send path (/v1), at
 * desktop and phone widths and into a 40-column pane. Every send must end in one of two outcomes:
 *
 * - sent: the agent's own transcript records the text once, as it records the same text pasted into its terminal
 *   (the control), and its box is empty. A terminal control closes a final
 *   @file suggestion with a space so Enter submits the text;
 * - not sent: no transcript record, the chat says so and gives the text back into the message box, and the agent's box
 *   shows what it showed before the send.
 *
 * Anything else fails: text left in the box with no Enter, a duplicate, or changed text. Over somebody's draft the chat
 * says whose words stand there, and "Clear it and send" puts the message in their place. Only behind a space that the
 * terminal does not show may the PC say that it does not know: then nothing was sent, and the text stands in the box. The agents answer from a local
 * model stub (send-conformance/model-stub.ts), so a run spends no tokens and needs no login.
 *
 *   bun run build && OVIS_TEST_CLIENT_DIR=dist bun scripts/send-conformance.ts
 *
 * SEND_CONFORMANCE_AGENTS (comma-separated: claude,codex,pi,opencode), SEND_CONFORMANCE_WIDTHS (desktop,phone,narrow)
 * and SEND_CONFORMANCE_CASES (a substring of case names) narrow a run; a name none of them knows, or a filter that
 * leaves no case, fails the run. Results go to SEND_CONFORMANCE_OUT, else UI_EVIDENCE_DIR, else a new folder under
 * $TMPDIR/ovis-send-conformance, as send-conformance.json.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Locator, Page } from "playwright-core";
import { agentPrompt, layoutSetSplitRatio, paneRead, paneSendKeys, paneSendText, paneSplit, sessionSnapshot, workspaceClose, workspaceCreate } from "../apps/host/herdr/client.ts";
import { ensureBuiltClient } from "./built-client.ts";
import { withLiveBrowser } from "./live-browser-harness.ts";
import { isAgentAtRest, isAgentBusy } from "../packages/protocol/agent-status.ts";
import { AGENT_KINDS, agentProfile, type AgentKind, type AgentProfile } from "./send-conformance/agents.ts";
import { DRAFT_TEXT, NARROW_CASE_NAMES, STATE_CASES, textCases, type SendCase } from "./send-conformance/cases.ts";
import { startModelStub, type ModelStub } from "./send-conformance/model-stub.ts";
import { boxText } from "./send-conformance/screen.ts";

type Width = "desktop" | "phone" | "narrow";
type Outcome = "sent" | "not sent" | "fail";

interface CaseResult {
  agent: AgentKind;
  width: Width;
  case: string;
  state: SendCase["state"];
  outcome: Outcome;
  expected?: string | null;
  recorded: string[];
  composer: string;
  note: string | null;
  /** What the PC said became of this case's sends: each receipt's result, and why. */
  host: string[];
  boxBefore: string | null;
  boxAfter: string | null;
  problems: string[];
  ms: number;
}

const list = <T extends string>(name: string, all: readonly T[]): T[] => {
  const value = process.env[name];
  if (!value) return [...all];
  const items = value.split(",").map((item) => item.trim()).filter((item) => item !== "");
  const unknown = items.filter((item) => !(all as readonly string[]).includes(item));
  if (unknown.length > 0 || items.length === 0) throw new Error(`${name} names ${JSON.stringify(unknown)}; it takes ${all.join(", ")}`);
  return items as T[];
};
const agents = list("SEND_CONFORMANCE_AGENTS", AGENT_KINDS);
const widths = list<Width>("SEND_CONFORMANCE_WIDTHS", ["desktop", "phone", "narrow"]);
const caseFilter = process.env["SEND_CONFORMANCE_CASES"] ?? "";

const sleep = (ms: number) => Bun.sleep(ms);
async function until(check: () => Promise<boolean>, label: string, timeoutMs = 30_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`Timed out: ${label}`);
    await sleep(100);
  }
}

function versionOf(command: string): string {
  const result = Bun.spawnSync(["bash", "-c", `${command} --version`], { stdout: "pipe", stderr: "pipe" });
  return (result.stdout.toString() || result.stderr.toString()).trim().split("\n")[0] ?? "unknown";
}

/** An agent CLI running in a pane of its own workspace in the test session. */
class AgentPane {
  pane = "";
  private workspace = "";
  constructor(readonly profile: AgentProfile, private readonly cwd: string, private readonly narrow: boolean) {}

  get kind(): AgentKind { return this.profile.kind; }

  async start(): Promise<void> {
    const created = await workspaceCreate({ cwd: this.cwd, label: `send-conformance-${this.kind}${this.narrow ? "-narrow" : ""}` });
    this.workspace = created.workspace.workspace_id;
    this.pane = created.root_pane.pane_id;
    if (this.narrow) this.pane = await this.narrowPane(created.tab.tab_id, created.root_pane.pane_id);
    await until(async () => /\$\s*$/u.test((await this.plain()).trimEnd()), `${this.kind} shell prompt`);
    await paneSendText(this.pane, `${this.profile.command}\n`);
    await until(async () => {
      const answer = this.profile.startupAnswer(await this.plain());
      if (answer) await paneSendKeys(this.pane, answer);
      return await this.ready();
    }, `${this.kind} ready`, 60_000).catch(async (error: unknown) => { throw new Error(`${String(error)}; herdr reports ${await this.status()} over ${JSON.stringify((await this.plain()).trimEnd())}`); });
  }

  /** A pane split off the right of the tab's only pane, then sized to 40 columns. */
  private async narrowPane(tabId: string, rootPane: string): Promise<string> {
    const split = await paneSplit(rootPane, "right", false);
    const width = async () => (await sessionSnapshot()).layouts.find((layout) => layout.tab_id === tabId)?.panes.find((pane) => pane.pane_id === split.pane_id)?.rect.width ?? 0;
    const total = (await sessionSnapshot()).layouts.find((layout) => layout.tab_id === tabId)?.panes.reduce((sum, pane) => sum + pane.rect.width, 0) ?? 120;
    await layoutSetSplitRatio(tabId, [], 1 - 41 / total);
    await until(async () => Math.abs((await width()) - 40) <= 1, `a 40-column pane (it is ${await width()})`);
    return split.pane_id;
  }

  async stop(): Promise<void> {
    if (this.workspace) await workspaceClose(this.workspace).catch(() => undefined);
    this.workspace = "";
  }

  async restart(): Promise<void> {
    await this.stop();
    await this.start();
  }

  plain = async (): Promise<string> => (await paneRead({ paneId: this.pane, source: "visible", format: "text" })).text;
  ansi = async (): Promise<string> => (await paneRead({ paneId: this.pane, source: "visible", format: "ansi" })).text;
  box = async (): Promise<string | null> => boxText(this.kind, await this.ansi());

  async status(): Promise<string> {
    return (await sessionSnapshot()).panes.find((pane) => pane.pane_id === this.pane)?.agent_status ?? "gone";
  }

  /** Before a viewer attaches the terminal can still have the old tab's
   * 120-column screen, including rows drawn before the split. */
  async columns(): Promise<number> {
    const visible = paneColumns(await this.plain());
    if (!this.narrow) return visible;
    const split = (await sessionSnapshot()).layouts.flatMap(layout => layout.panes).find(pane => pane.pane_id === this.pane);
    if (!split || Math.abs(split.rect.width - 40) > 1) throw new Error("The narrow pane lost its 40-column layout");
    return split.rect.width;
  }

  /** Idle or done, with its input box showing and empty. */
  async ready(): Promise<boolean> {
    const status = await this.status();
    return isAgentAtRest(status) && (await this.box()) === "";
  }

  /** The box emptied as a user would, or the agent started again when that does not work. */
  async reset(stub: ModelStub): Promise<void> {
    stub.release();
    await stub.setMode("reply");
    for (let attempt = 0; attempt < 3 && !(await this.ready()); attempt++) {
      const status = await this.status();
      if (isAgentBusy(status)) await paneSendKeys(this.pane, ["Escape"]);
      else if ((await this.box()) !== "") await paneSendKeys(this.pane, ["ctrl+c"]);
      await until(() => this.ready(), `${this.kind} ready again`, 5_000).catch(() => undefined);
    }
    if (!(await this.ready())) await this.restart();
  }

  /** What the agent records for `text` pasted straight into its terminal and submitted with Enter. */
  async control(text: string, stub: ModelStub): Promise<string | null> {
    await this.reset(stub);
    const before = this.profile.userMessages().length;
    // On OpenCode, Enter over an open @file menu accepts the suggestion.
    // Close it exactly as a person would before submitting a control. Chat
    // still receives the unmodified test text and must close its own menu.
    const paste = /(?:^|\s)@\S+$/u.test(text) ? text + " " : text;
    await paneSendText(this.pane, `\u001b[200~${paste}\u001b[201~`);
    // A folded paste can show a placeholder instead of the original text.
    await until(async () => Boolean(await this.box()), `${this.kind} shows the control paste`, 5_000);
    await paneSendKeys(this.pane, ["Enter"]);
    try {
      await until(async () => this.profile.userMessages().length > before, `${this.kind} control record`, 15_000);
    } catch (error) {
      // A trailing backslash may continue the line in the terminal. Require a
      // visible continuation and clear it before the actual send.
      if (!text.endsWith("\\") || !await this.box()) throw error;
      await this.reset(stub);
      if (this.profile.userMessages().length === before) return null;
    }
    await until(() => this.ready(), `${this.kind} idle after the control`, 15_000);
    const recorded = this.profile.userMessages().slice(before);
    if (recorded.length !== 1) throw new Error(`${this.kind} recorded ${recorded.length} messages for one control paste: ${JSON.stringify(recorded.map((one) => one.slice(0, 80)))}`);
    return recorded[0]!;
  }
}

/** What the PC answers to each message of the page, as `delivered`, `unclear` or `refused: draft`. */
const hostAnswers: string[] = [];
function watchHostAnswers(page: Page): void {
  page.on("response", (response) => {
    if (response.request().method() !== "POST" || !/\/v1\/panes\/[^/]+\/message$/u.test(new URL(response.url()).pathname)) return;
    void response.json().then((answer: { result?: string; why?: string; error?: { code: string } }) => {
      const said = [answer.result ?? `status ${response.status()}`, answer.why ?? answer.error?.code].filter(Boolean).join(": ");
      if (process.env["SEND_CONFORMANCE_FRAMES"]) console.log(`ANSWER ${said}`);
      hostAnswers.push(said);
    }, () => { /* the page went on before the answer was read; the page asks again */ });
  });
}

/** The pane's message box and its Send button, and what the chat says of messages that did not go. */
function composerOf(page: Page) {
  const composer = page.locator(".composer").filter({ visible: true }), box: Locator = composer.locator("textarea"), rows = page.locator(".mine").filter({ visible: true });
  return {
    box,
    send: composer.getByRole("button", { name: "Send", exact: true }),
    action: (name: string) => rows.last().getByRole("button", { name, exact: true }),
    asText: composer.getByRole("button", { name: "Paste as text: pasted-text.txt", exact: true }),
    /** Nothing is written or attached, and nothing is said of an earlier message. */
    async clear(): Promise<void> {
      for (const button of [rows.getByRole("button", { name: "Dismiss", exact: true }), composer.getByRole("button", { name: /^Remove /u })]) while (await button.count() > 0) await button.first().click();
      await box.fill("");
    },
    async note(): Promise<string | null> {
      const texts = [...await composer.getByRole("alert").allTextContents(), ...await rows.locator("p[role=status].text-blocked").allTextContents()].filter((text) => text !== "");
      return texts.length > 0 ? texts.join(" | ") : null;
    },
  };
}

async function prepare(agent: AgentPane, item: SendCase, stub: ModelStub): Promise<void> {
  await agent.reset(stub);
  if (item.state === "draft") {
    await paneSendText(agent.pane, DRAFT_TEXT);
    await until(async () => (await agent.box()) === DRAFT_TEXT, "the draft shows in the box", 5_000);
  } else if (item.state === "busy") {
    await stub.setMode("hold");
    await agentPrompt(agent.pane, "start a long turn");
    await until(async () => (await agent.status()) === "working", `${agent.kind} working`, 15_000);
  } else if (item.state === "approval") {
    await stub.setMode("tool");
    await agentPrompt(agent.pane, "run the probe command");
    await until(async () => (await agent.status()) === "blocked", `${agent.kind} at its approval dialog`, 20_000)
      .catch(async (error: unknown) => { throw new Error(`${String(error)}; herdr reports ${await agent.status()} over ${JSON.stringify((await agent.plain()).trimEnd().split("\n").slice(-14).join("\n"))}`); });
    await stub.setMode("reply");
  } else if (item.state === "unseen-space") {
    // herdr trims trailing spaces. Check the space before a visible character, then erase just the character.
    await paneSendText(agent.pane, " x");
    await until(async () => (await agent.box())?.replaceAll("\u00a0", " ") === " x", "Claude draws the space before x", 5_000);
    await paneSendText(agent.pane, "\u007f");
    await until(async () => (await agent.box()) === "", "Claude removes x", 5_000);
  } else if (item.state === "after-reply") {
    const before = agent.profile.userMessages().length;
    await agentPrompt(agent.pane, "say ok");
    await until(async () => agent.profile.userMessages().slice(before).some(message => message.trimEnd() === "say ok")
      && await agent.ready(), `${agent.kind} idle after a reply`, 15_000);
  }
}

/** Types the message as a person would find it in the box, or pastes it, which makes a file of a long text. */
async function fillCase(composer: ReturnType<typeof composerOf>, item: SendCase): Promise<void> {
  if (!item.pasted) {
    await composer.box.fill(item.text);
    if (await composer.box.inputValue() !== item.text) throw new Error("The message box changed the generated message");
    return;
  }
  await composer.box.fill("");
  await composer.box.evaluate((box, text) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/plain", text);
    box.dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }));
  }, item.text);
  await composer.box.page().getByRole("button", { name: "Remove pasted-text.txt", exact: true }).waitFor();
  if (item.pasted === "file") return;
  await composer.asText.click();
  await until(async () => (await composer.box.inputValue()) === item.text, "the pasted text stands in the box", 5_000);
}

/** A message that is only the file its paste became: its path as the agent has it, whose content is what was pasted. With anything beside it, it is the message itself. */
function fileText(message: string): string {
  const path = /^@?(["']?)(\/\S+\.txt)\1\s*$/u.exec(message)?.[2];
  return path === undefined ? message : readFileSync(path, "utf8");
}

async function runCase(page: Page, agent: AgentPane, width: Width, item: SendCase, controls: Map<string, string | null>, stub: ModelStub): Promise<CaseResult> {
  const started = Date.now();
  const composer = composerOf(page);
  const problems: string[] = [];
  // plain words that were pasted into Chat are recorded as they are, and need no control
  const first = controls.size === 0;
  if (!item.pasted && !controls.has(item.text)) controls.set(item.text, await agent.control(item.text, stub));
  await agent.reset(stub);
  // The first control makes the session on OpenCode, and a reset can start the test CLI anew in another pane.
  if (first || !decodeURIComponent(page.url()).endsWith(`/pane/${agent.pane}`)) await showPane(page, agent.pane);
  const asks = async (): Promise<boolean> => !(await composer.box.getAttribute("aria-label"))?.startsWith("Message ");
  // what is written while the chat still shows an earlier question belongs to that
  await until(async () => !await asks(), "the chat shows no question", 15_000);
  await composer.clear();
  await fillCase(composer, item);
  const paneShown = agent.pane;
  await prepare(agent, item, stub);
  if (agent.pane !== paneShown) {
    // a reset can start the test CLI anew, in another pane
    await showPane(page, agent.pane);
    await fillCase(composer, item);
  }
  // A trailing backslash can continue a line. Then the original text is the control.
  const expected = item.pasted ? item.text : controls.get(item.text) ?? item.text;
  // the box takes the answer from the moment its question is there
  if (item.state === "approval") await until(asks, "the chat shows the question", 15_000);
  if (item.state === "after-reply") await until(async () => await page.getByRole("button", { name: "Stop", exact: true }).filter({ visible: true }).count() === 0, "the chat shows the end of the turn", 15_000);
  /** Since when the chat has shown what the press is for. */
  const shown = Date.now();
  hostAnswers.length = 0;
  const before = agent.profile.userMessages().length;
  const boxBefore = await agent.box();
  const screenBefore = await agent.plain();
  const noteBefore = await composer.note();

  // For a second after a question came, or a turn ended, a press is taken for one that was meant for what stood there before (TWICE_MS in apps/web/client/composer.tsx)
  while ((item.state === "approval" || item.state === "after-reply") && Date.now() - shown < 1_100) await sleep(50);
  await composer.send.click();
  const settled = async (): Promise<boolean> => hostAnswers.length > 0 || (await composer.note()) !== noteBefore;
  // the box is empty at once: what became of the message the PC answers, or the box says why it sent none
  await until(settled, "the send settles", 30_000)
    .catch(async () => problems.push(`the send did not settle in 30 s: the box is ${JSON.stringify(await composer.box.getAttribute("aria-label"))} and holds ${JSON.stringify(await composer.box.inputValue())}, Send is ${await composer.send.isEnabled() ? "on" : "off"}`));
  if (item.state === "draft") await clearAndSend(agent, composer, problems);
  if (item.state === "busy") {
    stub.release();
    await stub.setMode("reply");
  }
  const recordedSinceSend = () => agent.profile.userMessages().slice(before)
    .filter((message) => item.state !== "busy" || message !== "start a long turn");
  if (hostAnswers.at(-1) === "delivered") {
    await until(async () => recordedSinceSend().length > 0, "the transcript records the send", 20_000).catch(() => undefined);
  }
  await until(async () => (await agent.status()) !== "working", "the agent finishes its turn", 20_000).catch(() => undefined);
  // A refusal can race a late write. Observe the transcript for a second delivery too.
  const count = recordedSinceSend().length;
  const deadline = Date.now() + 2500;
  while (Date.now() < deadline && recordedSinceSend().length === count) await sleep(100);

  const recorded = recordedSinceSend();
  const note = await composer.note();
  if (hostAnswers.at(-1)?.startsWith("refused")) await composer.action("Edit").click({ timeout: 5_000 }).catch(() => problems.push("the chat offers no way to have the message back"));
  const composerAfter = await composer.box.inputValue(), unsure = hostAnswers.at(-1) === "unclear";
  const boxAfter = await agent.box();
  let outcome: Outcome;
  if (recorded.length === 0) {
    outcome = "not sent";
    // an idle agent with an empty box, or one showing only its own suggestion, takes any text
    if (item.state === "idle" || item.state === "after-reply") problems.push(`an idle agent refused the send: ${note ?? "no note"}`);
    if (unsure) {
      if (item.state !== "unseen-space") problems.push("the PC does not know what became of it");
      if (!boxAfter?.includes(item.text)) problems.push(`the box holds ${JSON.stringify(boxAfter)}, where the text was typed`);
    } else if (item.pasted !== "file" && composerAfter !== item.text) problems.push(`the message box holds ${JSON.stringify(composerAfter)}, not the text`);
    if (item.state === "approval" ? (await agent.plain()) !== screenBefore && (await agent.status()) !== "blocked" : !unsure && boxAfter !== boxBefore) {
      problems.push(`the box changed from ${JSON.stringify(boxBefore)} to ${JSON.stringify(boxAfter)}`);
    }
    if (note === null) problems.push("no note says why it was not sent");
  } else {
    outcome = "sent";
    if (recorded.length > 1) problems.push(`recorded ${recorded.length} times`);
    if (hostAnswers.at(-1) !== "delivered") problems.push(`it was sent, and the PC said ${hostAnswers.at(-1) ?? "nothing"}`);
    // Whitespace that ends a message says nothing: Ovis drops it and adds a space that closes an agent's @ popup
    // (packages/api/talk.ts), and Claude, Codex and Pi drop it from a paste themselves.
    const said = item.pasted === "file" ? fileText(recorded[0]!) : item.state === "unseen-space" ? recorded[0]!.replace(/^[ \u00a0]/u, "") : recorded[0]!;
    if (said.trimEnd() !== expected.trimEnd()) problems.push(`recorded ${JSON.stringify(recorded[0])}, where a paste records ${JSON.stringify(expected)}`);
    if (boxAfter !== "") problems.push(`the box still holds ${JSON.stringify(boxAfter)}`);
    if (composerAfter !== "") problems.push(`the composer still holds ${JSON.stringify(composerAfter)}`);
  }
  if (problems.length > 0) outcome = "fail";
  return { agent: agent.kind, width, case: item.name, state: item.state, outcome, expected, recorded, composer: composerAfter, note, host: [...hostAnswers], boxBefore, boxAfter, problems, ms: Date.now() - started };
}

/** Over somebody's draft nothing was typed, and the chat shows their words; "Clear it and send" puts the message in their place. */
async function clearAndSend(agent: AgentPane, composer: ReturnType<typeof composerOf>, problems: string[]): Promise<void> {
  const note = await composer.note(), held = await agent.box();
  if (hostAnswers[0] !== "refused: draft") return void problems.push(`over a draft the PC said ${hostAnswers[0] ?? "nothing"}`);
  if (held !== DRAFT_TEXT) problems.push(`the refused send changed the draft to ${JSON.stringify(held)}`);
  if (agent.kind !== "opencode" && !note?.includes(DRAFT_TEXT)) problems.push(`the chat does not show the draft: ${note ?? "no note"}`);
  // Ovis cannot take words out of OpenCode's line: there the chat offers to try again, and the message counts as not sent
  if (agent.kind === "opencode") return;
  await composer.action("Clear it and send").click();
  await until(async () => hostAnswers.length > 1, "Clear it and send answered", 15_000).catch(() => problems.push("Clear it and send got no answer"));
  if (hostAnswers.length > 1 && hostAnswers.at(-1) !== "delivered") problems.push(`Clear it and send: the PC said ${hostAnswers.at(-1)}`);
}

let origin = "";
const chatOf = (pane: string): string => `${origin}/pane/${encodeURIComponent(pane)}`;
async function showPane(page: Page, pane: string): Promise<void> {
  await page.goto(chatOf(pane));
  await composerOf(page).box.waitFor();
}

/** The pane's width in columns, from the widest row on its screen. */
const paneColumns = (screen: string): number => Math.max(...screen.split("\n").map((row) => row.trimEnd().length));

const results: CaseResult[] = [];
const versions: Record<string, string> = {};
let outDir = "";

await withLiveBrowser({ tempPrefix: "ovis-send-conformance-", ensureClient: () => ensureBuiltClient("send-conformance"), args: ["--no-sandbox", "--accept-lang=en-US"] }, async (live) => {
  const { root } = live;
  origin = live.origin;
  // never the run's own temporary folder, which the harness deletes before the path is printed
  outDir = process.env["SEND_CONFORMANCE_OUT"] || process.env["UI_EVIDENCE_DIR"]
    || join(tmpdir(), "ovis-send-conformance", new Date().toISOString().replace(/[:.]/g, "-"));
  const homes = mkdtempSync(join(tmpdir(), "sc-"));
  mkdirSync(outDir, { recursive: true });
  const stub = startModelStub(join(outDir, "model-stub.log"));
  try {
    for (const kind of agents) {
      versions[kind] = versionOf(kind);
      for (const width of widths) {
        const cwd = join(root, `${kind}-${width}`);
        mkdirSync(cwd, { recursive: true });
        writeFileSync(join(cwd, "README.md"), "# send conformance\n");
        // short: Pi's extension opens a socket in its agent directory, and refuses a path over 100 bytes
        const home = join(homes, `${kind}-${width[0]}`);
        const agent = new AgentPane(agentProfile(kind, home, cwd, stub.url), cwd, width === "narrow");
        try {
          await agent.start();
          const controls = new Map<string, string | null>();
          const phone = width === "phone";
          await live.openPage({
            viewport: phone ? { width: 390, height: 844 } : { width: 1280, height: 800 },
            contextOptions: { isMobile: phone, hasTouch: phone },
            language: "en",
            preserveSettings: true,
            timeoutMs: 15_000,
            url: chatOf(agent.pane),
            beforeGoto: async (page) => { watchHostAnswers(page); },
          }, async ({ page }) => {
            await composerOf(page).box.waitFor();
            const columns = await agent.columns();
            const cases = [...textCases(columns), ...STATE_CASES]
              .filter((item) => width !== "narrow" || NARROW_CASE_NAMES.has(item.name))
              .filter((item) => item.name.includes(caseFilter))
              .filter((item) => item.state !== "approval" || agent.profile.asksApproval)
              .filter((item) => item.state !== "unseen-space" || (kind === "claude" && width !== "narrow"));
            console.log(`Testing ${kind} at ${width} (${columns} columns, ${cases.length} cases)`);
            for (const item of cases) {
              const paneBefore = agent.pane;
              let result: CaseResult;
              try {
                result = await runCase(page, agent, width, item, controls, stub);
              } catch (error) {
                result = { agent: kind, width, case: item.name, state: item.state, outcome: "fail", recorded: [], composer: "", note: null, host: [...hostAnswers], boxBefore: null, boxAfter: null, problems: [String(error)], ms: 0 };
              }
              results.push(result);
              console.log(`${result.outcome === "fail" ? "FAIL" : "PASS"} ${kind} ${width} ${item.name}: ${result.outcome}${result.problems.length ? ` (${result.problems.join("; ")})` : ""}`);
              if (agent.pane !== paneBefore) await showPane(page, agent.pane);
            }
          });
        } finally {
          await agent.stop();
        }
      }
    }
  } finally {
    stub.stop();
    rmSync(homes, { recursive: true, force: true });
    writeFileSync(join(outDir, "send-conformance.json"), `${JSON.stringify({ at: new Date().toISOString(), versions, results }, null, 2)}\n`);
  }
});

const failed = results.filter((result) => result.outcome === "fail");
if (results.length === 0) {
  console.log(`no case ran: SEND_CONFORMANCE_CASES ${JSON.stringify(caseFilter)} matches none for ${agents.join(", ")} at ${widths.join(", ")}`);
  process.exit(1);
}
console.log(`\n${results.length - failed.length}/${results.length} sends ended sent or cleanly not sent; versions ${JSON.stringify(versions)}`);
console.log(`results: ${join(outDir, "send-conformance.json")}`);
if (failed.length > 0) process.exit(1);
