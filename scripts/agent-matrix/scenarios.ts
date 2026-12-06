/**
 * The agent-matrix scenarios, in the order they run against one agent's pane. Each returns PASS, FAIL or N/A with a
 * note a person can act on and the evidence files it wrote. A scenario that needs a model reply is skipped without
 * --model on. Model prompts ask for a fixed token, so a reply is checked by the token alone, and a scenario that runs
 * long is stopped with the agent's own interrupt key, so a looping agent spends little.
 */
import { existsSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { appContext } from "../app-context.ts";
import { waitForAnimations } from "../browser-page.ts";
import type { AgentSpec, ModelEndpoint } from "./agents.ts";

export type Verdict = "PASS" | "FAIL" | "N/A" | "SKIP";
export interface Outcome { verdict: Verdict; note: string; evidence?: string[] }

export interface Context {
  origin: string;
  spec: AgentSpec;
  env: Record<string, string>;
  dirs: Record<string, string>;
  browser: Browser;
  out: string;
  endpoint: ModelEndpoint | null;
  launchEnv: Record<string, string>;
  launchArgs?: string[];
  startKeys?: { when: string; keys: string[]; repeat?: number }[];
  write(name: string, text: string): void;
  restartServer(): Promise<string>;
  state: { paneId?: string; workspaceId?: string; replied?: boolean };
}

export interface Scenario {
  id: string;
  title: string;
  needsModel?: boolean;
  /** checked against the agent's chat (/api/pane/conversation), which some agents bind through a socket-peer proof */
  readsChat?: boolean;
  timeoutMs?: number;
  /** why the scenario does not apply to this agent, or null */
  applies?(spec: AgentSpec): string | null;
  run(context: Context): Promise<Outcome>;
}

const REPLY_MS = 240_000;
const pass = (note: string, evidence?: string[]): Outcome => ({ verdict: "PASS", note, ...(evidence ? { evidence } : {}) });
const fail = (note: string, evidence?: string[]): Outcome => ({ verdict: "FAIL", note, ...(evidence ? { evidence } : {}) });
const na = (note: string): Outcome => ({ verdict: "N/A", note });

async function api<T = any>(context: Context, path: string, init?: { method?: string; body?: unknown }): Promise<{ status: number; body: T }> {
  const response = await fetch(`${context.origin}${path}`, {
    method: init?.method ?? (init?.body === undefined ? "GET" : "POST"),
    headers: init?.body === undefined ? {} : { "content-type": "application/json" },
    body: init?.body === undefined ? undefined : JSON.stringify(init.body),
    signal: AbortSignal.timeout(90_000),
  });
  const text = await response.text();
  let body: any = text;
  try { body = JSON.parse(text); } catch {}
  return { status: response.status, body };
}

async function until<T>(read: () => Promise<T | null | undefined | false>, ms: number, stepMs = 1000): Promise<T | null> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await read().catch(() => null);
    if (value) return value;
    if (Date.now() >= deadline) return null;
    await Bun.sleep(stepMs);
  }
}

const pane = (context: Context) => context.state.paneId!;

async function paneRow(context: Context): Promise<any | null> {
  const { body } = await api(context, "/api/session");
  return body?.snapshot?.panes?.find((row: any) => row.pane_id === pane(context)) ?? null;
}

async function status(context: Context): Promise<string> {
  return (await paneRow(context))?.agent_status ?? "gone";
}

async function screen(context: Context): Promise<string> {
  const { body } = await api(context, `/api/pane/read?pane_id=${encodeURIComponent(pane(context))}&source=visible`);
  return typeof body?.read?.text === "string" ? body.read.text : "";
}

async function conversation(context: Context): Promise<{ text: string; assistant: string; source: string }> {
  const { body } = await api(context, `/api/pane/conversation?pane_id=${encodeURIComponent(pane(context))}`);
  const turns: any[] = Array.isArray(body?.turns) ? body.turns : [];
  const textOf = (turn: any) => JSON.stringify(turn);
  return { text: turns.map(textOf).join("\n"), assistant: turns.filter((turn) => turn.role !== "user").map(textOf).join("\n"), source: body?.source ?? "?" };
}

async function prompt(context: Context): Promise<any | null> {
  const { body } = await api(context, `/api/pane/prompt?pane_id=${encodeURIComponent(pane(context))}`);
  return body?.prompt ?? null;
}

async function keys(context: Context, list: string[]): Promise<void> {
  await api(context, "/api/pane/keys", { body: { pane_id: pane(context), keys: list } });
}

// one Escape, and only on a turn that reads working twice: a status read that lags lands an Escape on a resting agent,
// and two of those open Claude Code's rewind dialog, over which the composer's text is refused
async function settle(context: Context): Promise<void> {
  // a card left open by a scenario that failed would hold every later message: close it as a person would
  if (await prompt(context)) {
    await keys(context, ["Escape"]);
    await until(async () => (await prompt(context)) === null, 10_000, 1000);
  }
  if ((await status(context)) !== "working") return;
  if (await until(async () => (await status(context)) !== "working", 2000, 500)) return;
  await keys(context, ["Escape"]);
  await until(async () => (await status(context)) !== "working", 30_000);
}

