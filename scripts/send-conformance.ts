/**
 * Send conformance: Chat sends generated messages to the real Claude Code, Codex, Pi and OpenCode CLIs in the isolated
 * test herdr session, through the page's composer and the host's real send path, at desktop and phone widths and into a
 * 40-column pane. Every send must end in one of two outcomes:
 *
 * - sent: the agent's own transcript records the text once, as it records the same text pasted into its terminal
 *   (the control), and its box is empty. A terminal control closes a final
 *   @file suggestion with a space so Enter submits the text;
 * - not sent: no transcript record, the composer still holds the text, and the agent's box shows what it showed
 *   before the send.
 *
 * Anything else fails: text left in the box with no Enter, a duplicate, or changed text. The agents answer from a local
 * model stub (send-conformance/model-stub.ts), so a run spends no tokens and needs no login.
 *
 *   bun run build && OVIS_NEW_FIRST=0 OVIS_TEST_CLIENT_DIR=dist bun scripts/send-conformance.ts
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
import { withLiveBrowser } from "./live-browser-harness.ts";
import { isAgentAtRest, isAgentBusy } from "../packages/protocol/agent-status.ts";
import { AGENT_KINDS, agentProfile, type AgentKind, type AgentProfile } from "./send-conformance/agents.ts";
import { DRAFT_TEXT, NARROW_CASE_NAMES, STATE_CASES, textCases, withheldCase, type SendCase } from "./send-conformance/cases.ts";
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
  /** The host's own answers to this case's sends: each submit-result frame's code and message. */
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
    }, `${this.kind} ready`, 60_000);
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
    if (recorded.length !== 1) throw new Error(`${this.kind} recorded ${recorded.length} messages for one control paste`);
    return recorded[0]!;
  }
}

/** Every submit-result frame the page's sockets receive, as `ok` or `code: message`. */
const hostAnswers: string[] = [];
function watchHostAnswers(page: Page): void {
  page.on("websocket", (socket) => socket.on("framesent", ({ payload }) => {
    if (process.env["SEND_CONFORMANCE_FRAMES"]) console.log(`SENT ${(typeof payload === "string" ? payload : payload.toString("utf8")).slice(0, 300)}`);
  }).on("framereceived", ({ payload }) => {
    const text = typeof payload === "string" ? payload : payload.toString("utf8");
    if (process.env["SEND_CONFORMANCE_FRAMES"]) console.log(`FRAME ${text.slice(0, 300)}`);
    if (!text.includes("submit-result")) return;
    try {
      const frame = JSON.parse(text) as { type?: string; ok?: boolean; code?: string; message?: string; pending?: { state: string } };
      if (frame.type === "submit-result") {
        const result = frame.pending ? `pending: ${frame.pending.state}` : "ok";
        hostAnswers.push(frame.ok ? result : `${frame.code}: ${frame.message}`);
      }
    } catch { /* another frame */ }
  }));
}

/** The pane's composer: its text box, Send button and notes. */
function composerOf(page: Page) {
  const box: Locator = page.getByRole("textbox", { name: "Message", exact: true });
  return {
    box,
    send: page.getByRole("button", { name: "Send message", exact: true }),
    status: page.locator(".pane-frame.is-current .composer-status"),
    notes: page.locator(".composer-note-text"),
    action: (name: string) => page.locator(".composer-note").getByRole("button", { name, exact: true }),
    async note(): Promise<string | null> {
      const texts = await this.notes.allTextContents();
      return texts.length > 0 ? texts.join(" | ") : null;
    },
  };
}

/** A terminal control starts a real turn. Its working frame can still be
 * reaching the page after the CLI has gone idle. A click then requests a
 * queue, a different contract from an immediate send over a draft. Observe
 * both ends of the bridge before testing the requested delivery state. */
