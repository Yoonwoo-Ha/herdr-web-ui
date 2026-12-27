import { deepEqual, equal, match, ok } from "node:assert/strict";
import type { Page } from "playwright-core";
import type { AgentCatalogResponse } from "../protocol/settings-agents.ts";
import type { Pc } from "../protocol/v1.ts";
import { TODAYS_ROWS } from "./settings-rows.ts";
import { gone, see, until, type Ways } from "./ways.ts";

const DESKTOP = { size: { width: 1300, height: 900 }, device: { platform: "Linux x86_64", touch: 0 } } as const;
const PAGES = Object.keys(TODAYS_ROWS) as (keyof typeof TODAYS_ROWS)[];
/** What only these settings have. */
const ONLY_HERE = ["Within a state", "Open next waiting pane", "Jump to my message"];
/** Today's have them as well, beside a PC that runs herdr-core; the list is of one that does not. */
const OF_HERDR_CORE = ["Scrollback", "Show pictures in the terminal"];
/** Today's settings leave it out as well where the new screens open first. */
const NOT_WHERE_FIRST = "Sidebar rows";
/** Of those that the new screens do not go by yet. What is not here can be changed, or is always as it shows. */
const NOT_YET = {
  appearance: ["Chat Markdown", "Show the sidebar on hover", "Background workspaces apart", "List switch atop the sidebar"],
  chat: ["Show delegated tasks", "Reuse tab for external links"], terminal: ["Predictive echo (experimental)"], shortcuts: ["Reopen closed panel", "Hold message in chat", "Use herdr's prefix keys"],
  experimental: ["Collie", "OMP: side conversations chip"],
} as const satisfies Record<keyof typeof TODAYS_ROWS, readonly string[]>;
const sheet = (page: Page) => page.getByRole("dialog", { name: "Settings", exact: true });
const results = (page: Page) => sheet(page).getByRole("region", { name: "Search results" });
const still = (page: Page) => sheet(page).locator("[data-row=yet], [data-row=always]");
const unfold = (page: Page) => sheet(page).locator("details").evaluateAll((all) => { for (const one of all) one.setAttribute("open", ""); });
/** The keys somebody chose, as both clients keep them. */
const keysOf = (page: Page): Promise<unknown> => page.evaluate(() => (JSON.parse(localStorage.getItem("ovis:settings") ?? "{}") as { shortcutOverrides?: unknown }).shortcutOverrides);
/** What this browser keeps, but for what a PC says of itself once it is reached, and what it asked the PC to change. */
async function written(page: Page): Promise<() => Promise<{ kept: string; asked: string[] }>> {
  const asked: string[] = [];
  page.on("request", (request) => { const { pathname } = new URL(request.url()); if (["PUT", "POST", "PATCH", "DELETE"].includes(request.method()) && !["/v1/here", "/v1/counts"].includes(pathname)) asked.push(`${request.method()} ${pathname}`); });
  return async () => ({ kept: await page.evaluate(() => JSON.stringify(Object.entries(localStorage).filter(([key]) => !/^ovis:(?:next-runtime|pane-lifetime):/.test(key)).sort(([one], [other]) => one.localeCompare(other)))), asked: [...asked] });
}

/** What agents a PC has: those `there`, those that are and do not start, and the rest can be installed. */
const catalogOf = (there: readonly string[], broken: readonly string[] = []): AgentCatalogResponse => ({ platform: "linux", agents: [["claude", "Claude Code"], ["codex", "Codex"], ["pi", "pi"]].map(([id, name]) => {
  const starts = there.includes(id!), installed = starts || broken.includes(id!);
  return { id: id!, name: name!, detect: { binaries: [id!] }, sign_in: null, install: { primary: { command: `install ${id}` } }, no_install: null, min_version: null, state: { installed, binary: installed ? `/usr/local/bin/${id}` : null, on_path: installed, version: starts ? "1.0.0" : null, version_error: installed && !starts ? "failed" : null, meets_min_version: starts ? true : null } };
}) });