async function withPage<T>(context: Context, viewport: { width: number; height: number }, view: "chat" | "terminal", run: (page: Page) => Promise<T>, locale = "en-US"): Promise<T> {
  const browserContext = await appContext(context.browser, { viewport, locale, deviceScaleFactor: 1, hasTouch: viewport.width < 600, isMobile: viewport.width < 600 });
  try {
    const page = await browserContext.newPage();
    const query = new URLSearchParams({ ws: context.state.workspaceId ?? "", pane: pane(context), view });
    await page.goto(`${context.origin}/?${query}`, { waitUntil: "domcontentloaded" });
    await page.locator(".view-switch, .pane-slot-action, .chat-view, .composer").first().waitFor({ timeout: 30_000 }).catch(() => {});
    return await run(page);
  } finally {
    await browserContext.close();
  }
}

async function shot(context: Context, page: Page, name: string): Promise<string> {
  const file = `${context.spec.kind}-${name}.png`;
  await page.screenshot({ path: join(context.out, file), fullPage: false });
  return file;
}

// the chat composer's own field only: the terminal's xterm-helper-textarea is a textarea too, and a page showing the
// terminal would take typed text straight into the pane
const COMPOSER = "textarea.composer-text";

async function send(context: Context, text: string, verify = true): Promise<void> {
  await withPage(context, { width: 1280, height: 860 }, "chat", async (page) => {
    const box = page.locator(COMPOSER).last();
    await box.waitFor({ timeout: 30_000 });
    await box.fill(text);
    const button = page.getByRole("button", { name: "Send message" });
    if (await button.isEnabled().catch(() => false)) await button.click();
    else await box.press("Enter");
    const head = text.slice(0, 40);
    if (!verify) {
      await until(async () => (await box.inputValue().catch(() => "")) === "", 20_000, 250);
      return;
    }
    const delivered = await until(async () => (await conversation(context)).text.includes(head) || (await screen(context)).includes(head), 30_000, 1000);
    if (!delivered) {
      const held = await box.inputValue().catch(() => "?");
      const toast = await page.locator("[role=alert], [role=status], .toast").allInnerTexts().catch(() => []);
      throw new Error(`message not delivered within 30 s; composer holds ${JSON.stringify(held.slice(0, 80))}; page notices ${JSON.stringify(toast.join(" | ").slice(0, 200))}; screen bottom: ${(await screen(context)).split("\n").filter((line) => line.trim()).slice(-6).join(" | ").slice(0, 400)}`);
    }
    // the page stays until its composer is empty, so its draft store holds no sent text when it closes
    await until(async () => (await box.inputValue().catch(() => "")) === "", 10_000, 250);
  });
}

/**
 * Where the reply with `token` shows: "conversation" once the chat has it; "screen only (...)" when the terminal shows
 * it but the chat still lacks it 45 s later (the chat is what a person reads, so callers treat that as a failure).
 */
async function reply(context: Context, token: string, ms = REPLY_MS): Promise<string | null> {
  const seen = await until(async () => {
    if ((await conversation(context)).assistant.includes(token)) return "conversation";
    return (await screen(context)).includes(token) ? "screen" : null;
  }, ms, 2000);
  if (seen !== "screen") return seen;
  const caught = await until(async () => (await conversation(context)).assistant.includes(token), 45_000, 1500);
  return caught ? "conversation" : `screen only (chat source ${(await conversation(context)).source})`;
}

async function ask(context: Context, text: string, token: string, ms = REPLY_MS): Promise<Outcome> {
  const statuses = new Set<string>();
  const sampler = setInterval(() => { void status(context).then((value) => statuses.add(value), () => {}); }, 1000);
  try {
    await send(context, text);
    const where = await reply(context, token, ms);
    if (!where || where.startsWith("screen only")) {
      const tail = (await screen(context)).split("\n").filter((line) => line.trim()).slice(-12).join(" | ");
      return fail(`${where ? `"${token}" on the terminal but not in the chat: ${where}` : `no "${token}" within ${ms / 1000} s`} (statuses seen: ${[...statuses].join(",")}); screen: ${tail.slice(0, 500)}`);
    }
    return pass(`"${token}" in the ${where}; statuses seen: ${[...statuses].join(",")}`);
  } finally {
    clearInterval(sampler);
    await settle(context);
  }
}

function optionIndex(card: any, pattern: RegExp, avoid?: RegExp): number {
  return (card.options as any[]).findIndex((option) => pattern.test(`${option.label} ${option.description ?? ""}`) && !(avoid && avoid.test(option.label)));
}