async function waitForDeliveryState(agent: AgentPane, composer: ReturnType<typeof composerOf>, item: SendCase): Promise<void> {
  const expected = item.state === "busy" ? "working" : item.state === "approval" ? "blocked" : "rest";
  const matches = (value: string | null) => expected === "rest" ? isAgentAtRest(value) : value === expected;
  let runtime = "", shown: string | null = null, observations = 0;
  await until(async () => {
    runtime = await agent.status();
    shown = await composer.status.getAttribute("data-status");
    observations = matches(runtime) && matches(shown) ? observations + 1 : 0;
    return observations >= 2;
  }, `${agent.kind} and Chat agree on ${expected}`, 15_000).catch((error: unknown) => {
    throw new Error(`${String(error)} (runtime ${runtime}, composer ${shown})`);
  });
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
  } else if (withheldCase(item.state)) {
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

/** A long paste may become a file reference. Compare the file to the
 * generated text before treating its reference as the send payload. */
async function fillCase(composer: ReturnType<typeof composerOf>, item: SendCase): Promise<string> {
  await composer.box.fill(item.text);
  let text = "", still = 0;
  await until(async () => {
    const next = await composer.box.inputValue();
    still = next !== "" && next === text ? still + 1 : 0;
    text = next;
    return still >= 6;
  }, "the composer holds a stable message", 10_000);
  if (text !== item.text) {
    const file = /(\/\S+\.txt)\b/.exec(text)?.[1];
    if (file === undefined || readFileSync(file, "utf8") !== item.text) throw new Error("The composer changed the generated message or its attachment");
  }
  return text;
}

async function runCase(page: Page, agent: AgentPane, width: Width, item: SendCase, controls: Map<string, string | null>, stub: ModelStub): Promise<CaseResult> {
  const started = Date.now();
  // The first paste needs a viewer on Codex and can create a session on
  // OpenCode. Select the new binding before preparing any Chat draft.
  if (controls.size === 0) {
    controls.set(item.text, await agent.control(item.text, stub));
    await showPane(page, agent.pane);
  }
  const composer = composerOf(page);
  const problems: string[] = [];
  let text = await fillCase(composer, item);
  for (let attempt = 0;; attempt++) {
    const paneShown = agent.pane;
    if (!controls.has(text)) controls.set(text, await agent.control(text, stub));
    await prepare(agent, item, stub);
    if (agent.pane === paneShown) break;
    // Reset can restart the test CLI. Re-select it and verify the new
    // file's contents and control paste too. No Chat send has happened yet.
    await showPane(page, agent.pane);
    const next = await fillCase(composer, item);
    if (next === text) break;
    if (attempt > 0) throw new Error("The agent restarted again while checking the attachment");
    text = next;
  }
  // A trailing backslash can continue a line. Then the original text is the control.
  const expected = controls.get(text) ?? text;
  await waitForDeliveryState(agent, composer, item);
  if (await composer.box.inputValue() !== text) throw new Error("The draft changed before the click");
  hostAnswers.length = 0;
  const before = agent.profile.userMessages().length;
  const boxBefore = await agent.box();
  const screenBefore = await agent.plain();
  const noteBefore = await composer.note();

  await composer.send.click();
  // A note about a long paste saved as a file can precede the click. Only
  // an empty composer or a new note says anything about this send.
  await until(async () => {
    if (await composer.box.inputValue() === "") return true;
    const note = await composer.note();
    return note !== null && note !== noteBefore;
  }, "the send settles", 30_000)
    .catch(() => problems.push("the send did not settle in 30 s"));
  if (withheldCase(item.state)) await withheldSteps(agent, item, composer, problems);
  if (item.state === "busy") {
    await until(async () => hostAnswers.length > 0, "host acknowledges the busy send", 5_000)
      .catch(() => problems.push("the host did not acknowledge the busy send"));
    stub.release();
    await stub.setMode("reply");
  }
  const composerAfterSend = await composer.box.inputValue();
  const recordedSinceSend = () => agent.profile.userMessages().slice(before)
    .filter((message) => item.state !== "busy" || message !== "start a long turn");
  if (composerAfterSend === "") {
    await until(async () => recordedSinceSend().length > 0, "the transcript records the send", 20_000).catch(() => undefined);
  }
  await until(async () => (await agent.status()) !== "working", "the agent finishes its turn", 20_000).catch(() => undefined);
  // A refusal can race a late write. Observe the transcript for a second delivery too.
  const count = recordedSinceSend().length;
  const deadline = Date.now() + 2500;
  while (Date.now() < deadline && recordedSinceSend().length === count) await sleep(100);

  const recorded = recordedSinceSend();
  const composerAfter = await composer.box.inputValue();
  const note = await composer.note();
  const boxAfter = await agent.box();
  let outcome: Outcome;
  if (recorded.length === 0) {
    outcome = "not sent";
    // an idle agent with an empty box, or one showing only its own suggestion, takes any text
    if (item.state === "idle" || item.state === "after-reply") problems.push(`an idle agent refused the send: ${note ?? "no note"}`);
    if (composerAfter !== text) problems.push(`the composer holds ${JSON.stringify(composerAfter)}, not the text`);
    if (item.state === "approval" ? (await agent.plain()) !== screenBefore && (await agent.status()) !== "blocked" : boxAfter !== boxBefore) {
      problems.push(`the box changed from ${JSON.stringify(boxBefore)} to ${JSON.stringify(boxAfter)}`);
    }
    // the user took it back: nothing more to say
    if (note === null && item.state !== "withheld-take-back") problems.push("no note says why it was not sent");
  } else {
    outcome = "sent";
    if (recorded.length > 1) problems.push(`recorded ${recorded.length} times`);
    // Whitespace that ends a message says nothing: Ovis drops trailing line breaks by design (submitFraming) and adds a
    // space that closes an agent's @ popup (closeMention), and Claude, Codex and Pi drop it from a paste themselves.
    if (recorded[0]!.trimEnd() !== expected.trimEnd()) problems.push(`recorded ${JSON.stringify(recorded[0])}, where a paste records ${JSON.stringify(expected)}`);
    // over a draft, a send may leave the draft as it was (an agent that queued the message), but nothing else
    if (boxAfter !== "" && !(item.state === "draft" && boxAfter === DRAFT_TEXT)) problems.push(`the box still holds ${JSON.stringify(boxAfter)}`);
    if (composerAfter !== "") problems.push(`the composer still holds ${JSON.stringify(composerAfter)}`);
  }
  if (problems.length > 0) outcome = "fail";
  // clear the composer and any note for the next case: a withheld note outlasts edits to the composer
  await composer.box.fill("");
  if ((await composer.notes.count()) > 0) {
    await page.reload();
    await composer.box.waitFor();
  }
  return { agent: agent.kind, width, case: item.name, state: item.state, outcome, expected, recorded, composer: composerAfter, note, host: [...hostAnswers], boxBefore, boxAfter, problems, ms: Date.now() - started };
}

/**
 * After a withheld Enter: Send it (or Take it back) while Claude's box still holds the stray space presses nothing; once
 * the space is deleted in the terminal, Send it sends the text and Take it back empties the box, the text kept in Chat.
 */
async function withheldSteps(agent: AgentPane, item: SendCase, composer: ReturnType<typeof composerOf>, problems: string[]): Promise<void> {
  const name = item.state === "withheld-send" ? "Send it" : "Take it back";
  const withheld = await composer.note();
  if (!(await composer.action(name).isVisible())) {
    problems.push(`no ${name} after the send: ${withheld ?? "no note"}`);
    return;
  }
  const held = await agent.box();
  const answers = hostAnswers.length;
  await composer.action(name).tap().catch(() => composer.action(name).click());
  await until(async () => hostAnswers.length > answers, `${name} answered`, 15_000).catch(() => problems.push(`${name} got no answer`));
  if (!hostAnswers.at(-1)?.startsWith("input_changed")) problems.push(`${name} over a changed box answered ${hostAnswers.at(-1) ?? "nothing"}`);
  if ((await agent.box()) !== held) problems.push(`${name} over a changed box changed it to ${JSON.stringify(await agent.box())}`);
  // herdr names no Delete or Backspace key: the space is the box's first character, deleted from after it with DEL
  await paneSendKeys(agent.pane, ["ctrl+a"]);
  await paneSendKeys(agent.pane, ["right"]);
  await paneSendText(agent.pane, "\u007f");
  await until(async () => (await agent.box()) === item.text, "the stray space deleted", 5_000)
    .catch(async () => problems.push(`the box holds ${JSON.stringify(await agent.box())} after deleting the space`));
  await composer.action(name).tap().catch(() => composer.action(name).click());
  await until(async () => hostAnswers.length > answers + 1, `${name} answered again`, 15_000).catch(() => problems.push(`${name} got no second answer`));
  if (hostAnswers.at(-1) !== "ok") problems.push(`${name} answered ${hostAnswers.at(-1) ?? "nothing"}`);
}

let origin = "";
async function showPane(page: Page, pane: string): Promise<void> {
  await page.evaluate((id) => localStorage.setItem(`ovis:view:${id}`, "chat"), pane);
  await page.goto(`${origin}/?pane=${encodeURIComponent(pane)}`);
  await page.locator(".conn-live").waitFor();
  await composerOf(page).box.waitFor();
}

/** The pane's width in columns, from the widest row on its screen. */
const paneColumns = (screen: string): number => Math.max(...screen.split("\n").map((row) => row.trimEnd().length));

const results: CaseResult[] = [];
const versions: Record<string, string> = {};
let outDir = "";

await withLiveBrowser({ tempPrefix: "ovis-send-conformance-", args: ["--no-sandbox", "--accept-lang=en-US"] }, async (live) => {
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
            storage: { [`ovis:view:${agent.pane}`]: "chat" },
            timeoutMs: 15_000,
            url: `${origin}/?pane=${encodeURIComponent(agent.pane)}`,
            waitForLive: true,
            beforeGoto: async (page) => { watchHostAnswers(page); },
          }, async ({ page }) => {
            await composerOf(page).box.waitFor();
            const columns = await agent.columns();
            const cases = [...textCases(columns), ...STATE_CASES]
              .filter((item) => width !== "narrow" || NARROW_CASE_NAMES.has(item.name))
              .filter((item) => item.name.includes(caseFilter))
              .filter((item) => item.state !== "approval" || agent.profile.asksApproval)
              .filter((item) => !withheldCase(item.state) || (kind === "claude" && width !== "narrow"));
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