export const SETTINGS_WAYS: Ways = {
  "the settings have every row of today's, in its order and its fold": { ...DESKTOP, both: true, async walk({ page, pc, first, open }) {
    pc.gone("question:q1");
    const drawn: Record<string, string[]> = {}, wanted: Record<string, string[]> = {}, dimmed: Record<string, string[]> = {};
    for (const each of PAGES) {
      await open(`/next/settings/${each}`);
      await see(sheet(page).locator("[data-row]").first());
      const rows = await sheet(page).locator("[data-row]").evaluateAll((all) => all.map((row) => ({ fold: row.closest("details") !== null, yet: (row as HTMLElement).dataset["row"] === "yet", label: row.querySelector(":scope > div:first-child > span > span:not([aria-hidden])")?.firstChild?.textContent?.trim() ?? "" })));
      // a picture under a row, or a line of buttons, is no row of its own
      drawn[each] = rows.filter(({ label }) => label && ![...ONLY_HERE, ...OF_HERDR_CORE].includes(label)).map(({ fold, label }) => `${fold ? "> " : ""}${label}`);
      dimmed[each] = rows.filter(({ yet }) => yet).map(({ label }) => label);
      wanted[each] = TODAYS_ROWS[each].filter((label) => !first || label !== NOT_WHERE_FIRST);
    }
    deepEqual(drawn, wanted);
    deepEqual(dimmed, NOT_YET);
  } },

  "a row that the new settings do not go by yet shows what is kept, says why, and no mouse and no key changes it": { ...DESKTOP, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    await page.addInitScript(() => localStorage.setItem("ovis:show-delegated-tasks", "true"));
    const now = await written(page);
    let rows = 0;
    for (const each of PAGES) {
      await open(`/next/settings/${each}`);
      await see(still(page).first());
      await unfold(page);
      const before = await now();
      // a press on one is nothing that was used
      equal(await still(page).locator("[data-use]").count(), 0);
      for (const row of await still(page).all()) {
        rows++;
        const why = row.getByText(await row.getAttribute("data-row") === "yet" ? "The new screens cannot use this yet." : "The new screens always show it like this.").first(), sign = row.getByRole("button", { name: /^(?:Not yet|Always)$/ });
        const controls = row.locator("fieldset").locator("button, input, select");
        ok(await controls.count() > 0);
        deepEqual(await controls.evaluateAll((all) => all.filter((one) => !one.matches(":disabled")).length), 0);
        await row.scrollIntoViewIfNeeded();
        for (const at of await row.locator("fieldset button").evaluateAll((all) => all.map((one) => { const { left, top, width, height } = one.getBoundingClientRect(); return [left + width / 2, top + height / 2] as const; }))) await page.mouse.click(...at);
        if (await sign.getAttribute("aria-expanded") === "false") await sign.press("Enter");
        equal(await sign.getAttribute("aria-expanded"), "true");
        await see(why);
        // from the sign the keyboard goes past what it cannot change
        await page.keyboard.press("Tab");
        equal(await row.locator("fieldset :focus").count(), 0);
      }
      deepEqual(await now(), before, each);
    }
    ok(rows > 20, `${rows} rows`);
    await open("/next/settings/chat");
    equal(await sheet(page).getByRole("switch", { name: "Show delegated tasks" }).getAttribute("aria-checked"), "true");
  } },

  "a finger on a row that the new settings do not go by yet reads why, and changes nothing": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const now = await written(page);
    await open("/next/settings/chat");
    await see(still(page).first());
    await unfold(page);
    const before = await now();
    for (const row of await still(page).all()) {
      const control = row.locator("fieldset"), sign = row.getByRole("button", { name: /^(?:Not yet|Always)$/ });
      await control.scrollIntoViewIfNeeded();
      const { x, y, width, height } = (await control.boundingBox())!;
      await page.touchscreen.tap(x + width / 2, y + height / 2);
      await see(sign.and(page.locator("[aria-expanded=true]")));
      await sign.tap();
      await see(sign.and(page.locator("[aria-expanded=false]")));
    }
    deepEqual(await now(), before);
  } },

  "the settings list the quick replies that the chat sends, also where nobody wrote one": { ...DESKTOP, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    // five in English that nobody chose stand in every record of today's client
    await page.addInitScript(`localStorage.setItem("ovis:settings", JSON.stringify({ language: "ko" }))`);
    pc.put({ ...pc.entities.get("pc") as Pc, settings: { language: "ko", showQuickReplies: true, quickReplies: ["continue", "yes", "no", "commit and push", "retry"] } });
    await open("/next/settings/chat");
    const first = page.getByRole("textbox", { name: "빠른 답장 1", exact: true });
    equal(await first.inputValue(), "계속");
    await first.fill("계속해");
    await until(() => (pc.preferences["quickReplies"] as string[] | undefined)?.join() === "계속해,yes,no,커밋하고 푸시,다시");
  } },

  "a fold of the settings says how much in it was changed": { ...DESKTOP, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    await open("/next/settings/chat");
    const fold = sheet(page).locator("summary", { hasText: "More settings" });
    await see(fold);
    equal(await fold.innerText(), "More settings");
    await fold.click();
    await sheet(page).getByRole("switch", { name: "Wrap long lines" }).click();
    await see(fold.getByText("1 changed"));
    await sheet(page).getByRole("button", { name: "Restore defaults: Wrap long lines" }).click();
    await gone(fold.getByText("1 changed"));
  } },

  "the search of the settings finds a row that the new screens do not go by yet": { ...DESKTOP, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    await open("/next/settings");
    const search = sheet(page).getByRole("searchbox", { name: "Search settings" });
    for (const [asked, label] of [["delegated", "Show delegated tasks"], ["prefix", "Use herdr's prefix keys"], ["indicator", "Working indicator"]] as const) {
      await search.fill(asked);
      const row = results(page).locator("[data-row=yet], [data-row=always]").filter({ hasText: label });
      await see(row);
      equal(await row.locator("fieldset").evaluate((one) => (one as HTMLFieldSetElement).disabled), true);
    }
    await search.fill("no such row");
    await gone(results(page).locator("[data-row=yet], [data-row=always]").first());
  } },

  "the search of the settings shows what stands under a row with it, and leads the keyboard there": { ...DESKTOP, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    await open("/next/settings/alerts");
    const search = sheet(page).getByRole("searchbox", { name: "Search settings" });
    await search.fill("tokyo");
    await see(results(page).getByRole("radio", { name: "Tokyo Night", exact: true }));
    await search.fill("one-tap");
    await results(page).getByRole("switch", { name: "Show above the message box" }).click();
    await see(results(page).getByRole("textbox", { name: "Quick reply 1", exact: true }));
    await results(page).getByRole("link", { name: "Open Chat" }).press("Enter");
    await see(sheet(page).getByRole("heading", { name: "Chat", level: 1 }));
    await until(() => page.evaluate(() => document.activeElement!.matches("section") && document.activeElement!.querySelector("h2")!.textContent === "Quick replies"));
    await page.keyboard.press("Tab");
    ok(await page.evaluate(() => document.activeElement!.closest("section")?.querySelector("h2")?.textContent === "Quick replies"));
  } },

  "the search of the settings finds what is folded away of an agent": { ...DESKTOP, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const agent = (id: string, name: string) => ({ id, name, detect: { binaries: [id] }, sign_in: null, install: null, no_install: null, min_version: null, state: { installed: true, binary: `/usr/local/bin/${id}`, on_path: true, version: "1.0.0", version_error: null, meets_min_version: true } });
    pc.catalog = { platform: "linux", agents: [agent("claude", "Claude Code"), agent("codex", "Codex")] };
    pc.integrations = { integrations: [{ target: "codex", label: "codex", command: "codex", available: true, state: "outdated" }] };
    await open("/next/settings/alerts");
    const search = sheet(page).getByRole("searchbox", { name: "Search settings" }), claude = results(page).getByText("/usr/local/bin/claude"), codex = results(page).getByText("/usr/local/bin/codex");
    await search.fill("executable");
    await see(claude);
    await see(codex);
    await search.fill("codex session resume");
    await see(results(page).getByText("herdr integration install codex"));
    await gone(claude);
    // by its name alone it stands there as in the list, and opens
    await search.fill("codex");
    const line = results(page).getByRole("button", { name: /^Codex/ });
    await see(line);
    await gone(codex);
    await line.click();
    await see(codex);
  } },

  "an agent is installed from the settings, and its terminal can be watched meanwhile": { ...DESKTOP, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const has = (...there: string[]): void => { pc.catalog = catalogOf(there); };
    has("claude");
    await open("/next/settings/agents");
    const press = (name: string) => sheet(page).getByRole("button", { name, exact: true }), others = (count: number) => sheet(page).getByText(`Install another agent (${count})`, { exact: true });
    await others(2).click();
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
    await others(2).click();
    await see(press("Installing Codex… Open terminal"));
    await press("Installing Codex… Open terminal").focus();
    has("claude", "codex");
    await gone(press("Installing Codex… Open terminal"));
    await see(others(1));
    // the tile is gone, and the keyboard with it unless it is put somewhere
    ok(await press("Check again").evaluate((one) => one === document.activeElement));
    await sheet(page).getByRole("button", { name: /^Codex/ }).click();
    await see(sheet(page).getByText("/usr/local/bin/codex"));
    equal(pc.installs.length, 2);
  } },

  "an install that may have begun is looked for before it is tried again, on another PC as well": { ...DESKTOP, async walk({ page, pc, pcs, open }) {
    pc.gone("question:q1");
    const mini = pcs.get("mini")!;
    mini.catalog = catalogOf(["claude"]);
    await open("/next/settings/agents");
    await sheet(page).getByRole("group", { name: "PC", exact: true }).getByRole("button", { name: /^맥미니/ }).click();
    const press = (name: string) => sheet(page).getByRole("button", { name, exact: true }), unsure = (why: string) => sheet(page).getByRole("alert").getByText(`It is not certain whether Codex is installed. ${why}`);
    await sheet(page).getByText("Install another agent (2)", { exact: true }).click();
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
    await see(sheet(page).getByRole("button", { name: /^Codex/ }));
    await gone(sheet(page).getByRole("alert"));
    equal(mini.installs.length, 2);
    // one that is there and does not start is said to be so, and can be installed anew
    await sheet(page).getByRole("button", { name: /^pi It is on this PC, but it does not start\./ }).click();
    await press("Try installing pi again").click();
    await see(press("Installing pi… Open terminal"));
    equal(mini.installs.at(-1), "pi");
    mini.catalog = catalogOf(["claude", "codex", "pi"]);
    await gone(press("Installing pi… Open terminal"));
    await gone(sheet(page).getByText("It is on this PC, but it does not start."));
  } },

  "an install that takes long keeps the way to its terminal": { ...DESKTOP, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.catalog = catalogOf(["claude"]);
    await page.clock.install();
    await open("/next/settings/agents");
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
    await open("/next/settings/devices");
    await sheet(page).getByRole("button", { name: "Rename Chrome (Mac)" }).click();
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
    await open("/next/settings/runtime");
    await until(() => pc.moveAsks === 1);
    await see(sheet(page).getByRole("button", { name: "Use this" }));
    pc.off = true;
    pc.cut();
    await see(sheet(page).getByRole("status").filter({ hasText: "offline" }));
    pc.runtimeMove = { available: true };
    pc.off = false;
    await see(sheet(page).getByRole("link", { name: /^Move/ }));
  } },

  "a key that is chosen in the settings works at once, and stands beside what it does": { ...DESKTOP, async walk({ page, pc, open }) {
    pc.onChange = () => null;
    await open("/next/pane/pay");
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
    await open("/next/settings/shortcuts");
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
    await open("/next/settings/shortcuts");
    for (const lost of ["Open next waiting pane", "Jump to my message"]) await see(sheet(page).locator("[data-row]").filter({ hasText: lost }).getByText("Off", { exact: true }));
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
    await open("/next/pane/pay/terminal");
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
    await open("/next/pane/pay");
    const find = page.locator(".list input[type=search]"), is = (on: boolean): Promise<void> => until(async () => { await find.evaluate((one) => (one as HTMLElement).blur()); await page.keyboard.press("Control+Shift+KeyK"); return on === await find.evaluate((one) => one === document.activeElement); });
    await see(find);
    await is(true);
    const other = await page.context().newPage(), palette = sheet(other).getByRole("combobox", { name: "Command palette" });
    await other.goto(new URL("/next/settings/shortcuts", page.url()).href);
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
    pc.gone("question:q1");
    pc.preferences = { theme: "dark", darkTheme: "codex" };
    pc.put({ ...(pc.entities.get("pc") as Pc), settings: { theme: "dark", darkTheme: "codex" } });
    await open("/next/settings/appearance");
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
    await strip("Dark").getByRole("radio", { name: "Codex" }).press("Home");
    await drawn("own-dark");
    await until(() => custom().dark === dark);
    await sheet(page).getByRole("button", { name: "Show light themes" }).click();
    equal(await card("Light").getAttribute("aria-checked"), "true");
    await list.getByRole("button", { name: "Remove theme Night shop" }).click();
    await gone(list);
    await drawn("codex");
    await until(() => custom().themes.length === 0);
    equal(await page.evaluate(() => localStorage.getItem("ovis:custom-theme-rows")), null);
  } },

  "a theme that another device brought is drawn on one that has only these screens, and says so where the PC did not take one": { ...DESKTOP, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const theirs = { id: "0a1b2c3d", name: "Theirs", dark: Object.fromEntries(Array.from("0123456789ABCDEF", (digit) => [`base0${digit}`, digit === "0" ? "#101418" : "#c0c8d0"])) };
    pc.preferences = { theme: "dark", customThemes: { themes: [theirs], dark: theirs.id, light: null } };
    pc.put({ ...(pc.entities.get("pc") as Pc), settings: { theme: "dark", customThemes: { dark: theirs.id, light: null } } });
    await open("/next/settings/appearance");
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
};