async function approval(context: Context, request: string, pick: RegExp, avoid: RegExp | undefined, name: string, target: string): Promise<{ card: any | null; answered: boolean; evidence: string[]; title: string | null; note: string }> {
  const evidence: string[] = [];
  await send(context, request);
  let unasked = false;
  const card = await until(async () => {
    const found = await prompt(context);
    if (found && (found.kind === "approval" || found.kind === "menu" || found.kind === "question")) return found;
    if (existsSync(file(context, target))) { unasked = true; return true; }
    return null;
  }, REPLY_MS, 1500);
  if (unasked) return { card: null, answered: false, evidence, title: null, note: `the agent wrote ${target} without asking (its permission mode did not ask)` };
  if (!card) return { card: null, answered: false, evidence, title: null, note: `no approval card within ${REPLY_MS / 1000} s; screen: ${(await screen(context)).split("\n").filter((l) => l.trim()).slice(-10).join(" | ").slice(0, 700)}` };
  let title: string | null = null;
  await withPage(context, { width: 1280, height: 860 }, "chat", async (page) => {
    await page.locator(".prompt-card").first().waitFor({ timeout: 20_000 }).catch(() => {});
    title = await page.title();
    evidence.push(await shot(context, page, `${name}-card`));
  });
  const index = optionIndex(card, pick, avoid);
  if (index < 0) return { card, answered: false, evidence, title, note: `no option matching ${pick} among ${card.options.map((o: any) => o.label).join(" / ")}` };
  const answer = await api(context, "/api/pane/prompt/answer", { body: { pane_id: pane(context), prompt_id: card.id, option_index: index } });
  return { card, answered: answer.status < 300, evidence, title, note: `card "${card.title}" (${card.kind}${card.fallback ? ", fallback card" : ""}); picked "${card.options[index].label}"; answer ${answer.status}` };
}

// a fallback card (a dialog Ovis does not read) offers the dialog's own keys: Enter accepts, Esc rejects
const YES = /^(yes|allow|approve|proceed|run|enter)\b|allow once|yes,? (and|proceed)?$/i;
const ALWAYS = /always|don't ask again|do not ask again|for this session|all edits|allow all/i;
const NO = /^(no|deny|reject|decline|cancel|esc)\b|no,? (and )?tell|don't allow|do not allow/i;

const file = (context: Context, name: string) => join(context.dirs["work"]!, name);
const noModel = (spec: AgentSpec) => spec.noModel ?? null;

