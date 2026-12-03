import assert from "node:assert/strict";
import { appendFileSync, chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { herdrRpc, paneProcessInfo, paneRead, sessionSnapshot } from "../server/herdr/client.ts";
import { waitUntil } from "./browser-page.ts";
import { withLiveBrowser } from "./live-browser-harness.ts";

if (process.platform !== "linux") {
  console.log("SKIP native Copilot store requires Linux process descriptors");
  process.exit(0);
}

await withLiveBrowser({
  tempPrefix: "herdr-copilot-browser-",
  server: (root) => ({ herdrConfigPath: join(root, "config.toml") }),
  cleanupLabel: "Copilot browser fixture",
}, async ({ root, origin, createWorkspace, openPage, shot }) => {
  const home = join(root, "copilot-home");
  const id = "12aa83d8-48bc-41f2-a498-7055c5c44a01";
  const directory = join(home, "session-state", id);
  const transcript = join(directory, "events.jsonl");
  const executable = join(root, "copilot.js");
  const input = join(root, "received.txt");
  const event = (type: string, data: object) => JSON.stringify({
    type, data, id: crypto.randomUUID(), timestamp: new Date().toISOString(), parentId: null,
  }) + "\n";
  const output = "fixture output ".repeat(430) + "COPILOT_OUTPUT_END";

  mkdirSync(directory, { recursive: true });
  writeFileSync(input, "");
  writeFileSync(transcript, event("session.start", { sessionId: id, copilotVersion: "1.0.102-1" })
    + event("user.message", { content: "A native Copilot prompt", transformedContent: "not visible", parentAgentTaskId: "root-task-id" })
    + event("assistant.message", { content: "Looking up the answer.", phase: "commentary", model: "fixture-model",
      toolRequests: [{ toolCallId: "fixture-call", name: "shell", arguments: { command: "pwd" }, toolTitle: "Check folder" },
        { toolCallId: "ask-call", name: "ask_user", arguments: { question: "Proceed with this choice?", choices: ["Yes", "No"] }, toolTitle: "Ask user" }] })
    + event("tool.execution_start", { toolCallId: "fixture-call", toolName: "shell", arguments: { command: "pwd" } })
    + event("tool.execution_complete", { toolCallId: "fixture-call", success: true, result: { content: output } })
    + event("tool.execution_complete", { toolCallId: "ask-call", success: true, result: { content: "Yes" } })
    + event("assistant.message", { content: "Native Copilot answer.", phase: "final_answer", model: "fixture-model" }));
  // A Node script named copilot is a genuine foreground process with a PID-held native
  // marker; its stdin remains the pane's PTY so the regular composer can reach it.
  // It keeps node's own process name, like an npm-installed Copilot: on WSL herdr leaves
  // out the argv of a process named after an agent, which Copilot ownership cannot prove.
  writeFileSync(executable, `import { appendFileSync, mkdirSync, openSync } from "node:fs";
import { join } from "node:path";
const home = process.env.COPILOT_HOME;
const marker = join(home, "session-state", process.argv[2], \`inuse.\${process.pid}.hold\`);
mkdirSync(join(home, "session-state", process.argv[2]), { recursive: true });
openSync(marker, "w");
process.stdin.setEncoding("utf8");
let buffer = "";
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  for (let at; (at = buffer.indexOf("\\n")) !== -1;) {
    appendFileSync(process.argv[3], buffer.slice(0, at) + "\\n");
    buffer = buffer.slice(at + 1);
  }
});
console.log("fixture ready");`);
  chmodSync(executable, 0o755);
  const created = await createWorkspace({ cwd: root, label: "herdr-web-ui-test-copilot-browser" });
  const pane = created.root_pane.pane_id;
  await herdrRpc("pane.send_text", { pane_id: pane, text: `COPILOT_HOME=${home} node ${executable} ${id} ${input}\n` });
  await waitUntil(async () => (await sessionSnapshot()).panes.find((candidate) => candidate.pane_id === pane)?.agent === "copilot", "owned Copilot fixture process was not detected", 10_000)
    .catch(async (error) => {
      throw new Error(`owned Copilot fixture process was not detected: ${JSON.stringify({
        pane: (await sessionSnapshot()).panes.find((candidate) => candidate.pane_id === pane),
        process: await paneProcessInfo(pane),
        screen: await paneRead({ paneId: pane, source: "visible", format: "text" }),
      })}`, { cause: error });
    });
  await herdrRpc("pane.report_agent_session", { pane_id: pane, agent: "copilot", source: "herdr:copilot",
    agent_session_id: id, seq: Date.now() * 1000 });
  const endpoint = `${origin}/api/pane/conversation?pane_id=${encodeURIComponent(pane)}`;
  const body = await (await fetch(endpoint)).json() as { source: string };
  assert.equal(body.source, "copilot-transcript");

  await openPage({
    viewport: { width: 1100, height: 800 },
    language: "en",
    storage: { [`ovis:view:${pane}`]: "chat" },
    timeoutMs: 15_000,
    url: `${origin}/?pane=${encodeURIComponent(pane)}`,
    checkErrors: true,
  }, async ({ page }) => {
    const log = page.locator(`.pane-frame[data-layout-pane="${pane}"]`).getByRole("log");
    await log.getByText("Native Copilot answer.", { exact: true }).waitFor();
    await log.getByText("A native Copilot prompt", { exact: true }).waitFor();
    assert.equal((await log.innerText()).includes("not visible"), false);
    const head = log.locator(".work-block-head").first();
    if (await head.getAttribute("aria-expanded") !== "true") await head.click();
    await log.locator(".work-row-head").first().click();
    await log.locator(".chat-tool-more").click();
    await log.locator(".chat-tool-io.is-whole + .chat-tool-result-more[aria-expanded=false]").click();
    await log.getByText(/COPILOT_OUTPUT_END/).waitFor();
    await log.locator(".work-row-head").nth(1).click();
    await log.getByText("Proceed with this choice?").waitFor();
    await log.locator(".chat-ask-options").getByText("Yes", { exact: true }).waitFor();
    await log.locator(".chat-ask-options").getByText("No", { exact: true }).waitFor();
    appendFileSync(transcript, event("session.resume", { selectedModel: "fixture-model" })
      + event("user.message", { content: "Follow-up prompt" })
      + event("assistant.message", { content: "Follow-up answer.", phase: "final_answer", model: "fixture-model" }));
    // The opened tool output is reading there (#1388): unless the view is back at the end by then, the
    // turn arrives under New messages, and the list does not draw a row that far below the view.
    const followUp = log.getByText("Follow-up answer.", { exact: true });
    const newMessages = page.locator(`.pane-frame[data-layout-pane="${pane}"]`).getByRole("button", { name: "New messages" });
    await followUp.or(newMessages).first().waitFor();
    // looked up and clicked in one step in the page: the list settling at its end in between unmounts the
    // button, and a locator click would wait on a button that is gone. New messages only, not the icon-only
    // Jump to latest that shares its class
    await page.evaluate((pane) => document.querySelector<HTMLButtonElement>(`.pane-frame[data-layout-pane="${pane}"] .chat-new-messages:not(.is-icon)`)?.click(), pane);
    await followUp.waitFor();
    appendFileSync(transcript, event("user.message", { content: "Finish task" })
      + event("assistant.message", { toolRequests: [{ toolCallId: "finish-call", name: "task_complete",
        arguments: { summary: "Autopilot finished this task." } }] })
      + event("tool.execution_complete", { toolCallId: "finish-call", success: true, result: { content: "done" } })
      + event("session.task_complete", { summary: "Autopilot finished this task." }));
    await log.getByText("Autopilot finished this task.", { exact: true }).waitFor();
    if (await head.getAttribute("aria-expanded") === "true") await head.click();
    await shot(page, "copilot-native-desktop.png", { animations: "disabled" });
    for (const viewport of [{ width: 1100, height: 800 }, { width: 390, height: 844 }]) {
      await page.setViewportSize(viewport);
      if (viewport.width === 390) {
        await page.locator("#workspace-drawer").waitFor({ state: "hidden" });
        await page.waitForFunction(() => {
          const drawer = document.querySelector("#workspace-drawer");
          return drawer === null || drawer.getBoundingClientRect().right <= 0 || getComputedStyle(drawer).display === "none";
        });
      }
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, "document must fit viewport");
      assert.equal(await log.evaluate((node) => node.scrollWidth <= node.clientWidth), true, "chat must not overflow horizontally");
    }
    await shot(page, "copilot-native-mobile.png", { animations: "disabled" });
    await page.getByRole("textbox", { name: "Message", exact: true }).fill("Fixture composer send");
    await page.getByRole("button", { name: "Send message", exact: true }).click();
    await waitUntil(() => readFileSync(input, "utf8").includes("Fixture composer send"), "composer text never reached owned Copilot fixture PTY", 10_000);
    let unavailable = true;
    const conversationRoute = /\/api\/pane\/conversation\?/;
    await page.route(conversationRoute, (route) => unavailable
      ? route.fulfill({ json: { source: "scrollback", turns: [] } })
      : route.continue());
    appendFileSync(transcript, event("user.message", { content: "Recover after a transient lookup" })
      + event("assistant.message", { content: "Conversation recovered without switching lenses.", phase: "final_answer" }));
    await page.locator(".chat-terminal-fallback summary").waitFor();
    assert.equal(await log.getByText("Native Copilot answer.", { exact: true }).count(), 0, "unverified history is hidden");
    unavailable = false;
    await log.getByText("Conversation recovered without switching lenses.", { exact: true }).waitFor({ timeout: 4000 });
    await page.locator(".chat-terminal-fallback").waitFor({ state: "detached" });
    await page.unroute(conversationRoute);
    const readableHistory = readFileSync(transcript, "utf8");
    for (const [type, data] of [
      ["user.message", { content: [{ type: "text", text: "unsupported native content" }] }],
      ["assistant.message", { content: [{ type: "text", text: "unsupported native content" }] }],
      ["assistant.message", { toolRequests: ["unreadable request"] }],
      ["assistant.message", { content: "", toolRequests: { toolCallId: "call", name: "shell" } }],
    ] as const) {
      writeFileSync(transcript, event("session.start", { sessionId: id })
        + event(type, data));
      await page.locator(".chat-terminal-fallback summary").waitFor();
      assert.equal(await log.getByText("Conversation recovered without switching lenses.", { exact: true }).count(), 0);
      writeFileSync(transcript, readableHistory);
      await log.getByText("Conversation recovered without switching lenses.", { exact: true }).waitFor();
      await page.locator(".chat-terminal-fallback").waitFor({ state: "detached" });
    }
    console.log("PASS Copilot native HTTP/React, tool detail, append, desktop/mobile, PTY send, transient recovery and unsupported-content terminal fallback");
  });
});
