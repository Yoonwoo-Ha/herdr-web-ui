import { unfolded } from "./unfolded.ts";
import { deepEqual, equal, match, ok } from "node:assert/strict";
import type { Locator, Page } from "playwright-core";
import { LIST } from "../../../packages/wire/counted.ts";
import { projectNextSettings } from "../../../packages/wire/preferences.ts";
import type { AgentCatalogResponse } from "../../../packages/wire/settings-agents.ts";
import type { MovePlanResponse, MoveStatus } from "../../../packages/wire/runtime-move.ts";
import { talk } from "./shop.ts";
import type { Pc, Workspace } from "../../../packages/wire/v1.ts";
import type { ScriptedPc } from "./server.ts";
import { SETTINGS_ROWS } from "./settings-rows.ts";
import { gone, see, until, type Ways } from "./ways.ts";

const DESKTOP = { size: { width: 1300, height: 900 }, device: { platform: "Linux x86_64", touch: 0 } } as const;
const PAGES = Object.keys(SETTINGS_ROWS) as (keyof typeof SETTINGS_ROWS)[];
const sheet = (page: Page) => page.getByRole("dialog", { name: "Settings", exact: true });
const results = (page: Page) => sheet(page).getByRole("region", { name: "Search results" });
/** The keys somebody chose, as both clients keep them. */
const keysOf = (page: Page): Promise<unknown> => page.evaluate(() => (JSON.parse(localStorage.getItem("ovis:settings") ?? "{}") as { shortcutOverrides?: unknown }).shortcutOverrides);

/** What agents a PC has: those `there`, those that are and do not start, and the rest can be installed. */
const catalogOf = (there: readonly string[], broken: readonly string[] = []): AgentCatalogResponse => ({ platform: "linux", agents: [["claude", "Claude Code"], ["codex", "Codex"], ["pi", "pi"]].map(([id, name]) => {
  const starts = there.includes(id!), installed = starts || broken.includes(id!);
  return { id: id!, name: name!, detect: { binaries: [id!] }, sign_in: null, install: { primary: { command: `install ${id}` } }, no_install: null, min_version: null, state: { installed, binary: installed ? `/usr/local/bin/${id}` : null, on_path: installed, version: starts ? "1.0.0" : null, version_error: installed && !starts ? "failed" : null, meets_min_version: starts ? true : null } };
}) });

const kept = (page: Page): Promise<Record<string, unknown>> => page.evaluate(() => JSON.parse(localStorage.getItem("ovis:settings") ?? "{}") as Record<string, unknown>);
const radio = (page: Page, group: string, name: string): Locator => sheet(page).getByRole("radiogroup", { name: group, exact: true }).getByRole("radio", { name, exact: true });
/** No window of this browser hears what another one keeps, as while it is busy. */
const deaf = async (page: Page): Promise<void> => { await page.context().addInitScript(() => { addEventListener("storage", (event) => { event.stopImmediatePropagation(); }, true); }); };
/** Runs in a page before its own scripts: how much of what it tells for the counts is on its way, and how often it has told as one whose PC counts. */
function telling(): void {
  const ask = globalThis.fetch, on = Object.assign(globalThis, { telling: 0, told: 0 });
  globalThis.fetch = Object.assign(async (...to: Parameters<typeof ask>) => {
    if (to[0] !== "/v1/counts") return await ask(...to);
    on.telling++;
    try {
      const answer = await ask(...to);
      if ((JSON.parse(to[1]!.body as string) as { since?: number }).since !== undefined) on.told++;
      return answer;
    } finally { on.telling--; }
  }, ask);
}
const usedAt = (pc: ScriptedPc): string[] => pc.told.flatMap(({ used }) => used ?? []);
/** What a page tells of as somebody leaves it, once it has heard that its PC counts. All that it told has arrived by then, however slowly. */
async function leaves(page: Page, pc: ScriptedPc): Promise<string[]> {
  const had = usedAt(pc).length;
  await until(() => page.evaluate(async () => {
    const on = globalThis as unknown as { telling: number; told: number }, before = on.told;
    document.dispatchEvent(new Event("visibilitychange"));
    while (on.telling > 0) await new Promise((done) => { setTimeout(done, 20); });
    return on.told > before;
  }));
  return usedAt(pc).slice(had);
}
/** A PC whose settings are told to every page, as a host does it after each change. */
const tells = (pc: ScriptedPc, settings: Record<string, unknown>): void => { pc.gone("question:q1"); pc.preferences = settings; pc.put({ ...pc.entities.get("pc") as Pc, settings }); };

/** The PC serves herdr and has herdr-core beside it. */
function onHerdr(pc: ScriptedPc): void {
  pc.gone("question:q1");
  pc.runtimeHealth = { runtime: "herdr", herdr: { version: "0.9.0" }, herdr_core: { version: "0.1.24", session: "default", running: false }, herdr_runtime: { serving: "herdr", source: "saved", tui: { installed: true, running: true }, app_installed: false, switch_to: "herdr-core", locked: null, default_runtime: "herdr-core" } };
}
/** What a move would take along: an agent that goes on, one that begins anew, a command and an agent that hold it back. */
const moveOf = (status: Partial<MoveStatus> = {}, revision = "one"): MovePlanResponse => ({ available: true, status: { state: "idle", ...status } as MoveStatus, plan: { revision, ready: false, workspaces: [{ workspace_id: "w1", name: "shop", tabs: [{ tab_id: "t1", name: "Tab 1", root: { split: "right", ratio: .5, first: { pane: "p1" }, second: { split: "down", ratio: .5, first: { pane: "p2" }, second: { pane: "p3" } } } }, { tab_id: "t2", name: "Tab 2", root: { pane: "p4" } }] }], panes: [
  { pane_id: "p1", cwd: "/home/me/shop", name: "Pay", verdict: { kind: "resume", agent: "claude", session_id: "s1", argv: [], ended: false } }, { pane_id: "p2", cwd: "/home/me/shop", name: null, verdict: { kind: "fresh", agent: "codex" } },
  { pane_id: "p3", cwd: "/home/me/shop", name: "Server", verdict: { kind: "busy", reason: "command_running", agent: null, command: "npm run dev" } }, { pane_id: "p4", cwd: null, name: null, verdict: { kind: "needs_you", agent: "pi" } },
] } });

/** The time after which nobody waits for the settings any more (firstThat in apps/web/client/later.ts) never comes: what comes then came for a reason. `neverLate` counts it. */
const NEVER_LATE = `{ const had = setTimeout; globalThis.neverLate = 0; globalThis.setTimeout = (act, ms, ...given) => ms === 8000 ? (globalThis.neverLate += 1, 0) : had(act, ms, ...given); }`;