export const SCENARIOS: readonly Scenario[] = [
  {
    id: "boot",
    title: "Server on herdr-core answers; /api/agents finds the agent",
    async run(context) {
      const health = await api(context, "/api/health");
      if (health.status !== 200) return fail(`/api/health ${health.status}`);
      const agents = await api(context, "/api/agents");
      const row = (Array.isArray(agents.body) ? agents.body : agents.body?.agents ?? []).find((agent: any) => agent.kind === context.spec.kind);
      if (!row) {
        // /api/agents lists the kinds the core starts by name; a catalog agent outside it still starts as a shell agent
        const catalog = await api(context, "/api/agent-catalog");
        const entry = (catalog.body?.agents ?? catalog.body?.rows ?? []).find((agent: any) => agent.id === context.spec.kind);
        if (!entry) return fail(`neither /api/agents nor /api/agent-catalog lists ${context.spec.kind}`);
        return entry.state?.installed === false ? fail(`/api/agent-catalog says ${context.spec.kind} is not installed`) : pass(`health 200; not a core-named kind (absent from /api/agents), catalog finds it installed ${entry.state?.installed ?? "?"}`);
      }
      if (row.installed === false) return fail(`/api/agents says ${context.spec.kind} is not installed`);
      return pass(`health 200; /api/agents lists ${context.spec.kind} (installed ${row.installed ?? "?"})`);
    },
  },
  {
    id: "launch",
    title: "New session starts the agent in its own tab",
    timeoutMs: 150_000,
    async run(context) {
      const created = await api(context, "/api/workspace/create", { body: { cwd: context.dirs["work"], label: `am-${context.spec.kind}`, agent: { kind: context.spec.kind, ...(context.launchArgs?.length ? { args: context.launchArgs } : {}) }, env: context.launchEnv } });
      if (created.status !== 200 || !created.body?.agent_started) {
        const evidence: string[] = [];
        let lines = "";
        if (created.body?.pane_id) {
          context.state.paneId = created.body.pane_id;
          context.state.workspaceId = created.body.workspace_id;
          lines = (await screen(context)).split("\n").filter((line) => line.trim()).slice(-15).join(" | ");
          await withPage(context, { width: 1280, height: 860 }, "terminal", async (page) => { await waitForAnimations(page); evidence.push(await shot(context, page, "launch-failed")); });
        }
        context.state.paneId = undefined;
        return fail(`create ${created.status}: ${JSON.stringify(created.body).slice(0, 300)}; terminal: ${lines.slice(0, 700)}`, evidence);
      }
      context.state.paneId = created.body.pane_id;
      context.state.workspaceId = created.body.workspace_id;
      const row = await until(async () => { const found = await paneRow(context); return found?.agent === context.spec.kind ? found : null; }, 60_000);
      const passed: string[] = [];
      for (const step of context.startKeys ?? []) {
        if (await until(async () => (await screen(context)).includes(step.when), 30_000, 1000)) {
          let times = 0;
          do {
            const before = await screen(context);
            await keys(context, step.keys);
            times++;
            await until(async () => (await screen(context)) !== before, 5000, 250);
          } while (times < (step.repeat ?? 1) && (await screen(context)).includes(step.when));
          passed.push(`${step.keys.join("+")} x${times} at "${step.when}"`);
        }
      }
      if (!row) return fail(`pane never read as ${context.spec.kind}: ${JSON.stringify(await paneRow(context)).slice(0, 300)}`);
      const resting = await until(async () => { const value = await status(context); return value === "idle" || value === "done" ? value : null; }, 60_000);
      return pass(`agent ${row.agent} in ${created.body.pane_id}, status ${resting ?? `${await status(context)} (never idle/done within 60 s)`}${passed.length ? `; first-run keys: ${passed.join(", ")}` : ""}`);
    },
  },
  {
    id: "start-screen",
    title: "Chat view of the fresh session draws without an error",
    async run(context) {
      return withPage(context, { width: 1280, height: 860 }, "chat", async (page) => {
        const evidence = [await shot(context, page, "start-chat")];
        const crashed = await page.locator("text=/Something went wrong|crashed|Unexpected error/i").count();
        const composer = await page.locator(COMPOSER).count();
        return crashed === 0 && composer > 0 ? pass("composer drawn, no error box", evidence) : fail(`composer ${composer}, error boxes ${crashed}`, evidence);
      });
    },
  },
  {
    id: "terminal-view",
    title: "Chat/terminal toggle shows the live terminal",
    async run(context) {
      return withPage(context, { width: 1280, height: 860 }, "terminal", async (page) => {
        const drawn = await until(async () => page.locator(".pane-terminal:not(.is-idle)").first().evaluate((el) => el.getBoundingClientRect().height > 100 && el.childElementCount > 0).catch(() => false), 20_000, 500);
        await waitForAnimations(page);
        const evidence = [await shot(context, page, "terminal")];
        const text = await screen(context);
        return drawn && text.trim().length > 0 ? pass(`terminal drawn; screen has ${text.trim().split("\n").length} lines`, evidence) : fail(`terminal element drawn: ${drawn}; screen ${text.length} chars`, evidence);
      });
    },
  },
  {
    id: "phone-390",
    title: "Phone width (390 px): chat and terminal fit the screen",
    async run(context) {
      const evidence: string[] = [];
      const widths: number[] = [];
      for (const view of ["chat", "terminal"] as const) {
        await withPage(context, { width: 390, height: 844 }, view, async (page) => {
          await waitForAnimations(page);
          widths.push(await page.evaluate(() => document.scrollingElement?.scrollWidth ?? 0));
          evidence.push(await shot(context, page, `phone-${view}`));
        });
      }
      return widths.every((width) => width <= 391) ? pass(`page widths ${widths.join(", ")} px`, evidence) : fail(`page scrolls sideways: widths ${widths.join(", ")} px`, evidence);
    },
  },
  {
    id: "two-viewers",
    title: "Two viewers of different sizes on the terminal at once",
    async run(context) {
      const evidence: string[] = [];
      const desktop = await appContext(context.browser, { viewport: { width: 1400, height: 900 } });
      const phone = await appContext(context.browser, { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
      try {
        const query = new URLSearchParams({ ws: context.state.workspaceId ?? "", pane: pane(context), view: "terminal" });
        const [a, b] = await Promise.all([desktop.newPage(), phone.newPage()]);
        await Promise.all([a!.goto(`${context.origin}/?${query}`), b!.goto(`${context.origin}/?${query}`)]);
        const terminalIn = (page: Page) => page.locator(".pane-terminal:not(.is-idle)").first().evaluate((el) => el.getBoundingClientRect().height > 100 && el.childElementCount > 0).then((ok) => ok ? 1 : 0, () => 0);
        await until(async () => (await terminalIn(a!)) + (await terminalIn(b!)) === 2, 20_000, 500);
        evidence.push(await shot(context, a!, "two-viewers-desktop"), await shot(context, b!, "two-viewers-phone"));
        const canvases = [await terminalIn(a!), await terminalIn(b!)];
        const alive = (await status(context)) !== "gone";
        return canvases.every((count) => count > 0) && alive ? pass(`both draw the terminal (${canvases.join("/")})`, evidence) : fail(`terminal drawn desktop/phone ${canvases.join("/")}, pane alive ${alive}`, evidence);
      } finally {
        await desktop.close();
        await phone.close();
      }
    },
  },
  {
    id: "slash-commands",
    title: "Slash command list for the agent",
    async run(context) {
      const { status: code, body } = await api(context, `/api/pane/commands?pane_id=${encodeURIComponent(pane(context))}`);
      const commands: any[] = body?.commands ?? [];
      if (code !== 200) return fail(`/api/pane/commands ${code}: ${JSON.stringify(body).slice(0, 300)}`);
      return commands.length > 0 ? pass(`${commands.length} commands, e.g. ${commands.slice(0, 6).map((c) => c.name ?? c.command ?? c).join(" ")}`) : fail("no commands listed");
    },
  },
  {
    id: "korean-terminal-input",
    title: "Korean text typed into the agent's input arrives intact (not sent)",
    async run(context) {
      const typed = async (text: string) => {
        await api(context, "/api/pane/input", { body: { pane_id: pane(context), text } });
        const seen = await until(async () => (await screen(context)).includes(text), 10_000, 500);
        await keys(context, Array(text.length + 2).fill("Backspace"));
        // an agent that draws typed text late keeps some of it past the backspaces: Ctrl+U clears the line, so no later
        // message is refused over a non-empty input
        await keys(context, ["C-u"]);
        await until(async () => !(await screen(context)).includes(text), 5000, 250);
        return seen !== null;
      };
      // the ASCII control tells a pane that draws no typed text from one that breaks Hangul
      const ascii = await typed("matrix ascii probe");
      const hangul = await typed("안녕하세요 매트릭스");
      if (hangul) return pass(`Hangul drawn intact (ASCII control ${ascii ? "drawn" : "not drawn"})`);
      const bottom = (await screen(context)).split("\n").filter((line) => line.trim()).slice(-6).join(" | ");
      return ascii ? fail(`ASCII drawn but Hangul not; screen bottom: ${bottom.slice(0, 400)}`) : na(`typed text is not drawn on this agent's screen at all (ASCII control missing too), so it cannot be judged here; bottom: ${bottom.slice(0, 300)}`);
    },
  },
  {
    id: "chat-first",
    title: "First message from the chat composer gets a streamed reply",
    needsModel: true,
    readsChat: true,
    applies: noModel,
    timeoutMs: 300_000,
    async run(context) {
      const outcome = await ask(context, "Reply with exactly the word MATRIXALPHA and nothing else. Do not use any tools.", "MATRIXALPHA");
      context.state.replied = outcome.verdict === "PASS";
      await withPage(context, { width: 1280, height: 860 }, "chat", async (page) => { outcome.evidence = [await shot(context, page, "chat-first")]; });
      return outcome;
    },
  },
  {
    id: "status-working-ready",
    title: "Status reads working during a turn and ready after it",
    needsModel: true,
    readsChat: true,
    applies: noModel,
    timeoutMs: 300_000,
    async run(context) {
      const seen: string[] = [];
      const sampler = setInterval(() => { void status(context).then((value) => { if (seen.at(-1) !== value) seen.push(value); }, () => {}); }, 500);
      try {
        await send(context, "Write two short sentences about the sea, then end your reply with the word MATRIXSEA. Do not use any tools.");
        const where = await reply(context, "MATRIXSEA");
        const rested = await until(async () => { const value = await status(context); return value === "idle" || value === "done" ? value : null; }, 60_000);
        // the rest this wait saw is the sequence's end, whether or not the sampler read it before it stops
        if (rested && seen.at(-1) !== rested) seen.push(rested);
        const ok = where !== null && seen.includes("working") && ["idle", "done"].includes(seen.at(-1) ?? "");
        return ok ? pass(`status sequence ${seen.join(" -> ")}`) : fail(`reply ${where ?? "missing"}; status sequence ${seen.join(" -> ")}`);
      } finally {
        clearInterval(sampler);
        await settle(context);
      }
    },
  },
  {
    id: "multi-turn",
    title: "Second turn remembers the first",
    needsModel: true,
    readsChat: true,
    applies: noModel,
    timeoutMs: 300_000,
    run: (context) => ask(context, "What single word did I ask you to reply with in my first message? Reply with that word followed by -TWO, nothing else. Do not use any tools.", "MATRIXALPHA-TWO"),
  },
  {
    id: "markdown",
    title: "Markdown table and code block render in the chat",
    needsModel: true,
    readsChat: true,
    applies: noModel,
    timeoutMs: 300_000,
    async run(context) {
      const outcome = await ask(context, "Reply with a markdown table of two columns (Name, Value) and two rows, then a python code block that prints \"matrixcode\". After the code block write MATRIXMD. Do not use any tools.", "MATRIXMD");
      if (outcome.verdict !== "PASS") return outcome;
      return withPage(context, { width: 1280, height: 860 }, "chat", async (page) => {
        await page.locator(".chat-turn").last().waitFor({ timeout: 20_000 }).catch(() => {});
        await waitForAnimations(page);
        const tables = await page.locator(".chat-turn table").count();
        const code = await page.locator(".chat-turn pre").count();
        const evidence = [await shot(context, page, "markdown")];
        return tables > 0 && code > 0 ? pass(`rendered: ${tables} table(s), ${code} code block(s)`, evidence) : fail(`reply arrived but rendered ${tables} tables, ${code} code blocks`, evidence);
      });
    },
  },
  {
    id: "long-output",
    title: "Long reply arrives whole and the chat follows the bottom",
    needsModel: true,
    readsChat: true,
    applies: noModel,
    timeoutMs: 300_000,
    async run(context) {
      const outcome = await ask(context, "Print the integers from 1 to 120, one per line, then the word MATRIXLONG on its own line. Nothing else. Do not use any tools.", "MATRIXLONG");
      if (outcome.verdict !== "PASS") return outcome;
      const { assistant } = await conversation(context);
      const whole = ["\\n60\\n", "\\n119\\n", "120"].every((part) => assistant.includes(part)) || assistant.includes("119");
      return withPage(context, { width: 1280, height: 860 }, "chat", async (page) => {
        await page.locator(".chat-turn").last().waitFor({ timeout: 20_000 }).catch(() => {});
        await waitForAnimations(page);
        const atBottom = await page.evaluate(() => {
          const scrollers = [...document.querySelectorAll<HTMLElement>("*")].filter((el) => el.scrollHeight > el.clientHeight + 40 && /auto|scroll/.test(getComputedStyle(el).overflowY));
          const chat = scrollers.sort((a, b) => b.scrollHeight - a.scrollHeight)[0];
          return chat ? chat.scrollHeight - chat.scrollTop - chat.clientHeight : -1;
        });
        const evidence = [await shot(context, page, "long-output")];
        return whole && atBottom >= 0 && atBottom < 80 ? pass(`whole reply; chat ${atBottom}px from the bottom`, evidence) : fail(`whole ${whole}; chat ${atBottom}px from the bottom`, evidence);
      });
    },
  },
  {
    id: "korean-chat",
    title: "Korean message and Korean reply through the chat",
    needsModel: true,
    readsChat: true,
    applies: noModel,
    timeoutMs: 300_000,
    async run(context) {
      const outcome = await ask(context, "다음 단어만 그대로 답하세요: 매트릭스확인. 도구는 쓰지 마세요.", "매트릭스확인");
      if (outcome.verdict !== "PASS") return outcome;
      const { text } = await conversation(context);
      return text.includes("다음 단어만") ? outcome : fail(`reply came, but the user turn is not in the conversation intact (${(await conversation(context)).source})`);
    },
  },
  {
    id: "approval-deny",
    title: "Shell command approval card: deny keeps the command from running",
    needsModel: true,
    applies: noModel,
    timeoutMs: 360_000,
    async run(context) {
      const result = await approval(context, "Use your shell tool to run exactly this command: echo matrix > denied.txt", NO, ALWAYS, "approval-deny", "denied.txt");
      if (result.note.includes("without asking")) { await settle(context); return na(result.note); }
      if (!result.card || !result.answered) { await settle(context); return fail(result.note, result.evidence); }
      await until(async () => { const value = await status(context); return value === "idle" || value === "done" ? value : null; }, 60_000, 1000);
      await settle(context);
      const ran = existsSync(file(context, "denied.txt"));
      const titled = result.title && /\(\d+\)|^\d+ /.test(result.title) ? `title "${result.title}"` : `title without a count: "${result.title}"`;
      return ran ? fail(`denied, yet denied.txt exists; ${result.note}`, result.evidence) : pass(`${result.note}; denied.txt absent; ${titled}`, result.evidence);
    },
  },
  {
    id: "approval-approve",
    title: "File write approval card: approve once writes the file",
    needsModel: true,
    applies: noModel,
    timeoutMs: 360_000,
    async run(context) {
      const result = await approval(context, "Create a file named approved.txt containing exactly the text hello-matrix. Use your file writing tool.", YES, ALWAYS, "approval-approve", "approved.txt");
      if (result.note.includes("without asking")) { await settle(context); return na(result.note); }
      if (!result.card || !result.answered) { await settle(context); return fail(result.note, result.evidence); }
      const written = await until(async () => existsSync(file(context, "approved.txt")), 120_000, 1500);
      await settle(context);
      return written ? pass(`${result.note}; approved.txt written`, result.evidence) : fail(`${result.note}; approved.txt never written`, result.evidence);
    },
  },
  {
    id: "approval-always",
    title: "\"Always\" answer stops the next same-kind approval",
    needsModel: true,
    timeoutMs: 480_000,
    applies: (spec) => noModel(spec) ?? (spec.kind === "claude" ? "the ask rules this run needs for Claude Code to ask at all outrank its accept-edits answer, so 'always' cannot be judged here" : null),
    async run(context) {
      const result = await approval(context, "Create a file named always1.txt containing exactly one. Use your file writing tool.", ALWAYS, undefined, "approval-always", "always1.txt");
      if (result.note.includes("without asking")) { await settle(context); return na(result.note); }
      if (!result.card) { await settle(context); return fail(result.note, result.evidence); }
      if (!result.answered) { await settle(context); return na(`no "always" option on this agent's card: ${result.note}`); }
      await until(async () => existsSync(file(context, "always1.txt")), 120_000, 1500);
      await settle(context);
      await send(context, "Create a file named always2.txt containing exactly two. Use your file writing tool.");
      let asked = false;
      const written = await until(async () => {
        const card = await prompt(context);
        if (card && (card.kind === "approval" || card.kind === "menu")) asked = true;
        return existsSync(file(context, "always2.txt"));
      }, 180_000, 1500);
      await settle(context);
      if (asked) return fail(`asked again after "always"; ${result.note}`, result.evidence);
      return written ? pass(`${result.note}; second write went through without a card`, result.evidence) : fail(`${result.note}; always2.txt never written`, result.evidence);
    },
  },
  {
    id: "question-card",
    title: "Multiple-choice question card, answered through /api/pane/prompt/answer",
    needsModel: true,
    readsChat: true,
    applies: noModel,
    timeoutMs: 360_000,
    async run(context) {
      await send(context, "Use your tool for asking the user a multiple-choice question (not plain text) to ask me: \"Pick a color\" with the options Red and Blue. After I answer, reply with MATRIXCOLOR- followed by the color I picked in capitals.");
      const card = await until(async () => { const found = await prompt(context); return found && found.kind === "question" ? found : null; }, REPLY_MS, 1500);
      if (!card) {
        await settle(context);
        const plain = (await conversation(context)).assistant.includes("Blue");
        return plain ? na("the agent asked in plain text: it has no question tool, or did not use it") : fail(`no question card; screen: ${(await screen(context)).split("\n").filter((l) => l.trim()).slice(-8).join(" | ").slice(0, 400)}`);
      }
      const evidence: string[] = [];
      await withPage(context, { width: 390, height: 844 }, "chat", async (page) => { await page.locator(".prompt-card").first().waitFor({ timeout: 20_000 }).catch(() => {}); await waitForAnimations(page); evidence.push(await shot(context, page, "question-card-phone")); });
      const index = optionIndex(card, /blue/i);
      if (index < 0) return fail(`card options ${card.options.map((o: any) => o.label).join(" / ")}`, evidence);
      const answer = await api(context, "/api/pane/prompt/answer", { body: { pane_id: pane(context), prompt_id: card.id, option_index: index } });
      if (answer.status >= 300) return fail(`answer ${answer.status}: ${JSON.stringify(answer.body).slice(0, 300)}`, evidence);
      const where = await reply(context, "MATRIXCOLOR-BLUE");
      await settle(context);
      return where === "conversation" ? pass(`card "${card.question.slice(0, 60)}" answered Blue; reply in the chat`, evidence) : fail(`answered Blue, but MATRIXCOLOR-BLUE: ${where ?? "never came"}`, evidence);
    },
  },
  {
    id: "interrupt",
    title: "Interrupt a running turn",
    needsModel: true,
    applies: noModel,
    timeoutMs: 300_000,
    async run(context) {
      await send(context, "Write a numbered list of 300 different animals, one per line, with a sentence about each. Do not use any tools.");
      const working = await until(async () => (await status(context)) === "working", 120_000, 500);
      if (!working) return fail(`never read as working (status ${await status(context)})`);
      // interrupted once the list has begun, so the Escape lands mid-reply
      await until(async () => /\b[1-3]\.\s/.test(await screen(context)), 60_000, 500);
      await keys(context, ["Escape"]);
      // OpenCode 2.4 asks for a second Escape ("esc again to interrupt"), as a person presses it
      if (await until(async () => /esc again to interrupt/i.test(await screen(context)), 3000, 250)) await keys(context, ["Escape"]);
      const stopped = await until(async () => (await status(context)) !== "working", 30_000, 500);
      const after = await status(context);
      await settle(context);
      return stopped ? pass(`Escape ended the turn; status ${after}`) : fail(`still working 30 s after Escape`);
    },
  },
  {
    id: "queued-input",
    title: "Message sent while the agent works is delivered after the turn",
    needsModel: true,
    readsChat: true,
    applies: noModel,
    timeoutMs: 420_000,
    async run(context) {
      await send(context, "Write a numbered list of 40 fruits, one per line. Do not use any tools.");
      const working = await until(async () => (await status(context)) === "working", 120_000, 500);
      if (!working) return fail(`never read as working (status ${await status(context)})`);
      // a message sent during a turn waits in the page for the turn's end, so the page stays open, as a person's tab
      // does, until the reply comes; a closed page would take the waiting message with it
      const where = await withPage(context, { width: 1280, height: 860 }, "chat", async (page) => {
        const box = page.locator(COMPOSER).last();
        await box.waitFor({ timeout: 30_000 });
        await box.fill("Now reply with exactly MATRIXQUEUED and nothing else.");
        const button = page.getByRole("button", { name: "Send message" });
        if (await button.isEnabled().catch(() => false)) await button.click();
        else await box.press("Enter");
        return reply(context, "MATRIXQUEUED", 300_000);
      });
      await settle(context);
      return where === "conversation" ? pass("queued message answered in the chat") : fail(`queued message: ${where ?? "never answered"}`);
    },
  },
  {
    id: "model-switch",
    title: "Model switch from the composer (GET/POST /api/pane/model)",
    needsModel: true,
    applies: noModel,
    timeoutMs: 180_000,
    async run(context) {
      const read = await api(context, `/api/pane/model?pane_id=${encodeURIComponent(pane(context))}`);
      if (read.status === 404) return na(`no model control for ${context.spec.kind}: ${read.body?.error?.message ?? ""}`);
      if (read.status !== 200) return fail(`GET /api/pane/model ${read.status}: ${JSON.stringify(read.body).slice(0, 300)}`);
      const models: any[] = read.body.models ?? [];
      const current: string | null = read.body.current?.model ?? null;
      const other = models.find((model) => model.id !== current && model.id !== context.endpoint?.model);
      const target = other ?? models.find((model) => model.id !== current);
      if (!target) return pass(`lists ${models.length} model(s) (${models.map((m) => m.id).join(", ").slice(0, 200)}); no second model to switch to`);
      const change = await api(context, "/api/pane/model", { body: { pane_id: pane(context), model: target.id } });
      const back = current ? await api(context, "/api/pane/model", { body: { pane_id: pane(context), model: current } }) : null;
      await settle(context);
      const listed = models.map((model) => model.id).join(", ").slice(0, 200);
      return change.status === 200 ? pass(`switched ${current} -> ${target.id} (applied ${change.body?.applied}), back ${back?.status ?? "-"}; offered ${listed}`) : fail(`POST ${current} -> ${target.id}: ${change.status} ${JSON.stringify(change.body).slice(0, 250)}; offered ${listed}`);
    },
  },
  {
    id: "history",
    title: "Session history lists this session",
    needsModel: true,
    readsChat: true,
    applies: noModel,
    async run(context) {
      const { status: code, body } = await api(context, `/api/sessions/history?workspace_id=${encodeURIComponent(context.state.workspaceId ?? "")}&agent=${context.spec.kind}&pane_id=${encodeURIComponent(pane(context))}`);
      if (code === 400 || code === 404) return na(`no history for ${context.spec.kind}: ${JSON.stringify(body).slice(0, 200)}`);
      const sessions: any[] = body?.sessions ?? [];
      const ours = sessions.find((row) => JSON.stringify(row).includes("MATRIXALPHA"));
      if (!ours) {
        // what the agent's own store holds, for a pi-family agent whose folder naming may differ from the listing's
        const roots = [".omp/agent/sessions", ".pi/agent/sessions", ".gjc/agent/sessions", ".omo/agent/sessions"].map((rel) => join(context.dirs["home"]!, rel));
        const held = roots.flatMap((root) => { try { return readdirSync(root).map((name) => `${root.slice(context.dirs["home"]!.length + 1)}/${name}`); } catch { return []; } });
        return fail(`${code}; ${sessions.length} sessions, none with our first message; work folder ${context.dirs["work"]}; store folders: ${held.join(", ").slice(0, 400) || "(none)"}`);
      }
      return pass(`${sessions.length} session(s); ours "${(ours.title ?? ours.firstMessage ?? "").slice(0, 60)}"`);
    },
  },
  {
    id: "draft-restart",
    title: "Draft kept across a server restart and never sent; chat resumes",
    timeoutMs: 300_000,
    async run(context) {
      const draft = "matrix draft not to be sent";
      const page = await (await appContext(context.browser, { viewport: { width: 1280, height: 860 } })).newPage();
      try {
        const query = new URLSearchParams({ ws: context.state.workspaceId ?? "", pane: pane(context), view: "chat" });
        await page.goto(`${context.origin}/?${query}`);
        const box = page.locator(COMPOSER).last();
        await box.waitFor({ timeout: 30_000 });
        await box.fill(draft);
        const before = await conversation(context);
        await context.restartServer();
        // the page reconnects by itself; its footer says Connected again once it has
        await until(async () => (await page.locator("body").innerText().catch(() => "")).includes("Connected") && (await paneRow(context)) !== null, 60_000, 1000);
        const kept = (await page.locator(COMPOSER).last().inputValue().catch(() => "")) === draft;
        const row = await until(async () => { const found = await paneRow(context); return found?.agent === context.spec.kind ? found : null; }, 60_000);
        const after = await conversation(context);
        const sent = after.text.includes(draft) || (await screen(context)).includes(draft);
        const resumed = !context.state.replied || after.text.includes("MATRIXALPHA");
        const evidence = [await shot(context, page, "after-restart")];
        await box.fill("").catch(() => {});
        const problems = [!kept && "draft lost", sent && "draft was SENT", !row && "pane no longer reads as the agent", !resumed && `chat lost earlier turns (before ${before.source}, after ${after.source})`].filter(Boolean);
        return problems.length === 0 ? pass(`draft kept, not sent; pane ${row?.agent}; conversation ${after.source}`, evidence) : fail(problems.join("; "), evidence);
      } finally {
        await page.context().close();
      }
    },
  },
  {
    id: "file-viewer",
    title: "File viewer opens a text file and a PDF from the workspace",
    async run(context) {
      const text = file(context, "matrix-notes.md");
      writeFileSync(text, "# Matrix notes\n\nhello from the agent matrix\n");
      const pdf = file(context, "matrix.pdf");
      writeFileSync(pdf, minimalPdf("matrix pdf page"));
      const evidence: string[] = [];
      const read = await api(context, `/api/fs/text?pane_id=${encodeURIComponent(pane(context))}&path=${encodeURIComponent(text)}`);
      const results: string[] = [`text ${read.status}${JSON.stringify(read.body).includes("hello from the agent matrix") ? " ok" : " MISSING"}`];
      for (const [name, path] of [["md", text], ["pdf", pdf]] as const) {
        await withPage(context, { width: 1280, height: 860 }, "chat", async (page) => {
          await page.goto(`${context.origin}/?file=${encodeURIComponent(path)}`);
          await until(async () => name === "md" ? (await page.locator("body").innerText().catch(() => "")).includes("Matrix notes") : (await page.locator("embed, iframe, object, canvas").count()) > 0, 20_000, 500);
          await waitForAnimations(page);
          evidence.push(await shot(context, page, `file-${name}`));
          const body = await page.locator("body").innerText().catch(() => "");
          // a desktop opens a PDF in the browser's own viewer (an embed); a phone draws pages with pdf.js (canvas)
          const viewers = await page.locator("embed, iframe, object, canvas").count();
          results.push(name === "md" ? `md view ${body.includes("Matrix notes") ? "ok" : "MISSING"}` : `pdf view canvases ${viewers}`);
        });
      }
      const ok = results.every((line) => !line.includes("MISSING")) && !results.includes("pdf view canvases 0");
      return ok ? pass(results.join("; "), evidence) : fail(results.join("; "), evidence);
    },
  },
];

function minimalPdf(line: string): Uint8Array {
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${`BT /F1 18 Tf 30 100 Td (${line}) Tj ET`.length} >>\nstream\nBT /F1 18 Tf 30 100 Td (${line}) Tj ET\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let body = "%PDF-1.4\n";
  const offsets: number[] = [];
  objects.forEach((object, index) => { offsets.push(body.length); body += `${index + 1} 0 obj\n${object}\nendobj\n`; });
  const xref = body.length;
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`).join("")}`;
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(body);
}
