/**
 * The built-in browser as an agent's browser tool (Settings → Browser): offered only in the desktop app
 * while its Built-in browser setting is on and the app can let agents in (not on Windows yet), with its own description and how many
 * running launches of that agent hold it now, or on a PC whose server runs a browser of its own (`server-browser`), with
 * that browser's description. The desktop bridge and the server's feature are stood in by the page.
 * UI_EVIDENCE_DIR keeps captures.
 */
import assert from "node:assert/strict";
import { join } from "node:path";
import { serverBrowserFeature, withDemoBrowser, type DemoBrowserSession } from "./demo-browser.ts";

async function row({ newContext, baseUrl: origin, evidence }: DemoBrowserSession, settings: Record<string, unknown>, bridge: boolean, shot: string | null, agentTools = true, server = false): Promise<string[]> {
  const context = await newContext({ viewport: { width: 1280, height: 820 }, locale: "ko-KR", colorScheme: "light" });
  await context.addInitScript((stored) => localStorage.setItem("ovis:settings", stored), JSON.stringify({ language: "ko", theme: "light", ...settings }));
  if (server) await context.addInitScript(() => localStorage.setItem("ovis:test-server-browser", "1"));
  if (bridge) await context.addInitScript((tools) => {
    (window as unknown as { ovisBrowser: unknown }).ovisBrowser = { agentTools: tools, current: async () => ({ tabs: [], results: [] }), onChange: () => () => {}, close: () => {},
      agentPanes: async () => [{ pane: "w1-p1", kind: "claude" }, { pane: "w1-p2", kind: "codex" }] };
  }, agentTools);
  const page = await context.newPage();
  await page.goto(origin);
  await page.locator(".conn-live").waitFor();
  await page.keyboard.press("ControlOrMeta+Shift+Comma");
  const dialog = page.getByRole("dialog").first();
  await dialog.getByRole("tab", { name: "브라우저", exact: true }).click();
  const select = dialog.getByRole("combobox", { name: "Claude Code", exact: true });
  const codex = dialog.getByRole("combobox", { name: "Codex", exact: true });
  const copilot = dialog.getByRole("combobox", { name: "GitHub Copilot", exact: true });
  await select.scrollIntoViewIfNeeded();
  const options = await select.locator("option").evaluateAll((all) => all.map((option) => option.textContent + ((option as HTMLOptionElement).disabled ? " (disabled)" : "")));
  if (shot !== null && server) {
    await select.selectOption("ovis");
    const description = await select.evaluate((element) => document.getElementById(element.getAttribute("aria-describedby") ?? "")?.textContent);
    assert.match(description ?? "", /에이전트가 이 PC가 돌리는 브라우저에서 자기 탭을 다룹니다\./);
    const claudeRow = dialog.locator(".settings-row").filter({ has: page.locator("#settings-claude-browser-tool") });
    assert.match(await claudeRow.locator(".settings-condition").first().textContent() ?? "", /ovis browser/, "the built-in browser's row points an agent typed in a terminal to `ovis browser`");
    assert.equal(await dialog.locator("code").count(), 0, "no start command is shown: Ovis fills its endpoint and token in at launch, so a copy cannot work");
    if (evidence !== null) await page.screenshot({ path: join(evidence, shot) });
    // the Built-in browser switch itself, on the same page, with this PC's browser's description
    await dialog.getByText("이 PC가 Ovis에서 시작한 에이전트를 위해 창 없는 브라우저를 돌립니다.", { exact: false }).waitFor();
    await dialog.getByRole("switch", { name: "내장 브라우저", exact: true }).scrollIntoViewIfNeeded();
    if (evidence !== null) await page.screenshot({ path: join(evidence, shot.replace(".png", "-switch.png")) });
  } else if (shot !== null) {
    assert.deepEqual(await Promise.all([select.inputValue(), codex.inputValue(), copilot.inputValue()]),
      ["ovis", "playwright", "ovis"], "opening Browser fills unset tools on an already-enabled desktop");
    const description = await select.evaluate((element) => document.getElementById(element.getAttribute("aria-describedby") ?? "")?.textContent);
    assert.match(description ?? "", /에이전트가 이 앱의 내장 브라우저에서 자기 탭을 조종합니다\./);
    const claudeRow = dialog.locator(".settings-row").filter({ has: page.locator("#settings-claude-browser-tool") });
    assert.match(await claudeRow.locator(".settings-condition").first().textContent() ?? "", /ovis browser/, "the built-in browser's row points an agent typed in a terminal to `ovis browser`");
    assert.equal(await dialog.locator("code").count(), 0, "no start command is shown for the built-in browser or Playwright MCP");
    // a Codex holding it is not counted for Claude Code
    await page.getByText("지금 이 브라우저를 받아 실행 중: 1", { exact: true }).waitFor();
    if (evidence !== null) await page.screenshot({ path: join(evidence, shot) });
    await copilot.selectOption("none");
    await dialog.getByRole("tab").filter({ hasNotText: "브라우저" }).first().click();
    await dialog.getByRole("tab", { name: "브라우저", exact: true }).click();
    assert.equal(await copilot.inputValue(), "none", "reopening Browser does not fill an explicit None");
  }
  if (bridge && agentTools && settings["builtInBrowser"] === false && settings["agentBrowserTools"] === undefined) {
    const all = dialog.getByRole("combobox", { name: "모든 에이전트에 브라우저 도구", exact: true });
    assert.equal(await all.locator('option[value="ovis"]').count(), 0, "the bulk tool cannot choose the built-in browser while off");
    await codex.selectOption("playwright");
    await dialog.getByRole("switch", { name: "내장 브라우저", exact: true }).click();
    assert.deepEqual(await Promise.all([select.inputValue(), codex.inputValue(), copilot.inputValue()]),
      ["ovis", "playwright", "ovis"], "turning on fills only unset browser tools");
    await all.selectOption("ovis");
    await dialog.getByRole("button", { name: "적용", exact: true }).click();
    assert.equal(await codex.inputValue(), "ovis", "bulk Apply can still replace an explicit tool");
    await all.selectOption("none");
    await dialog.getByRole("button", { name: "적용", exact: true }).click();
    const toggle = dialog.getByRole("switch", { name: "내장 브라우저", exact: true });
    await toggle.click();
    await toggle.click();
    assert.deepEqual(await Promise.all([select.inputValue(), codex.inputValue(), copilot.inputValue()]),
      ["none", "none", "none"], "turning the built-in browser back on keeps bulk None");
  }
  await context.close();
  return options;
}