export const SETTINGS_WAYS: Ways = {
  "restored settings apply Chat Markdown, remember all the themes and report choices without font names": { ...DESKTOP, async walk({ page, pc, open }) {
    await unfolded(page);
    tells(pc, { theme: "dark", darkTheme: "gruvbox", lightTheme: "gruvbox-light", markdownStyle: "colorful" });
    await page.addInitScript(telling);
    await page.addInitScript(() => {
      localStorage.setItem("ovis:markdown-style", '"plain"');
      Object.defineProperty(window, "queryLocalFonts", { value: async () => [{ family: "Private Family" }, { family: "Private Family" }] });
    });
    await open("/settings/appearance");
    const group = sheet(page).getByRole("radiogroup", { name: "Dark theme" }), sample = sheet(page).locator(".reply-prose h5");
    await see(group.getByRole("radio", { name: "Gruvbox", exact: true, checked: true }));
    await see(page.locator('html[data-palette="gruvbox"][data-markdown-style="colorful"]'));
    const colors = new Set<string>();
    for (const style of ["Colorful", "Tinted", "Plain", "Editorial"]) {
      await radio(page, "Chat Markdown", style).click();
      await see(sample);
      colors.add(await sample.evaluate((el) => {
        const of = el.parentElement!;
        return [getComputedStyle(el).color, getComputedStyle(of.querySelector("li")!, "::marker").color, getComputedStyle(of.querySelector("code")!).color].join(" ");
      }));
    }
    equal(colors.size, 4);
    await radio(page, "Chat Markdown", "Tinted").click();
    // one from before has a card of its own while it is used
    equal(await group.getByRole("radio").count(), 6);
    await group.getByRole("radio", { name: "Solarized", exact: true }).click();
    await until(() => pc.preferences["markdownStyle"] === "tinted" && pc.preferences["lightTheme"] === "solarized-light");
    await sheet(page).getByRole("button", { name: "Chat font · Browse" }).click();
    await sheet(page).getByRole("searchbox", { name: "Search fonts" }).fill("Private");
    await sheet(page).getByRole("button", { name: "Private Family" }).click();
    await until(async () => (await kept(page))["chatFontFamily"] === '"Private Family"');
    await leaves(page, pc);
    for (const key of ["preference_markdown", "preference_dark_theme", "settings_font_browse", "settings_font_pick"]) ok(usedAt(pc).includes(key), key);
    ok(!JSON.stringify(pc.told).includes("Private"));
    await open("/pane/pay/chat");
    await see(page.locator('html[data-markdown-style="tinted"][data-palette="solarized"]'));
    equal(await page.evaluate(() => localStorage.getItem("ovis:markdown-style")), '"tinted"');
  } },

  "restored settings keep the sidebar and tabs in sync and let a workspace come out of the background": { ...DESKTOP, async walk({ page, pc, open }) {
    await unfolded(page);
    tells(pc, { sidebarRows: "one" });
    pc.put({ ...pc.entities.get("workspace:refund") as Workspace, background: true });
    pc.change("refund", { parent: "retry" });
    await open("/settings/appearance");
    await radio(page, "Sidebar rows", "Two lines").click();
    await sheet(page).getByRole("switch", { name: "Name tabs from the first message" }).click();
    await radio(page, "Agent logos", "Mono").click();
    await radio(page, "Working indicator", "Minimal").click();
    for (const name of ["Background workspaces apart", "Fold helpers under their agent"]) await sheet(page).getByRole("switch", { name }).click();
    await until(() => pc.preferences["sidebarRows"] === "two" && pc.preferences["agentMarks"] === "mono" && pc.preferences["autoTabNames"] === false);
    await open("/pane/pay/chat");
    await see(page.locator('html[data-working-style="minimal"][data-marks="mono"]'));
    await see(page.locator('.list [data-use="list_workspace"] small').filter({ hasText: "결제 중복 막기" }));
    await see(page.locator('.agents [data-row="|pay"] small').filter({ hasText: "checkout-api" }));
    await see(page.locator('[data-use="tab_open"]').filter({ hasText: "Tab 1" }));
    const background = page.locator('[data-use="list_background"]'), workspace = page.locator('.list [data-use="list_workspace"]').filter({ hasText: "환불 화면" });
    await see(background); await gone(workspace);
    await background.click(); await see(workspace);
    await background.click(); await gone(workspace);
    await gone(page.locator('.agents [data-row="|refund"]'));
    pc.change("refund", { status: "blocked" });
    await see(workspace); await see(page.locator('.agents [data-row="|refund"]'));
    pc.put({ ...pc.entities.get("pc") as Pc, settings: { sidebarRows: "one", autoTabNames: true, agentMarks: "color" } });
    await see(page.locator('[data-use="tab_open"]').filter({ hasText: "결제 중복 막기" }));
    await gone(page.locator('.agents [data-row="|pay"] small').filter({ hasText: "checkout-api" }));
  } },

  "restored settings hold a follow-up for an explicit send without losing it after work ends": { ...DESKTOP, async walk({ page, pc, open }) {
    await unfolded(page);
    tells(pc, {});
    await page.addInitScript(telling);
    await open("/settings/chat");
    await sheet(page).getByRole("switch", { name: "Send queued messages automatically" }).click();
    await until(() => pc.preferences["autoSendQueued"] === false);
    await open("/pane/retry/chat");
    const box = page.locator(".composer textarea");
    await box.fill("Keep these words");
    await see(page.locator(".composer").getByRole("button", { name: "Hold message", exact: true }));
    await box.press("Enter");
    const held = page.locator(".mine").filter({ hasText: "Keep these words" });
    await see(held.getByText("Held. It goes out when you press Send."));
    pc.change("retry", { status: "done" });
    await leaves(page, pc);
    ok(usedAt(pc).includes("composer_held_followup"));
    ok(!JSON.stringify(pc.told).includes("Keep these words"));
    deepEqual(pc.typed, []);
    await held.getByRole("button", { name: "Send", exact: true }).click();
    await until(() => pc.typed.includes("retry gets Keep these words"));
  } },

  "restored settings clear a failed hold once the quick reply is kept (#9006)": { ...DESKTOP, async walk({ page, pc, open }) {
    tells(pc, { autoSendQueued: false, showQuickReplies: true, quickReplies: ["Check once more"] });
    pc.chats.set("retry", talk({ type: "user", text: "Check" }, { type: "tool", name: "Bash", summary: "run tests", ok: null }));
    await page.addInitScript(`{
      const put = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function (value, key) {
        if (typeof key === "string" && key.startsWith("held:")) {
          IDBObjectStore.prototype.put = put;
          throw new DOMException("No room", "QuotaExceededError");
        }
        return put.call(this, value, key);
      };
    }`);
    await open("/pane/retry/chat");
    const reply = page.locator(".composer").getByRole("button", { name: "Check once more" });
    const error = page.getByText("Not held: this device could not keep it.");
    await reply.click();
    await see(error);
    await page.evaluate(() => { const now = Date.now; Date.now = () => now() + 1_001; });
    await reply.click();
    await see(page.locator(".mine").filter({ hasText: "Check once more" }).getByText("Held. It goes out when you press Send."));
    await gone(error);
    deepEqual(pc.typed, []);
  } },

  "restored settings change the grouping of steps and the destination of links in the chat": { ...DESKTOP, async walk({ page, pc, open }) {
    await unfolded(page);
    pc.gone("question:q1");
    pc.change("pay", { status: "done" });
    pc.chats.set("pay", talk({ type: "user", text: "Check" }, { type: "text", text: "Looking now." },
      { type: "tool", name: "Bash", summary: "echo foo" }, { type: "tool", name: "Bash", summary: "echo bar" },
      { type: "text", text: "[Local](http://localhost:5173/path) [Outside](https://example.org)" }, { type: "user", text: "Okay" }));
    for (const [pick, mode] of [["Commands only", "commands"], ["Off", "off"], ["Commands & updates", "updates"]] as const) {
      await open("/settings/chat");
      await radio(page, "Collapse work", pick).click();
      await radio(page, "Web links", mode === "off" ? "In Ovis" : "In a new tab").click();
      await open("/pane/pay/chat");
      const log = page.getByRole("log"), local = log.getByRole("link", { name: "Local" });
      await see(local);
      equal(await log.getByRole("link", { name: "Outside" }).getAttribute("target"), "_blank");
      equal(await local.getAttribute("target"), mode === "off" ? null : "_blank");
      if (mode === "updates") await gone(log.getByText("Looking now."));
      else await see(log.getByText("Looking now."));
      if (mode === "off") await see(log.getByText("echo bar", { exact: true }));
      else await gone(log.getByText("echo bar", { exact: true }));
    }
  } },

  "restored settings send one touch key at a time without sending the draft and count the row": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    await page.addInitScript(telling);
    await open("/settings/key-bar");
    const option = sheet(page).getByRole("switch", { name: "Keys over the keyboard in Chat" });
    await option.click();
    await open("/pane/pay/chat");
    const key = page.locator('[data-use="composer_chat_key"]').filter({ hasText: "Tab" }), box = page.locator(".composer textarea");
    await box.fill("Still a draft");
    await gone(key);
    await page.evaluate(() => {
      Object.defineProperty(visualViewport, "height", { configurable: true, get: () => innerHeight - 300 });
      visualViewport!.dispatchEvent(new Event("resize"));
    });
    await see(key); await key.tap();
    await until(() => pc.typed.length > 0);
    deepEqual(pc.typed, ["pay key tab"]);
    equal(await box.inputValue(), "Still a draft");
    await leaves(page, pc);
    ok(usedAt(pc).includes("composer_chat_key"));
    ok(pc.told.some(({ settings }) => settings?.changed["chatKeyRow"] === null));
  } },

  "the rows of the appearance, the terminal and the alerts are counted as they are seen, also those of the fold, and as they are changed": { ...DESKTOP, async walk({ page, pc, open }) {
    tells(pc, {});
    await page.addInitScript(telling);
    await open("/settings/appearance");
    const seen = (): Set<string> => new Set(pc.told.flatMap(({ shown }) => shown ?? [])), fold = sheet(page).locator("summary", { hasText: "More settings" });
    await see(fold);
    await radio(page, "Show thinking", "Folded").click();
    await until(() => pc.preferences["showThinking"] === true);
    await leaves(page, pc);
    for (const row of ["preference_theme", "preference_language", "preference_terminal_size", "preference_thinking"]) ok(seen().has(row), row);
    // what nobody unfolded nobody saw
    for (const row of ["preference_density", "preference_wrap_lines"]) ok(!seen().has(row), row);
    equal(usedAt(pc).filter((name) => name === "preference_thinking").length, 1);
    ok(!usedAt(pc).includes("preference_language"));
    await open("/settings/appearance");
    await fold.click();
    await sheet(page).locator("details details > summary").filter({ hasText: "Files" }).click();
    await sheet(page).getByRole("switch", { name: "Wrap long lines" }).click();
    await leaves(page, pc);
    ok(seen().has("preference_wrap_lines") && usedAt(pc).includes("preference_wrap_lines"));
    await open("/settings/terminal");
    await see(fold);
    await leaves(page, pc);
    ok(seen().has("preference_input_mode") && seen().has("preference_bar_layout") && !seen().has("preference_wheel_speed"));
    await fold.click();
    await sheet(page).getByRole("switch", { name: "Clipboard from a pane" }).click();
    await leaves(page, pc);
    ok(seen().has("preference_wheel_speed") && usedAt(pc).includes("preference_clipboard"));
    // no push comes to this browser, and the open page tells of them: what of is asked for as long as it may
    await open("/settings/alerts");
    const alerts = sheet(page).getByRole("switch", { name: "Get alerts" }), kind = sheet(page).getByRole("switch", { name: "Stops on an error" });
    await see(kind);
    await alerts.click();
    await gone(kind);
    await alerts.click();
    await see(kind);
    await fold.click();
    await radio(page, "Turns that count as finished", "Every turn").click();
    await leaves(page, pc);
    ok(seen().has("preference_alert_error") && seen().has("preference_alert_sound") && usedAt(pc).includes("preference_alert_done"));
  } },

  "the settings have their rows in one order, and most of them in a fold": { ...DESKTOP, async walk({ page, pc, pcs, open }) {
    pc.gone("question:q1");
    // of a PC on herdr-core there is one row more
    pcs.get("mini")!.put({ ...pcs.get("mini")!.entities.get("pc") as Pc, runtime: "herdr" });
    const drawn: Record<string, string[]> = {};
    for (const each of PAGES) {
      await open(`/settings/${each}`);
      await see(sheet(page).locator("[data-row]").first());
      if (each === "alerts") await until(async () => await sheet(page).locator("[data-group=alert-pcs] [data-row]").count() === 3);
      if (each === "terminal") await gone(sheet(page).getByRole("switch", { name: "Show pictures in the terminal" }));
      const rows = await sheet(page).locator("[data-row]").evaluateAll((all) => all.map((row) => ({ fold: row.closest("details") !== null, label: row.querySelector(":scope > div:first-child > span > span:not([aria-hidden])")?.firstChild?.textContent?.trim() ?? "" })));
      // a picture under a row, or a line of buttons, is no row of its own
      drawn[each] = rows.filter(({ label }) => label).map(({ fold, label }) => `${fold ? "> " : ""}${label}`);
    }
    deepEqual(drawn, SETTINGS_ROWS);
  } },

  "agents go on by themselves after a usage limit only once somebody turns that on, for all devices": { ...DESKTOP, async walk({ page, pc, open }) {
    await unfolded(page);
    await open("/settings/usage");
    const goes = sheet(page).getByRole("switch", { name: "Go on after a usage limit" });
    // what it does stands there before anybody turns it on
    await see(sheet(page).getByText("two minutes after the limit resets"));
    equal(await goes.getAttribute("aria-checked"), "false");
    await goes.click();
    await until(() => pc.preferences["goOnAfterLimit"] === true);
    // another device turns it off and on while this page is open
    for (const isOn of [false, true]) {
      pc.preferences["goOnAfterLimit"] = isOn;
      pc.put({ ...pc.entities.get("pc") as Pc, settings: projectNextSettings(pc.preferences) });
      await until(async () => (await goes.getAttribute("aria-checked")) === `${isOn}`);
    }
    // whoever looks for the limits finds it, also where no meter is shown
    await open("/settings");
    await sheet(page).getByRole("searchbox").fill("usage limit");
    await see(sheet(page).getByRole("switch", { name: "Go on after a usage limit", checked: true }));
  } },

  "worktrees are named after their conversation until somebody turns that off, for all devices": { ...DESKTOP, async walk({ page, pc, open }) {
    await unfolded(page);
    await open("/settings/appearance");
    const named = sheet(page).getByRole("switch", { name: "Name worktrees after their conversation" });
    equal(await named.getAttribute("aria-checked"), "true");
    await named.click();
    await until(() => pc.preferences["autoWorktreeNames"] === false);
    await open("/settings/appearance");
    await until(async () => (await named.getAttribute("aria-checked")) === "false");
    await named.click();
    await until(() => pc.preferences["autoWorktreeNames"] === true);
  } },

  "the settings list the quick replies that the chat sends, also where nobody wrote one": { ...DESKTOP, async walk({ page, pc, open }) {
    await unfolded(page);
    pc.gone("question:q1");
    // five in English that nobody chose stand in every record of today's client
    await page.addInitScript(`localStorage.setItem("ovis:settings", JSON.stringify({ language: "ko" }))`);
    pc.put({ ...pc.entities.get("pc") as Pc, settings: { language: "ko", showQuickReplies: true, quickReplies: ["continue", "yes", "no", "commit and push", "retry"] } });
    await open("/settings/chat");
    const first = page.getByRole("textbox", { name: "빠른 답장 1", exact: true });
    equal(await first.inputValue(), "계속");
    await first.fill("계속해");
    await until(() => (pc.preferences["quickReplies"] as string[] | undefined)?.join() === "계속해,yes,no,커밋하고 푸시,다시");
  } },

  "a browser whose first language Ovis has not is shown its next one, and asks for the words of that alone": { ...DESKTOP, async walk({ page, open }) {
    await page.addInitScript(`Object.defineProperty(Navigator.prototype, "language", { get: () => "fr-FR" }); Object.defineProperty(Navigator.prototype, "languages", { get: () => ["fr-FR", "ja-JP", "en-US"] })`);
    await open("/settings/appearance");
    await see(page.locator('html[lang="ja"]'));
    await see(page.getByRole("combobox", { name: "言語" }));
    equal(await page.locator("link[hreflang]:not([rel=words])").evaluateAll((all) => all.map((link) => (link as HTMLLinkElement).hreflang).join()), "ja");
  } },

  "a fold of the settings says how much in it was changed": { ...DESKTOP, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    await open("/settings/appearance");
    const fold = sheet(page).locator("summary", { hasText: "More settings" });
    await see(fold);
    equal(await fold.innerText(), "More settings");
    await fold.click();
    await sheet(page).locator("details details > summary", { hasText: "Sidebar" }).click();
    await sheet(page).getByRole("combobox", { name: "Status indicators" }).click();
    await page.getByRole("option", { name: "Dots", exact: true }).click();
    await see(fold.first().getByText("1 changed"));
    await sheet(page).getByRole("button", { name: "Restore defaults: Status indicators" }).click();
    await gone(fold.getByText("1 changed"));
  } },

  "the search of the settings shows what stands under a row with it, and leads the keyboard there": { ...DESKTOP, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    await open("/settings/alerts");
    const search = sheet(page).getByRole("searchbox", { name: "Search settings" });
    await search.fill("catppuccin");
    await see(results(page).getByRole("radio", { name: "Catppuccin", exact: true }));
    await search.fill("one-tap");
    await results(page).getByRole("switch", { name: "Show above the message box" }).click();
    await see(results(page).getByRole("textbox", { name: "Quick reply 1", exact: true }));
    await results(page).getByRole("link", { name: "Open Appearance" }).press("Enter");
    await see(sheet(page).getByRole("heading", { name: "Appearance", level: 1 }));
    // its fold and the one around that are open
    await until(() => page.evaluate(() => document.activeElement!.getAttribute("data-group") === "composer"));
    await page.keyboard.press("Tab");
    ok(await page.evaluate(() => document.activeElement!.closest("section")?.getAttribute("data-group") === "composer"));
  } },

  "nothing that somebody does is told once the counts are off, in the page that is open and after it was loaded again": { ...DESKTOP, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    await open("/pane/pay");
    const told = (from: number): string[] => pc.told.slice(from).flatMap(({ used, shown }) => [...used ?? [], ...shown ?? []]);
    /** Does what is counted, and has the page tell of it at once, as when somebody leaves it. */
    const goesOn = async (): Promise<void> => {
      for (const [name, there] of [["Terminal", "/terminal"], ["Chat", "/pay"]] as const) {
        await page.locator("main > header").getByRole("link", { name, exact: true }).click();
        await until(() => new URL(page.url()).pathname.endsWith(there));
      }
      const before = pc.told.length;
      await page.evaluate(() => { document.dispatchEvent(new Event("visibilitychange")); });
      await until(() => pc.told.length > before);
    };
    await until(() => pc.told.length > 0);
    await goesOn();
    ok(told(0).includes("view_terminal_by_header"), "nothing was counted at all");
    // the PC counts no more, and the page hears so with the answer to what it tells next
    const last = pc.told.length;
    pc.counting = { untold: false, since: null };
    await goesOn();
    equal(pc.told[last]!.since, 1);
    await page.waitForLoadState("networkidle");
    const from = pc.told.length;
    await goesOn();
    await goesOn();
    await page.reload();
    await goesOn();
    await goesOn();
    const after = pc.told.slice(from);
    ok(after.length > 3);
    deepEqual([told(from), after.filter(({ since, settings }) => since !== undefined || settings !== undefined)], [[], []]);
    // nor does this device keep what told it from another one
    equal(await page.evaluate(() => localStorage.getItem("ovis:count-device")), null);
  } },

  "each button, menu, shortcut, field and page is told by its name, and of the settings which ones were changed, but nothing that somebody wrote": { ...DESKTOP, async walk({ page, pc, open }) {
    const shown = (): Set<string> => new Set(pc.told.flatMap(({ shown }) => shown ?? [])), settingsTold = () => pc.told.flatMap(({ settings }) => settings ?? []);
    pc.gone("question:q1");
    await page.addInitScript(telling);
    // a choice of its own words, one that is none of them, and one that is as it came; the ones that all devices share this PC knows itself
    await page.addInitScript(() => { localStorage.setItem("ovis:settings", JSON.stringify({ chatWidth: "wide", wrapCode: true, terminalFontFamily: "Comic Secret", density: "comfortable", quickReplies: ["a secret reply"] })); });
    await open("/pane/pay");
    deepEqual(await leaves(page, pc), []);
    const [{ list, device, changed }] = settingsTold() as [{ list: number; device: string; changed: Record<string, string | null> }];
    deepEqual([list, changed], [LIST, { chatWidth: "wide", terminalFontFamily: null, wrapCode: null }]);
    match(device, /^[0-9a-f]{32}$/);
    // once a day and not with every word of the PC, unless a setting is another by then, also one that all devices share
    pc.put({ ...pc.entities.get("pc") as Pc });
    await leaves(page, pc);
    equal(settingsTold().length, 1);
    pc.put({ ...pc.entities.get("pc") as Pc, settings: { theme: "dark" } });
    // a page is light by itself here, and would not show that it has heard of that
    await see(page.locator("html[data-theme=dark]"));
    await leaves(page, pc);
    equal(settingsTold().length, 2);
    // a shortcut, a field however much is written in it, a menu of a row and what is chosen there
    await page.keyboard.press("Control+Shift+K");
    await page.keyboard.type("a secret word");
    deepEqual(await leaves(page, pc), ["key_search", "sidebar_filter"]);
    await page.keyboard.press("Escape");
    await page.locator(".pane > header").click({ button: "right" });
    await page.keyboard.press("Escape");
    // what was done before the PC had said that it counts goes too
    await open("/settings/chat");
    await see(sheet(page));
    await sheet(page).getByRole("searchbox").pressSequentially("a secret wish");
    deepEqual(await leaves(page, pc), ["page_appearance", "settings_search"]);
    ok(shown().has("settings_search") && shown().has("tab_new"), "what stood there was not told");
    equal(new Set(settingsTold().map(({ device }) => device)).size, 1);
    ok(!/secret/i.test(JSON.stringify(pc.told)), "what somebody wrote was told");
  } },
  "nothing that is done on another PC is counted, neither in its pane nor in its menus nor by a key, and what a key does here is counted as the button for it": { ...DESKTOP, async walk({ page, pc, open }) {
    const shown = (): Set<string> => new Set(pc.told.flatMap(({ shown }) => shown ?? []));
    pc.gone("question:q1");
    await page.addInitScript(telling);
    await open("/pc/mini/pane/flag");
    await see(page.locator(".composer"));
    // its other face by the key, its menu by the button, the mouse and what is chosen there
    await page.keyboard.press("Control+Shift+J");
    await see(page.locator(".terminal"));
    await page.locator("main > header").getByRole("button", { name: "More" }).click();
    await page.getByRole("menuitem", { name: "Copy link" }).click();
    await page.locator(".list a[href*='/pc/mini/pane/']").first().click({ button: "right" });
    await page.keyboard.press("Escape");
    deepEqual(await leaves(page, pc), []);
    ok(![...shown()].some((name) => /^(?:pane|terminal|chat|composer|bar)(?:_|$)/.test(name)), [...shown()].join(" "));
    // the search is this page's own
    await page.keyboard.press("Control+Shift+K");
    await page.keyboard.type("pay");
    deepEqual(await leaves(page, pc), ["key_search", "sidebar_filter"]);
    await page.keyboard.press("Escape");
    // a command taken from the list with Enter is taken as by a press
    await open("/pane/pay");
    await page.locator(".composer textarea").fill("/");
    await see(page.locator(".composer").getByRole("option").first());
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    ok((await leaves(page, pc)).includes("composer_pick"));
  } },
  "the small window of the desktop app tells what is done in it as done on a computer, and nothing before somebody has it before them": { ...DESKTOP, size: { width: 360, height: 480 }, async walk({ page, pc, open }) {
    // as the app hands itself to that page (apps/desktop/src/preload.ts), which it keeps out of sight
    await page.addInitScript(() => {
      const does = (): void => {}, no = async (): Promise<boolean> => false;
      Object.assign(globalThis, { isUp: false, ovisApp: { version: "0.6.0", window: "tray", alert: no, takeBack: does, isSeen: no, tell: does, show: does, onOpen: does, tray: { fits: does, hide: does, quit: does, onUpdate: does, update: does } } });
      Object.defineProperty(document, "hidden", { get: () => !(globalThis as unknown as { isUp: boolean }).isUp });
    });
    const turns = (isUp: boolean): Promise<void> => page.evaluate((isUp) => { Object.assign(globalThis, { isUp }); document.dispatchEvent(new Event("visibilitychange")); }, isUp);
    pc.counting = { untold: true, since: null };
    await open("/tray");
    const opens = page.getByRole("button", { name: "Open Ovis" });
    await see(opens);
    await page.waitForLoadState("networkidle");
    equal(pc.told.length, 0);
    await turns(true);
    await until(() => pc.told.length > 0);
    deepEqual([...pc.told], [{ opened: "desktop-app", width: "wide" }]);
    // what is counted is said in the large window, where there is room for it
    await Bun.sleep(1_500);
    equal(await page.getByRole("status", { name: "Anonymous usage counts" }).count(), 0);
    equal(pc.told.length, 1);
    pc.counting = { untold: false, since: 1 };
    await turns(false);
    await turns(true);
    await until(() => pc.told.length > 2);
    await opens.click();
    await turns(false);
    await until(() => pc.told.some(({ used }) => used?.length));
    deepEqual([pc.told.flatMap(({ used }) => used ?? []), new Set(pc.told.map(({ width }) => width))], [["tray_open"], new Set(["wide"])]);
    ok(pc.told.some(({ shown }) => shown?.includes("tray_quit")), "what stood there was not told");
  } },
  "what somebody types stays in its field though the page is drawn anew in that very moment": { ...DESKTOP, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    // as the answer to a request that had to wait: the settings are told of anew before the field's own page hears of the letter
    await page.addInitScript(() => { document.addEventListener("input", () => { dispatchEvent(new StorageEvent("storage", { key: "ovis:settings" })); }, true); });
    await open("/settings/alerts");
    const search = sheet(page).getByRole("searchbox", { name: "Search settings" });
    await search.click();
    await page.keyboard.type("slarized");
    equal(await search.inputValue(), "slarized");
    await page.keyboard.press("Home");
    await page.keyboard.press("ArrowRight");
    await page.keyboard.type("o");
    deepEqual(await search.evaluate((one: HTMLInputElement) => [one.value, one.selectionStart]), ["solarized", 2]);
    await see(results(page).getByRole("radio", { name: "Solarized", exact: true }));
    await search.fill("");
    await gone(results(page));
    // a syllable that an input method still makes goes on as well; only Chromium lets a test make one
    if (page.context().browser()!.browserType().name() !== "chromium") return;
    const keys = await page.context().newCDPSession(page);
    for (const [steps, whole] of [[["ㅎ", "하", "한"], "한"], [["ㄱ", "그", "글"], "글"]] as const) {
      for (const text of steps) await keys.send("Input.imeSetComposition", { text, selectionStart: 1, selectionEnd: 1 });
      await keys.send("Input.insertText", { text: whole });
    }
    equal(await search.inputValue(), "한글");
  } },

  "the search of the settings finds what is folded away of an agent": { ...DESKTOP, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const agent = (id: string, name: string) => ({ id, name, detect: { binaries: [id] }, sign_in: null, install: null, no_install: null, min_version: null, state: { installed: true, binary: `/usr/local/bin/${id}`, on_path: true, version: "1.0.0", version_error: null, meets_min_version: true } });
    pc.catalog = { platform: "linux", agents: [agent("claude", "Claude Code"), agent("codex", "Codex")] };
    pc.integrations = { integrations: [{ target: "codex", label: "codex", command: "codex", available: true, state: "outdated" }] };
    await open("/settings/alerts");
    const search = sheet(page).getByRole("searchbox", { name: "Search settings" }), of = (name: string) => results(page).getByRole("combobox", { name: `${name} · Permissions` });
    await search.fill("permissions");
    await see(of("Claude Code"));
    await see(of("Codex"));
    await search.fill("codex session resume");
    await see(results(page).getByText("herdr integration install codex"));
    await gone(of("Claude Code"));
    // by its name alone it stands there as in the list
    await search.fill("codex");
    await see(of("Codex"));
    await gone(of("Claude Code"));
  } },

  "an agent is installed from the settings, and its terminal can be watched meanwhile": { ...DESKTOP, async walk({ page, pc, open }) {
    await unfolded(page);
    pc.gone("question:q1");
    const has = (...there: string[]): void => { pc.catalog = catalogOf(there); };
    has("claude");
    await open("/settings/agents");
    const press = (name: string) => sheet(page).getByRole("button", { name, exact: true }), others = (count: number) => sheet(page).getByText(`Install another agent (${count})`, { exact: true });
    await see(others(2));
    pc.installRefusal = { code: "platform_unsupported", message: "Ovis has no install commands for this operating system" };
    await press("Install Codex").click();
    await see(sheet(page).getByRole("alert").getByText("Codex did not install. Ovis has no install commands for this operating system"));
    pc.installRefusal = null;
    const goOn = pc.hold(/^agent-catalog\/install$/);
    await press("Try installing Codex again").click();
    // until the PC has answered there is neither a second one nor a terminal to look at
    equal(await press("Installing Codex…").getAttribute("aria-disabled"), "true");
    goOn();
    await see(press("Installing Codex… Open terminal"));
    deepEqual(pc.installs, ["codex", "codex"]);
    await press("Installing Codex… Open terminal").click();
    await until(() => page.url().includes("/count"));
    await gone(sheet(page));
    // it runs on while the settings are closed, and they know of it as they come back
    await page.goBack();
    await see(others(2));
    await see(press("Installing Codex… Open terminal"));
    await press("Installing Codex… Open terminal").focus();
    has("claude", "codex");
    await gone(press("Installing Codex… Open terminal"));
    await see(others(1));
    // the tile is gone, and the keyboard with it unless it is put somewhere
    ok(await press("Check again").evaluate((one) => one === document.activeElement));
    await see(sheet(page).getByRole("combobox", { name: "Codex · Permissions" }));
    equal(pc.installs.length, 2);
  } },

  "a PC without an agent shows at once what can be installed, and goes on showing it as one comes": { ...DESKTOP, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.catalog = catalogOf([]);
    await open("/settings/agents");
    const press = (name: string) => sheet(page).getByRole("button", { name, exact: true });
    await see(press("Install Codex"));
    await see(sheet(page).getByText("Install an agent (3)", { exact: true }));
    // above what is no agent
    ok((await press("Install Codex").boundingBox())!.y < (await sheet(page).locator("summary", { hasText: "More settings" }).boundingBox())!.y);
    pc.catalog = catalogOf(["claude"]);
    await press("Check again").click();
    await see(sheet(page).getByRole("combobox", { name: /^Claude.* · Permissions$/ }));
    ok(await press("Install Codex").isVisible());
    // whoever comes back finds it folded, as with any agent there
    await open("/settings/agents");
    await see(sheet(page).getByText("Install another agent (2)", { exact: true }));
    equal(await press("Install Codex").isVisible(), false);
  } },

  "a page of the settings that only waits for its PC does not say that this cannot be reached": { ...DESKTOP, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.silent = true;
    for (const name of ["agents", "browser", "runtime", "experimental", "github", "devices"]) {
      await open(`/settings/${name}`);
      const said = sheet(page).getByRole("status").filter({ hasText: /Connecting|Cannot reach|offline/ }).first();
      await see(said);
      equal(await said.innerText(), "Connecting…", name);
    }
    // one that does not answer is said to be so, once that is known
    pc.silent = false;
    await open("/settings/permissions");
    await until(async () => await sheet(page).getByRole("combobox").first().isEnabled());
    pc.off = true;
    pc.cut();
    await see(sheet(page).getByRole("status").filter({ hasText: /^Cannot reach .+\. Changes cannot be saved while this PC is offline\.$/ }));
  } },

  "an install that may have begun is looked for before it is tried again, on another PC as well": { ...DESKTOP, async walk({ page, pc, pcs, open }) {
    await unfolded(page);
    pc.gone("question:q1");
    const mini = pcs.get("mini")!;
    mini.catalog = catalogOf(["claude"]);
    await open("/settings/agents");
    const there = sheet(page).locator("[data-group=other-pcs]");
    await there.getByRole("group", { name: "PC", exact: true }).getByRole("button", { name: /^맥미니/ }).click();
    const press = (name: string) => there.getByRole("button", { name, exact: true }), unsure = (why: string) => there.getByRole("alert").getByText(`It is not certain whether Codex is installed. ${why}`);
    // it was begun there, and only the answer is lost
    mini.installsLost = 1;
    await press("Install Codex").click();
    await see(unsure("No answer from the PC. It may have been done all the same."));
    deepEqual(mini.installs, ["codex"]);
    mini.installRefusal = { code: "install_running", message: "Codex is already being installed on this PC." };
    await press("Try installing Codex again").click();
    await see(unsure("An install of it was running on this PC already."));
    equal(mini.installs.length, 2);
    // its terminal is known by the name that the PC gave to the tab
    await gone(press("Open terminal"));
    mini.put({ kind: "tab", id: "installs", name: "Install Codex", shape: { pane: [...mini.entities.values()].flatMap((one) => one.kind === "pane" ? one.id : [])[0]! }, alone: null });
    await see(press("Open terminal"));
    // it has come by the time that somebody tries once more: no installer runs again
    const answer = mini.hold(/^agent-catalog$/);
    await press("Try installing Codex again").click();
    await see(press("Installing Codex…"));
    mini.installRefusal = null;
    mini.catalog = catalogOf(["claude", "codex"], ["pi"]);
    answer();
    await see(there.locator("[data-row]").filter({ hasText: "Codex" }));
    await gone(there.getByRole("alert"));
    equal(mini.installs.length, 2);
    // one that is there and does not start can be installed anew
    await press("Install pi").or(press("Try installing pi again")).click();
    await see(press("Installing pi… Open terminal"));
    equal(mini.installs.at(-1), "pi");
    mini.catalog = catalogOf(["claude", "codex", "pi"]);
    await gone(press("Installing pi… Open terminal"));
  } },

  "an installer that ended without the agent leaves its terminal and a retry button (#8730, #8979)": { ...DESKTOP, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const report = (pane_id: string, installed = false): void => {
      pc.catalog = { ...catalogOf(installed ? ["claude", "codex"] : ["claude"]), installs: { codex: { pane_id, ended: true } } };
    };
    report("earlier");
    await page.clock.install();
    await open("/settings/agents");
    const press = (name: string) => sheet(page).getByRole("button", { name, exact: true });
    await sheet(page).getByText("Install another agent (2)", { exact: true }).click();
    await press("Install Codex").click();
    await see(press("Installing Codex… Open terminal"));
    // A report from the previous terminal cannot end this attempt.
    await page.clock.fastForward(6_000);
    await see(press("Installing Codex… Open terminal"));
    report("count");
    await page.clock.fastForward(15_000);
    await see(sheet(page).getByRole("alert").getByText("Codex did not install. The installer stopped. Check the terminal for details."));
    await press("Open terminal").click();
    await until(() => page.url().includes("/count"));
    await page.goBack();
    await sheet(page).getByText("Install another agent (2)", { exact: true }).click();
    report("earlier");
    await press("Try installing Codex again").click();
    await see(press("Installing Codex… Open terminal"));
    deepEqual(pc.installs, ["codex", "codex"]);
    report("count", true);
    await page.clock.fastForward(6_000);
    await see(sheet(page).getByText("Install another agent (1)", { exact: true }));
    await gone(press("Try installing Codex again"));
  } },

  "checking again after a manual install clears the earlier failure (#8730, #8979)": { ...DESKTOP, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.catalog = { ...catalogOf(["claude"]), installs: { codex: { pane_id: "count", ended: true } } };
    await open("/settings/agents");
    const press = (name: string) => sheet(page).getByRole("button", { name, exact: true });
    await sheet(page).getByText("Install another agent (2)", { exact: true }).click();
    await press("Install Codex").click();
    await see(press("Try installing Codex again"));
    const failure = sheet(page).getByRole("alert").getByText(/Codex did not install/);
    await see(failure);
    pc.catalog = catalogOf(["claude", "codex"]);
    await press("Check again").click();
    await see(sheet(page).getByText("Install another agent (1)", { exact: true }));
    await gone(failure);
    deepEqual(pc.installs, ["codex"]);
  } },

  "closing an install terminal lets the user start over (#8730, #8979)": { ...DESKTOP, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.catalog = { ...catalogOf(["claude"]), installs: { codex: { pane_id: "count", ended: false } } };
    await open("/settings/agents");
    const press = (name: string) => sheet(page).getByRole("button", { name, exact: true });
    await sheet(page).getByText("Install another agent (2)", { exact: true }).click();
    await press("Install Codex").click();
    await see(press("Installing Codex… Open terminal"));
    pc.gone("pane:count");
    pc.catalog = { ...catalogOf(["claude"]), installs: {} };
    await see(press("Install Codex"));
    deepEqual(pc.installs, ["codex"]);
  } },

  "an install that takes long keeps the way to its terminal": { ...DESKTOP, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.catalog = catalogOf(["claude"]);
    await page.clock.install();
    await open("/settings/agents");
    const press = (name: string) => sheet(page).getByRole("button", { name, exact: true });
    await sheet(page).getByText("Install another agent (2)", { exact: true }).click();
    await press("Install Codex").click();
    await see(press("Installing Codex… Open terminal"));
    await page.clock.fastForward(10 * 60_000);
    await see(sheet(page).getByRole("alert").getByText("It is not certain whether Codex is installed. It takes too long. Look at its terminal before you try again."));
    // a PC that takes no second one says nothing about the first
    pc.installRefusal = { code: "command_refused", message: "The PC does not take this now." };
    await press("Try installing Codex again").click();
    await see(sheet(page).getByRole("alert").getByText("It is not certain whether Codex is installed. The PC does not take this now."));
    await press("Open terminal").click();
    await until(() => page.url().includes("/count"));
    deepEqual(pc.installs, ["codex", "codex"]);
  } },

  "what somebody was writing in the settings is still there after a search": { ...DESKTOP, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.dev.devices = [{ id: "0000000000000001", label: "Chrome (Mac)", role: "drive", created_at: "2026-12-20T00:00:00Z", last_seen_at: "2026-12-20T00:00:00Z", current: true }];
    await open("/settings/devices");
    await sheet(page).getByRole("button", { name: "Actions for Chrome · Mac" }).click();
    await page.getByRole("menuitem", { name: "Rename" }).click();
    const name = sheet(page).getByRole("textbox", { name: "Device name" }), search = sheet(page).getByRole("searchbox", { name: "Search settings" });
    await name.fill("Desk");
    await search.fill("quick replies");
    await see(results(page));
    await gone(name);
    await search.press("Escape");
    await gone(results(page));
    await see(name);
    equal(await name.inputValue(), "Desk");
  } },

  "the way to herdr-core is offered once the PC is back that was away as it was asked": { ...DESKTOP, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.runtimeHealth = { runtime: "herdr", herdr: { version: "0.9.0", runtime: "herdr" }, herdr_core: { version: "0.1.24", session: "default", running: false }, herdr_runtime: { serving: "herdr", source: "saved", tui: { installed: true, running: true }, app_installed: true, switch_to: "herdr-core", locked: null, fallback: null, default_runtime: "herdr-core" } } as unknown as typeof pc.runtimeHealth;
    pc.runtimeMove = "fails";
    await open("/settings/runtime");
    await until(() => pc.moveAsks > 0);
    const move = sheet(page).getByRole("button", { name: "Move…" });
    // it could not look yet, and the plain switch would leave the terminals behind
    await until(async () => await move.getAttribute("aria-busy") === "true");
    equal(await sheet(page).getByRole("button", { name: "Use this" }).count(), 0);
    pc.off = true;
    pc.cut();
    await see(sheet(page).getByRole("status").filter({ hasText: "offline" }));
    pc.runtimeMove = moveOf();
    pc.off = false;
    await until(async () => await move.count() > 0 && await move.isEnabled());
  } },

  "everything is moved to herdr-core from the settings, once what is lost is agreed to and nothing works any more": { ...DESKTOP, async walk({ page, pc, open }) {
    onHerdr(pc);
    pc.runtimeMove = moveOf();
    await open("/settings/runtime");
    await sheet(page).getByRole("button", { name: "Move…" }).click();
    const window = page.getByRole("dialog", { name: "Move everything to herdr-core" }), press = (name: string): Promise<void> => window.getByRole("button", { name, exact: true }).click(), line = (id: string): Locator => window.locator(`[data-moves="${id}"]`);
    for (const [id, text] of [["p1", "Continues the same conversation"], ["p2", "Starts new (no conversation found)"], ["p3", "npm run dev running"], ["p4", "End it yourself"]] as const) await see(line(id).getByText(text));
    // consent is for the plan that is seen: another one asks for it anew
    const goes = window.getByRole("button", { name: "Move everything once all work is done" }), agree = window.getByRole("checkbox");
    equal(await goes.isDisabled(), true);
    await agree.check();
    await until(async () => !await goes.isDisabled());
    pc.runtimeMove = moveOf({}, "two");
    await until(async () => await goes.isDisabled());
    // also where the first one is back: the answer before the last has been drawn by then
    pc.runtimeMove = moveOf();
    const asked = pc.moveAsks;
    await until(() => pc.moveAsks >= asked + 2);
    deepEqual([await goes.isDisabled(), await agree.isChecked()], [true, false]);
    pc.runtimeMove = moveOf({}, "two");
    const again = pc.moveAsks;
    await until(() => pc.moveAsks >= again + 2);
    await agree.check();
    pc.onMove = () => { pc.runtimeMove = moveOf({ state: "waiting", revision: "two" }, "two"); return undefined; };
    await goes.click();
    await see(window.getByText("2 panes are at work. Everything moves at once when they are done."));
    deepEqual(pc.moveAsked, [["POST", { revision: "two" }]]);
    // an agent is ended in its own pane, and never from here
    equal(await line("p4").getByRole("link", { name: "Open the agent's pane" }).getAttribute("href"), "/pane/p4/terminal");
    // the command that is shown is ended, and by force only once that was offered
    pc.onMove = () => { pc.runtimeMove = moveOf({ state: "waiting", revision: "two", stopping: [{ pane_id: "p3", force: false }] }, "two"); return undefined; };
    await line("p3").getByRole("button", { name: "End", exact: true }).click();
    await see(line("p3").getByRole("button", { name: "Ending…" }));
    pc.runtimeMove = moveOf({ state: "waiting", revision: "two", stopping: [{ pane_id: "p3", force: true }] }, "two");
    await line("p3").getByRole("button", { name: "Force end" }).click();
    await until(() => pc.moveAsked.length > 2);
    deepEqual(pc.moveAsked.slice(1), [["POST /stop", { pane_id: "p3", command: "npm run dev" }], ["POST /stop", { pane_id: "p3", command: "npm run dev", force: true }]]);
    // all at once: what it would end is named, by the PC's list, and only that is ended
    pc.runtimeMove = moveOf({ state: "waiting", revision: "two" }, "two");
    pc.onMove = (_, body) => (body as { token?: string }).token ? "The panes changed since you looked" : { token: "these", panes: [{ pane_id: "p3", command: "npm run dev" }] };
    await press("End all and move now");
    await see(window.getByRole("alert").getByText("npm run dev · Server"));
    await press("End and move");
    await see(window.getByRole("alert").getByText("The panes changed since you looked"));
    deepEqual(pc.moveAsked.slice(3), [["POST /stop-all", {}], ["POST /stop-all", { token: "these" }]]);
    pc.runtimeMove = moveOf({ state: "moving", step: "building", done: 1, total: 4 }, "two");
    await see(window.locator("[data-step='now']").getByText("1/4"));
    equal(await window.locator("[data-step='done']").count(), 1);
    // the PC goes on by itself: whoever leaves is led back to it
    await page.keyboard.press("Escape");
    await gone(window);
    await sheet(page).getByRole("button", { name: "Moving…" }).click();
    await see(window.locator("[data-step='now']").getByText("1/4"));
    pc.runtimeMove = moveOf({ state: "done" }, "two");
    await see(window.getByText("Now running on herdr-core. To go back to herdr, switch the runtime again."));
  } },

  "the plain switch to herdr-core waits until the PC has said whether everything can be moved": { ...DESKTOP, async walk({ page, pc, open }) {
    onHerdr(pc);
    pc.runtimeMove = moveOf();
    let answers = Promise.withResolvers<void>();
    pc.moveWaits = answers.promise;
    await open("/settings/runtime");
    const move = sheet(page).getByRole("button", { name: "Move…" });
    await see(move);
    const use = sheet(page).getByRole("button", { name: "Use this" });
    deepEqual([await move.isDisabled(), await use.count()], [true, 0]);
    answers.resolve();
    await until(async () => !await move.isDisabled());
    // what it said counts no more once it was away
    answers = Promise.withResolvers<void>();
    pc.moveWaits = answers.promise;
    const before = pc.moveAsks;
    pc.off = true;
    pc.cut();
    await see(sheet(page).getByRole("status").filter({ hasText: "offline" }));
    pc.off = false;
    await until(() => pc.moveAsks > before);
    await until(async () => await move.getAttribute("aria-busy") === "true");
    deepEqual([await move.isDisabled(), await use.count()], [true, 0]);
    // that it could not look does not say that nothing can be moved: it is asked once more
    pc.runtimeMove = "fails";
    const asks = pc.moveAsks;
    answers.resolve();
    await until(() => pc.moveAsks > asks);
    deepEqual([await move.isDisabled(), await use.count()], [true, 0]);
    // where it says so the plain switch is there
    pc.runtimeMove = { available: false, reason: "herdr_app", status: { state: "idle" } };
    await see(use);
    equal(await move.count(), 0);
  } },

  "a move to herdr-core that failed says what it left behind, reopens only what is shown, and what earlier ones left is ended by name": { ...DESKTOP, async walk({ page, pc, open }) {
    onHerdr(pc);
    pc.runtimeMove = moveOf({ state: "interrupted", reason: "server_stopped", left: [{ pane_id: "p1", agent: "claude", why: "herdr_core_copy_ended" }, { pane_id: "p2", agent: "codex", why: "running_on_herdr_core" }, { pane_id: "p9", agent: "pi", why: "start_failed: no such folder" }], reopen: { move: "m1", panes: ["p1"] } });
    await open("/settings/runtime");
    await sheet(page).getByRole("button", { name: "Move…" }).click();
    const window = page.getByRole("dialog", { name: "Move everything to herdr-core" });
    await see(window.getByText("A server stopped partway; nothing was put back. Check the agents listed below."));
    for (const text of ["Still running on herdr-core:", "It could not start: no such folder", "Pay"]) await see(window.getByText(text));
    pc.onMove = () => { pc.runtimeMove = moveOf({ state: "rolled_back", reason: "agent_busy", left: [], uncleared: true }); return { reopened: 1, failed: 0, unconfirmed: 0 }; };
    await window.getByRole("button", { name: "Reopen 1 agent in herdr" }).dblclick();
    await see(window.getByText("Some terminals the move started on herdr-core may still run."));
    deepEqual(pc.moveAsked, [["POST /reopen", { move: "m1", panes: ["p1"] }]]);
    // the plan is asked for anew, and whoever wants to leave meanwhile is not held; but nothing is begun with one that may be old
    const held = Promise.withResolvers<void>();
    pc.moveWaits = held.promise;
    await window.getByRole("button", { name: "Try again" }).click();
    await see(window.locator('[data-moves="p1"]'));
    equal(await window.getByRole("button", { name: /^Move everything|^Wait/ }).isDisabled(), true);
    await page.keyboard.press("Escape");
    await gone(window);
    held.resolve();
    pc.moveWaits = null;
    // one that an earlier move left holds the next one back
    pc.moveAsked.length = 0;
    pc.runtimeMove = { ...moveOf(), previous: { checked: true, shells: 1, running: [{ command: "vim", cwd: "/home/me/shop" }], others: 0 } } as MovePlanResponse;
    await page.reload();
    await see(sheet(page).getByText("vim · /home/me/shop"));
    equal(await sheet(page).getByRole("button", { name: "Move…" }).isDisabled(), true);
    pc.onMove = (_, body) => { if (!(body as { token?: string }).token) return { token: "shell", shells: [{ cwd: "/home/me/docs" }] }; pc.runtimeMove = moveOf(); return { ended: 1, skipped: 0, previous: null }; };
    await sheet(page).getByRole("button", { name: "End the shell…" }).click();
    await see(sheet(page).getByRole("alert").getByText("/home/me/docs"));
    await sheet(page).getByRole("button", { name: "End", exact: true }).click();
    await until(async () => !await sheet(page).getByRole("button", { name: "Move…" }).isDisabled());
    deepEqual(pc.moveAsked, [["POST /end-previous", {}], ["POST /end-previous", { token: "shell" }]]);
    // what an earlier look found is not offered while a later one is on its way
    pc.runtimeMove = { ...moveOf(), previous: { checked: true, shells: 1, running: [], others: 0 } } as MovePlanResponse;
    await page.reload();
    const ends = sheet(page).getByRole("button", { name: "End the shell…" }), answers = Promise.withResolvers<void>();
    await see(ends);
    pc.moveWaits = answers.promise;
    pc.off = true;
    pc.cut();
    await see(sheet(page).getByRole("status").filter({ hasText: "offline" }));
    await gone(ends);
    pc.off = false;
    await see(sheet(page).locator("button[aria-busy=true]"));
    equal(await ends.count(), 0);
    answers.resolve();
    await see(ends);
    pc.moveWaits = null;
    // without it on the PC it is installed first, and then shown and not begun
    pc.runtimeMove = { available: false, reason: "no_herdr_core", install: { version: "0.1.30" }, status: { state: "idle" } };
    await page.reload();
    // it was installed, and the plan did not come: the next press shows that, though the PC installs it no second time
    pc.onMove = () => { pc.runtimeMove = "fails"; return undefined; };
    const installs = sheet(page).getByRole("button", { name: "Install and move…" });
    await installs.click();
    await see(sheet(page).getByRole("alert").getByText("the PC did not look"));
    // why it was refused is told also where the plan does not come either
    pc.onMove = () => "no room on the disk";
    await installs.click();
    await see(sheet(page).getByRole("alert").getByText("no room on the disk"));
    pc.onMove = () => { pc.runtimeMove = moveOf(); return "herdr-core is installed"; };
    await installs.click();
    await see(window.locator('[data-moves="p1"]'));
    deepEqual(pc.moveAsked.slice(2), [["POST /install", null], ["POST /install", null], ["POST /install", null]]);
  } },

  "a key that is chosen in the settings works at once, and stands beside what it does": { ...DESKTOP, async walk({ page, pc, open }) {
    pc.onChange = () => null;
    await open("/pane/pay");
    const plus = page.getByRole("button", { name: "New tab", exact: true });
    await see(plus);
    equal(await plus.getAttribute("title"), "New tab");
    await page.keyboard.press("Control+Shift+Comma");
    await sheet(page).getByRole("link", { name: "Shortcuts" }).click();
    const record = sheet(page).getByRole("button", { name: "Record shortcut for New tab" }), said = sheet(page).getByRole("status");
    await record.click();
    await see(said.getByText("Press the new shortcut, or Escape to cancel."));
    // that of another does nothing meanwhile: the last one would lead to who waits
    for (const [keys, why] of [["Control+Shift+KeyK", "Already assigned"], ["KeyA", "Hold Ctrl or Alt, with or without Shift, and press a key."], ["Control+Enter", "That key cannot be a shortcut."], ["Control+KeyC", "Your browser or operating system keeps that shortcut."], ["Control+Shift+Digit1", "Already assigned"]] as const) {
      await page.keyboard.press(keys);
      await see(said.getByText(why));
    }
    match(page.url(), /\/settings\/shortcuts$/);
    // Escape ends this alone, and so does whoever goes on to write elsewhere
    await page.keyboard.press("Escape");
    await gone(said);
    await see(record);
    await record.click();
    await sheet(page).getByRole("searchbox", { name: "Search settings" }).pressSequentially("tab");
    await see(results(page).getByRole("button", { name: "Record shortcut for New tab" }));
    await sheet(page).getByRole("searchbox", { name: "Search settings" }).fill("");
    equal(await keysOf(page), undefined);
    await record.click();
    await page.keyboard.press("Control+Shift+KeyY");
    await see(sheet(page).getByRole("combobox", { name: "New tab" }).getByText("Ctrl+⇧+Y"));
    deepEqual(await keysOf(page), { "new-tab": "y" });
    await page.keyboard.press("Escape");
    await gone(sheet(page));
    await until(async () => await plus.getAttribute("title") === "New tab Ctrl+Shift+Y");
    await page.keyboard.press("Control+Shift+KeyY");
    await until(() => pc.layouts.length === 1);
    deepEqual(pc.layouts.map((change) => change.do), ["new_tab"]);
  } },

  "a key that programs in a terminal use is kept only once somebody says so, and one of the browser is told of": { ...DESKTOP, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    await open("/settings/shortcuts");
    const record = sheet(page).getByRole("button", { name: "Record shortcut for Rename tab" }), warning = sheet(page).getByRole("status").filter({ hasText: "Ctrl+R is a terminal key" }), button = (name: string) => sheet(page).getByRole("button", { name, exact: true });
    await record.click();
    await page.keyboard.press("Control+KeyR");
    await see(warning);
    await button("Cancel").click();
    await gone(warning);
    equal(await keysOf(page), undefined);
    ok(await record.evaluate((one) => one === document.activeElement));
    await record.press("Enter");
    await page.keyboard.press("Control+KeyR");
    await button("Save anyway").click();
    await gone(button("Save anyway"));
    deepEqual(await keysOf(page), { "rename-tab": "ctrl+r" });
    await see(warning);
    // a row that the search found by its warning stays while another key is pressed for it
    const search = sheet(page).getByRole("searchbox", { name: "Search settings" });
    await search.fill("terminal key");
    await see(warning);
    await record.click();
    await see(sheet(page).getByText("Press the new shortcut, or Escape to cancel."));
    await page.keyboard.press("Escape");
    await see(warning);
    await search.fill("");
    await button("Restore defaults: Rename tab").click();
    await gone(warning);
    deepEqual(await keysOf(page), {});
    // from the list one may choose what the browser has, too
    await sheet(page).getByRole("combobox", { name: "Rename tab" }).click();
    equal(await page.getByRole("option", { name: "Ctrl+⇧+K — Already assigned" }).getAttribute("aria-disabled"), "true");
    await page.getByRole("option", { name: "Ctrl+⇧+T", exact: true }).click();
    await see(sheet(page).getByText("Your browser or operating system may intercept Ctrl+⇧+T."));
    deepEqual(await keysOf(page), { "rename-tab": "t" });
  } },

  "a key that today's settings or another window gave to something else is not had twice": { ...DESKTOP, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    // today's list of keys has neither the one for who waits nor the one to what one said
    await page.addInitScript(() => { if (!localStorage.getItem("ovis:settings")) localStorage.setItem("ovis:settings", JSON.stringify({ shortcutOverrides: { palette: "1", "focus-input": "m" } })); });
    await open("/settings/shortcuts");
    for (const lost of ["Open next waiting pane", "Jump to my message"]) await see(sheet(page).locator("[data-row]").filter({ hasText: lost }).getByText("None", { exact: true }));
    await see(sheet(page).getByRole("combobox", { name: "Command palette" }).getByText("Ctrl+⇧+1"));
    const record = sheet(page).getByRole("button", { name: "Record shortcut for Rename tab" });
    await record.click();
    await page.keyboard.press("Control+KeyR");
    const sure = sheet(page).getByRole("button", { name: "Save anyway" });
    await see(sure);
    const other = await page.context().newPage();
    await other.goto(page.url());
    await sheet(other).getByRole("button", { name: "Record shortcut for New tab" }).click();
    await other.keyboard.press("Control+KeyR");
    await sheet(other).getByRole("button", { name: "Save anyway" }).click();
    await until(async () => (await keysOf(page) as Record<string, unknown>)["new-tab"] === "ctrl+r");
    await other.close();
    await sure.click();
    await see(sheet(page).getByRole("status").getByText("Already assigned"));
    deepEqual(await keysOf(page), { palette: "1", "focus-input": "m", "new-tab": "ctrl+r" });
    // it is asked for once more at once
    await page.keyboard.press("Control+KeyY");
    await sure.click();
    deepEqual(await keysOf(page), { palette: "1", "focus-input": "m", "new-tab": "ctrl+r", "rename-tab": "ctrl+y" });
  } },

  "the key to quote with goes to the program in a terminal while nothing is there to quote, and any other that somebody chose does not": { ...DESKTOP, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    await page.addInitScript(() => { if (!localStorage.getItem("ovis:settings")) localStorage.setItem("ovis:settings", JSON.stringify({ shortcutOverrides: { "quote-chat": "ctrl+r", "reopen-panel": "ctrl+y" } })); });
    const terminal = pc.terminal("pay");
    terminal.print("$ ");
    await open("/pane/pay/terminal");
    const face = page.locator("section.terminal").first();
    await until(async () => (await face.textContent())!.includes("$"));
    await face.locator(".pane-canvas").click();
    await page.keyboard.press("a");
    await until(() => terminal.typed === "a");
    for (const key of ["Control+KeyY", "Control+KeyR", "b"]) await page.keyboard.press(key);
    await until(() => terminal.typed.endsWith("b"));
    equal(terminal.typed, "a\x12b");
  } },

  "a key can be turned off and all of them reset, also from another window": { ...DESKTOP, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    await open("/pane/pay");
    const find = page.locator(".list input[type=search]"), is = (on: boolean): Promise<void> => until(async () => { await find.evaluate((one) => (one as HTMLElement).blur()); await page.keyboard.press("Control+Shift+KeyK"); return on === await find.evaluate((one) => one === document.activeElement); });
    await see(find);
    await is(true);
    const other = await page.context().newPage(), palette = sheet(other).getByRole("combobox", { name: "Command palette" });
    await other.goto(new URL("/settings/shortcuts", page.url()).href);
    await palette.click();
    await other.getByRole("option", { name: "Off", exact: true }).click();
    await see(palette.getByText("Off"));
    deepEqual(await keysOf(other), { palette: null });
    await is(false);
    // its key is free now, and then it cannot have it back by itself
    await sheet(other).getByRole("combobox", { name: "New tab" }).click();
    await other.getByRole("option", { name: "Ctrl+⇧+K", exact: true }).click();
    await gone(sheet(other).getByRole("button", { name: "Restore defaults: Command palette" }));
    await sheet(other).getByRole("button", { name: "Reset shortcuts" }).click();
    await see(palette.getByText("Ctrl+⇧+K"));
    deepEqual(await keysOf(other), {});
    await other.close();
    await is(true);
  } },

  "a theme file is brought along, drawn at once, chosen among the cards and taken away again, and a wrong one says why": { ...DESKTOP, async walk({ page, pc, open }) {
    await unfolded(page);
    pc.gone("question:q1");
    pc.preferences = { theme: "dark", darkTheme: "codex" };
    pc.put({ ...(pc.entities.get("pc") as Pc), settings: { theme: "dark", darkTheme: "codex" } });
    await open("/settings/appearance");
    const strip = (side: string) => sheet(page).getByRole("radiogroup", { name: `${side} theme` }), card = (side = "Dark") => strip(side).getByRole("radio", { name: "Night shop" }), drawn = (palette: string) => see(page.locator(`html[data-palette="${palette}"]`));
    const bring = (text: string): Promise<void> => sheet(page).locator("input[type=file]").setInputFiles({ name: "night.json", mimeType: "application/json", buffer: Buffer.from(text) }), custom = () => pc.preferences["customThemes"] as { themes: { name: string }[]; dark: string | null; light: string | null };
    await see(strip("Dark").getByRole("radio", { name: "Codex", checked: true }));
    await bring('{ "name": "Night shop", }');
    await see(sheet(page).getByRole("alert").getByText("That file is not valid JSON. Look for a trailing comma or a comment."));
    await bring('{ "base00": "#101418", "base05": "white" }');
    await see(sheet(page).getByRole("alert").getByText("base05 in that file is not a color. Colors are written #rrggbb."));
    equal(pc.preferencesPuts.length, 0);
    await bring(JSON.stringify({ name: "Night shop", dark: { base00: "#101418", base05: "#e0e4e8", base0D: "#7fb4ff" }, light: { base00: "#f4f1ea", base05: "#2a2520" } }));
    await see(sheet(page).getByRole("status").getByText("Imported Night shop."));
    await drawn("own-dark");
    equal(await card().getAttribute("aria-checked"), "true");
    equal(await strip("Dark").locator('[role=radio][tabindex="0"]').count(), 1);
    await until(() => pc.preferencesPuts.length === 1);
    const { themes: [{ name }], dark, light } = custom() as unknown as { themes: [{ name: string }]; dark: string; light: string };
    deepEqual([name, dark === light, /^[0-9a-f]{8}$/.test(dark)], ["Night shop", true, true]);
    const list = sheet(page).getByRole("list", { name: "Imported themes" });
    equal(await list.innerText().then((text) => text.replaceAll("\n", " ")), "Night shop Dark · Light");
    // the next page has it from its first frame, and today's client finds it where it keeps its own
    await page.reload();
    await drawn("own-dark");
    equal(await page.evaluate(() => (JSON.parse(localStorage.getItem("ovis:custom-theme-rows") ?? "{}") as { dark?: { id?: string } }).dark?.id), `custom:${dark}`);
    // one of ours for the dark side leaves the light one as it is
    await strip("Dark").getByRole("radio", { name: "Codex" }).click();
    await drawn("codex");
    await until(() => custom().dark === null);
    equal(custom().light, light);
    await strip("Dark").getByRole("radio", { name: "Codex" }).press("End");
    await drawn("own-dark");
    await until(() => custom().dark === dark);
    equal(await strip("Light").count(), 0);
    await radio(page, "Theme", "System").click();
    equal(await sheet(page).getByRole("radio", { name: "Night shop" }).getAttribute("aria-checked"), "true");
    await list.getByRole("button", { name: "Remove theme Night shop" }).click();
    await gone(list);
    await drawn("codex");
    await until(() => custom().themes.length === 0);
    equal(await page.evaluate(() => localStorage.getItem("ovis:custom-theme-rows")), null);
  } },

  "a theme that another device brought is drawn on one that has only these screens, and says so where the PC did not take one": { ...DESKTOP, async walk({ page, pc, open }) {
    await unfolded(page);
    pc.gone("question:q1");
    const theirs = { id: "0a1b2c3d", name: "Theirs", dark: Object.fromEntries(Array.from("0123456789ABCDEF", (digit) => [`base0${digit}`, digit === "0" ? "#101418" : "#c0c8d0"])) };
    pc.preferences = { theme: "dark", customThemes: { themes: [theirs], dark: theirs.id, light: null } };
    pc.put({ ...(pc.entities.get("pc") as Pc), settings: { theme: "dark", customThemes: { dark: theirs.id, light: null } } });
    await open("/settings/appearance");
    await see(page.locator('html[data-palette="own-dark"]'));
    const strip = sheet(page).getByRole("radiogroup", { name: "Dark theme" });
    await see(strip.getByRole("radio", { name: "Theirs", checked: true }));
    pc.preferencesFail = true;
    await sheet(page).locator("input[type=file]").setInputFiles({ name: "mine.yaml", mimeType: "", buffer: Buffer.from("scheme: Mine\nbase00: '201010'\nbase05: 'e8e0e0'\n") });
    await see(sheet(page).getByRole("alert").getByText(/^Not saved on the server yet/));
    // what the PC has is what counts
    await see(strip.getByRole("radio", { name: "Theirs", checked: true }));
    await gone(strip.getByRole("radio", { name: "Mine" }));
    pc.preferencesFail = false;
    await sheet(page).getByRole("button", { name: "Retry" }).click();
    await see(strip.getByRole("radio", { name: "Mine", checked: true }));
    const there = () => (pc.preferences["customThemes"] as { themes: typeof theirs[] }).themes;
    await until(() => there().length === 2);
    // another device brings the last one that there is room for
    const full = Array.from({ length: 12 }, (_, i) => ({ ...theirs, id: `0a1b2c${String(i + 10)}`, name: `Theirs ${i}` }));
    pc.preferencesRev++;
    pc.preferences = { theme: "dark", customThemes: { themes: full, dark: null, light: null } };
    const bring = (name: string): Promise<void> => sheet(page).locator("input[type=file]").setInputFiles({ name: "more.yaml", mimeType: "", buffer: Buffer.from(`scheme: ${name}\nbase00: '102010'\nbase05: 'e8e0e0'\n`) });
    await bring("One more");
    await see(sheet(page).getByRole("alert").getByText("12 themes are imported already. Remove one first."));
    await gone(sheet(page).getByText("Imported One more."));
    equal(there().length, 12);
    await sheet(page).getByRole("button", { name: "Remove theme Theirs 0" }).click();
    await until(() => there().length === 11);
    // nothing is said to be imported on a device that may only watch by now
    pc.preferences403 = true;
    await bring("Another");
    await see(sheet(page).getByText("This device can only watch. Settings shared with all devices cannot be changed here."));
    await gone(sheet(page).getByText("Imported Another."));
    equal(there().length, 11);
    // nor once it may change them again
    pc.preferences403 = false;
    const told = page.waitForResponse(/\/api\/health\?scope=bridge/);
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await told;
    await until(() => sheet(page).getByRole("button", { name: /^Import: Theme file/ }).isEnabled());
    await gone(sheet(page).getByText("Imported Another."));
  } },

  "what one window keeps for this device stays beside what another one kept before it": { ...DESKTOP, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    await deaf(page);
    const other = await page.context().newPage();
    await open("/settings/chat");
    await other.goto(new URL("/settings/appearance", page.url()).href);
    await see(radio(page, "Chat width", "Wide"));
    await see(radio(other, "Theme", "Dark"));
    await other.bringToFront();
    await radio(other, "Theme", "Dark").click();
    await until(async () => (await kept(other))["theme"] === "dark");
    await page.bringToFront();
    await radio(page, "Chat width", "Wide").click();
    await until(async () => (await kept(page))["chatWidth"] === "wide");
    equal((await kept(page))["theme"], "dark");
    await page.reload();
    await see(radio(page, "Chat width", "Wide"));
    deepEqual([await radio(page, "Chat width", "Wide").getAttribute("aria-checked"), (await kept(page))["theme"]], ["true", "dark"]);
    await other.close();
  } },

  "a setting that is changed right before the page is loaded anew is at the PC, and stands there after it": { ...DESKTOP, async walk({ page, pc, open }) {
    tells(pc, { theme: "light", darkTheme: "codex", lightTheme: "codex" });
    await open("/settings/appearance");
    await until(async () => await radio(page, "Theme", "Light").getAttribute("aria-checked") === "true");
    // it would be sent only a moment later
    await radio(page, "Theme", "Dark").click();
    await page.reload();
    await until(() => pc.preferences["theme"] === "dark");
    await until(async () => await radio(page, "Theme", "Dark").getAttribute("aria-checked") === "true");
  } },

  "a setting that is still on its way to the PC as the page is loaded anew comes there all the same": { ...DESKTOP, async walk({ page, pc, open }) {
    tells(pc, { theme: "light", darkTheme: "codex", lightTheme: "codex" });
    await open("/settings/appearance");
    await until(async () => await radio(page, "Theme", "Light").getAttribute("aria-checked") === "true");
    const asked = pc.parts.length, comes = pc.hold(/preferences/);
    await radio(page, "Theme", "Dark").click();
    await until(() => pc.parts.slice(asked).some((path) => path.includes("preferences")));
    await page.reload();
    comes();
    await until(() => pc.preferences["theme"] === "dark");
    await until(async () => await radio(page, "Theme", "Dark").getAttribute("aria-checked") === "true");
  } },

  "a setting that is changed in one tab is so in all others that are open": { ...DESKTOP, async walk({ page, pc, open }) {
    tells(pc, { theme: "light", darkTheme: "codex", lightTheme: "codex" });
    // the PC tells them, and not the browser alone
    await deaf(page);
    await open("/settings/appearance");
    const others = await Promise.all(Array.from({ length: 7 }, async () => { const one = await page.context().newPage(); await one.goto(new URL("/pane/count", page.url()).href, { waitUntil: "commit" }); return one; }));
    for (const one of others) await one.locator("html[data-theme=light]").waitFor({ state: "attached" });
    await page.bringToFront();
    await radio(page, "Theme", "Dark").click();
    for (const one of others) await one.locator("html[data-theme=dark]").waitFor({ state: "attached" });
  } },

  "a look for updates that failed is tried again as a look, and installs nothing": { ...DESKTOP, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const check = sheet(page).getByRole("button", { name: "Check for updates" }), known = { managed: true, revision_bound_install: true, available: false, latest_revision: null, latest_version: null };
    pc.releases = { ...known, phase: "error", error: "GitHub did not answer." };
    await open("/settings/about");
    await see(sheet(page).getByRole("alert").getByText("GitHub did not answer."));
    equal(await sheet(page).getByRole("button", { name: "Update and restart" }).count(), 0);
    pc.releases = { ...known, checked_at: "2026-12-27T00:00:00Z" };
    await check.click();
    await see(sheet(page).getByText("Up to date."));
    await gone(sheet(page).getByRole("alert"));
    deepEqual(pc.updateAsks, [{ path: "/api/updates/check", body: {} }]);
  } },

  "a theme comes from the example of its guide and from a scheme in YAML, and one that is mended takes the place it had": { ...DESKTOP, async walk({ page, pc, open }) {
    await unfolded(page);
    tells(pc, { theme: "dark", darkTheme: "codex", lightTheme: "codex" });
    await open("/settings/appearance");
    const bring = (name: string, text: string): Promise<void> => sheet(page).locator("input[type=file]").setInputFiles({ name, mimeType: "", buffer: Buffer.from(text) }), list = sheet(page).getByRole("list", { name: "Imported themes" });
    const all = async (): Promise<string[]> => (await list.getByRole("listitem").allInnerTexts()).map((text) => text.replaceAll("\n", " ")), themes = (): { id: string; name: string }[] => (pc.preferences["customThemes"] as { themes: { id: string; name: string }[] } | undefined)?.themes ?? [];
    const guide = await Bun.file(new URL("../../../docs/themes.md", import.meta.url)).text(), json = /```json\n([\s\S]*?)```/.exec(guide)?.[1] ?? "";
    ok(json, "the guide has an example");
    const { name, dark } = JSON.parse(json) as { name: string; dark: Record<string, string> }, colors = Object.entries(dark).map(([key, color]) => `  ${key}: "${color}"`).join("\n");
    await see(radio(page, "Theme", "Dark"));
    await bring("lamp.json", json);
    await see(sheet(page).getByRole("status").getByText(`Imported ${name}.`));
    await bring("both.yaml", `name: "Harbor"\ndark:\n${colors}\nlight:\n${colors}\n`);
    await see(sheet(page).getByRole("alert").getByText("That file holds more than one side. A YAML scheme is one side"));
    await bring("scheme.yaml", `system: "base16"\nname: "Harbor"\nvariant: "dark"\npalette:\n${colors}\n`);
    await until(async () => await list.isVisible() && (await all()).length === 2);
    await until(() => themes().length === 2);
    const before = await all(), ids = themes().map(({ id }) => id);
    equal(before[0], `${name} Dark · Light`);
    await bring("lamp.json", json.replace(/("base05": ")#[0-9a-f]{6}/, "$1#ffffff"));
    await until(() => JSON.stringify(pc.preferences["customThemes"]).toLowerCase().includes("#ffffff"));
    deepEqual([await all(), themes().length], [before, ids.length]);
    equal(await sheet(page).getByRole("link", { name: "File format" }).getAttribute("href"), "https://github.com/ovis-sh/ovis/blob/main/docs/themes.md");
  } },

  "a device that comes to watch only while the agents of its PC are shown has nothing left to install them with": { ...DESKTOP, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const agent = (id: string, name: string, installed: boolean) => ({ id, name, detect: { binaries: [id] }, sign_in: null, install: { primary: { command: `install ${id}` } }, no_install: null, min_version: null, state: { installed, binary: installed ? `/usr/bin/${id}` : null, on_path: installed, version: installed ? "1.0.0" : null, version_error: null, meets_min_version: installed ? true : null } });
    pc.catalog = { platform: "linux", agents: [agent("claude", "Claude Code", true), agent("codex", "Codex", false)] };
    await open("/settings/agents");
    await sheet(page).getByText("Install another agent (1)").click();
    await see(sheet(page).getByRole("button", { name: "Install Codex" }));
    pc.watch = true;
    pc.cut();
    await gone(sheet(page).getByRole("button", { name: "Install Codex" }));
    await see(sheet(page).getByText("Claude Code").first());
    equal(await sheet(page).getByRole("button", { name: /^(?:Try installing|Install)/ }).count(), 0);
    deepEqual(pc.installs, []);
  } },

  "a window of its own is not told how Ovis comes to the home screen": { device: { userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15 Version/26.1 Safari/604.1", platform: "iPhone", touch: 5 }, async walk({ page, pc, open }) {
    pc.notices = { devices: [] };
    await page.addInitScript(() => { const real = globalThis.matchMedia.bind(globalThis); globalThis.matchMedia = (query) => query.includes("display-mode: standalone") ? Object.assign(real("all"), {}) : real(query); });
    const asked = page.waitForResponse(/\/v1\/notices/);
    await open("/");
    await (await asked).finished();
    await see(page.getByText("Home Screen").or(page.locator(".agents li").first()));
    equal(await page.getByText("add Ovis to its Home Screen").count(), 0);
  } },

  "a size that has come to its end keeps the keyboard in the settings, and a change of the runtime that is called off changes nothing": { ...DESKTOP, async walk({ page, pc, open }) {
    await open("/settings/appearance");
    const settings = page.getByRole("dialog", { name: "Settings", exact: true }), size = settings.getByRole("group", { name: "Interface font size" }), more = settings.getByRole("button", { name: "Increase Interface font size" });
    await more.focus();
    for (let i = 0; i < 40 && await more.isEnabled(); i++) await page.keyboard.press("Enter");
    equal(await more.isDisabled(), true);
    const most = await size.innerText();
    // the keys go on from there, and not from the beginning of the page
    await page.keyboard.press("Shift+Tab");
    ok(await settings.evaluate((all) => all.contains(document.activeElement) && document.activeElement !== all), "the keyboard has left the settings");
    await page.keyboard.press("Tab");
    ok(await settings.evaluate((all) => all.contains(document.activeElement) && document.activeElement !== all), "the keyboard has left the settings");
    equal(await size.innerText(), most);
    pc.runtimeHealth = { runtime: "herdr-core", herdr: { version: "0.1.24", runtime: "herdr-core", restore_screen: true }, herdr_core: { version: "0.1.24", session: "default", running: true }, herdr_runtime: { serving: "herdr-core", source: "saved", tui: { installed: true, running: true }, app_installed: true, switch_to: "herdr", locked: null, default_runtime: "herdr-core" } };
    await open("/settings/runtime");
    const other = settings.getByRole("button", { name: "Use this", exact: true }).first(), sure = page.getByRole("alertdialog");
    await see(other);
    for (const no of ["Cancel", "Escape"]) {
      await other.click();
      await see(sure);
      if (no === "Escape") await page.keyboard.press("Escape"); else await sure.getByRole("button", { name: "Cancel" }).click();
      await gone(sure);
    }
    await see(other);
    deepEqual(pc.runtimeSwitches, []);
  } },

  "the open limits keep the keyboard as the terminal behind them comes": { ...DESKTOP, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const strip = page.getByRole("button", { name: /^Subscription usage/ }), limits = page.getByRole("dialog").filter({ has: page.getByRole("button", { name: "Refresh" }) });
    // what draws a terminal is long on its way
    const { promise, resolve: go } = Promise.withResolvers<void>();
    await page.context().route(/\/assets\/(?:face|box|terminal)-[^/]*\.js/, async (route) => { await promise; await route.continue(); });
    await open("/pane/pay/terminal");
    await strip.click();
    await see(limits);
    await limits.getByRole("button", { name: "Refresh" }).focus();
    // it was held in truth: a worker that has the page may go past a route
    equal(await page.locator(".terminal").count(), 0);
    go();
    // the section stands there before the terminal in it, which then takes the keyboard or leaves it
    await page.locator("textarea.xterm-helper-textarea").first().waitFor({ state: "attached" });
    await page.evaluate(() => new Promise((drawn) => requestAnimationFrame(() => requestAnimationFrame(drawn))));
    equal(await limits.isVisible(), true);
    equal(await limits.evaluate((one) => one.contains(document.activeElement)), true);
  } },


  "a size that is written outside its range is refused with the range, and one in wide digits is taken": { ...DESKTOP, async walk({ page, pc, open }) {
    tells(pc, {});
    await open("/settings/appearance");
    const field = sheet(page).getByRole("textbox", { name: "Terminal font size", exact: true }), kept = (): Promise<unknown> => page.evaluate("JSON.parse(localStorage.getItem('ovis:settings') ?? '{}').terminalFontSize"), says = sheet(page).getByRole("alert");
    await field.fill("16");
    await field.press("Enter");
    await until(async () => await kept() === 16);
    for (const written of ["200", "3", "1x", ""]) {
      await field.fill(written);
      equal(await says.count(), 0);
      await field.press("Enter");
      match(await says.innerText(), /^Enter \d+–\d+px$/);
      deepEqual([await field.inputValue(), await kept()], ["16", 16]);
    }
    await field.fill("１８");
    await gone(says);
    await field.press("Enter");
    await until(async () => await kept() === 18);
    equal(await field.inputValue(), "18");
    equal(await says.count(), 0);
  } },

  "a size that can be written stands on a phone as large as the one beside it, at any size of the interface, and large enough for an iPhone while somebody writes it": { size: { width: 390, height: 844 }, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    await open("/settings/appearance");
    for (const size of [9, 11, 13, 14, 17, 20]) {
      await page.evaluate((uiFontSize) => { localStorage.setItem("ovis:settings", JSON.stringify({ uiFontSize })); }, size);
      await page.reload();
      const beside = sheet(page).getByRole("group", { name: "Interface font size" }).locator("output"), field = sheet(page).getByRole("textbox", { name: "Terminal font size", exact: true });
      const drawn = (one: Locator): Promise<number> => one.evaluate((one) => parseFloat(getComputedStyle(one).fontSize));
      await see(beside.getByText(`${size}px`));
      const asLarge = await drawn(beside);
      equal(await drawn(field), asLarge);
      await field.tap();
      await until(async () => await drawn(field) >= 16);
      await field.blur();
      await until(async () => await drawn(field) === asLarge);
    }
  } },

  "a dark theme brings its light twin along, unless somebody chose the light one": { ...DESKTOP, async walk({ page, pc, open }) {
    await unfolded(page);
    pc.gone("question:q1");
    tells(pc, { theme: "dark", darkTheme: "codex", lightTheme: "codex" });
    await open("/settings/appearance");
    const choose = (name: string): Promise<void> => sheet(page).getByRole("radio", { name, exact: true }).click(), has = (dark: string, light: string): Promise<void> => until(() => pc.preferences["darkTheme"] === dark && pc.preferences["lightTheme"] === light);
    await choose("Solarized");
    await has("solarized", "solarized-light");
    await choose("Catppuccin");
    await has("catppuccin", "catppuccin-latte");
    await radio(page, "Theme", "Light").click();
    await choose("Charcoal");
    await has("catppuccin", "charcoal");
    await radio(page, "Theme", "Dark").click();
    await choose("Solarized");
    await has("solarized", "charcoal");
    // with the device's own mode a press is for both
    await radio(page, "Theme", "System").click();
    await choose("Amber");
    await has("amber", "amber");
  } },

  "who opens the settings by their address has them first, and then what lies under them": { ...DESKTOP, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const asked = (name: RegExp): boolean => pc.parts.some((path) => name.test(path)), devices = pc.hold(/\/settings-devices-/);
    await page.addInitScript(NEVER_LATE);
    await open("/settings/devices");
    // the list of the pages is there, and the open one is asked for before anything of the terminal under it
    await see(sheet(page).getByRole("link", { name: "PCs & devices" }));
    await until(() => asked(/\/settings-devices-/));
    equal(asked(/\/face-/), false);
    devices();
    await see(sheet(page).locator("summary", { hasText: "More" }));
    await until(() => asked(/\/face-/));
    equal(await page.evaluate("globalThis.neverLate"), 1);
    await sheet(page).getByRole("button", { name: "Close settings" }).click();
    await see(page.locator("section.terminal .pane-canvas"));
  } },

  "a page of the settings that needs a part more has it before what lies under them": { ...DESKTOP, async walk({ pc, open }) {
    pc.gone("question:q1");
    const asked = (name: RegExp): number => pc.parts.findIndex((path) => name.test(path));
    await open("/settings/usage");
    await until(() => asked(/\/settings-accounts-/) >= 0 && asked(/\/face-/) >= 0);
    ok(asked(/\/settings-accounts-/) < asked(/\/face-/));
  } },

  "who leaves the settings before they are here has what lies under them at once": { ...DESKTOP, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const devices = pc.hold(/\/settings-devices-/);
    await page.addInitScript(NEVER_LATE);
    await open("/settings/devices");
    await see(sheet(page).getByRole("link", { name: "PCs & devices" }));
    await until(() => pc.parts.some((path) => path.includes("/settings-devices-")));
    await page.keyboard.press("Escape");
    await gone(sheet(page));
    await see(page.locator("section.terminal .pane-canvas"));
    equal(await page.evaluate("globalThis.neverLate"), 1);
    devices();
  } },

  "Ovis is installed as an app from the settings, only where the browser offers it": { ...DESKTOP, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    await open("/settings/devices");
    const install = sheet(page).getByRole("button", { name: "Install Ovis as an app", exact: true }), more = sheet(page).locator("summary", { hasText: "More" });
    // on a busy runner the page of the settings comes late, and then little is left of one press for the press itself
    await see(more);
    await more.click();
    await see(sheet(page).getByText("This device", { exact: true }));
    equal(await install.count(), 0);
    const kept = await page.evaluate(() => {
      const offer = Object.assign(new Event("beforeinstallprompt", { cancelable: true }), { prompt: async () => { (globalThis as { asked?: number }).asked = ((globalThis as { asked?: number }).asked ?? 0) + 1; }, userChoice: Promise.resolve({ outcome: "accepted" }) });
      dispatchEvent(offer);
      return offer.defaultPrevented;
    });
    // the browser asks nobody by itself
    equal(kept, true);
    await install.click();
    await gone(install);
    equal(await page.evaluate("globalThis.asked"), 1);
  } },
};