await withDemoBrowser({ tempPrefix: "ovis-agent-browser-tool-demo-", prefix: "/", afterTransport: `\n<script>(${serverBrowserFeature.toString()})()</script>` }, async (session) => {
  assert.ok(!(await row(session, {}, false, null)).includes("Ovis 내장 브라우저"), "a browser outside the desktop app is not offered the built-in browser");
  assert.ok((await row(session, { agentBrowserTools: { claude: "ovis" } }, false, null)).includes("Ovis 내장 브라우저 (disabled)"), "a choice saved in the desktop app shows on another device, not to be picked");
  assert.ok(!(await row(session, { builtInBrowser: false }, true, null)).includes("Ovis 내장 브라우저"), "the desktop app with the setting off does not offer it");
  assert.ok(!(await row(session, { builtInBrowser: true }, true, null, false)).includes("Ovis 내장 브라우저"), "a desktop app that cannot let agents in (Windows) does not offer it");
  assert.ok(!(await row(session, { builtInBrowser: true, agentBrowserTools: { claude: "ovis" } }, true, null, false)).includes("Ovis 내장 브라우저"), "a choice saved before is not offered where agents cannot be let in");
  assert.ok(!(await row(session, { builtInBrowser: false, agentBrowserTools: { claude: "ovis" } }, true, null)).includes("Ovis 내장 브라우저"), "nor with the setting off");
  assert.ok((await row(session, { builtInBrowser: true, agentBrowserTools: { codex: "playwright" } }, true, "agent-built-in-browser-tool-1280-light.png")).includes("Ovis 내장 브라우저"), "the desktop app with the setting on offers it");
  assert.ok(!(await row(session, { builtInBrowser: false }, false, null, true, true)).includes("Ovis 내장 브라우저"), "a PC whose server runs a browser does not offer it with the setting off");
  assert.ok((await row(session, { builtInBrowser: true }, false, "agent-server-browser-tool-1280-light.png", true, true)).includes("Ovis 내장 브라우저"), "a PC whose server runs a browser offers it with the setting on");
});
console.log("agent built-in browser tool demo regression passed");
