// A page of a real Chrome for a script that checks what an agent does there: of the browser of Ovis, and of the person's own behind the
// real gate. What an agent has a page do is asked for as the host does.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, lstatSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { does, type Doing } from "../apps/host/services/browser/agent-does.ts";
import type { ControlledPage } from "../apps/host/services/browser/controlled-page.ts";
import { AgentBrowser } from "../apps/host/services/browser/headless-page.ts";
import { ownBrowser } from "../apps/host/services/browser/own-browser.ts";
import { Cdp } from "../packages/browser/cdp.ts";
import { Gate } from "../packages/browser/gate.ts";
import type { ActionResult, AgentAction } from "../packages/protocol/browser-control.ts";
import { chromePath } from "./chrome-path.ts";

export async function until<T>(what: string, is: () => T | undefined | false): Promise<T> {
  for (const end = Date.now() + 15_000; ;) {
    const value = is();
    if (value !== undefined && value !== false) return value;
    if (Date.now() > end) throw new Error(`it never was so: ${what}`);
    await Bun.sleep(20);
  }
}

/** An agent that has that page, and nobody else wants it: but for what `more` says of that. */
export function agentOf(page: ControlledPage, own: boolean, more: Partial<Doing> = {}): (action: AgentAction) => Promise<ActionResult> {
  const its: Doing = {
    turn: () => page, isIts: () => true, signal: new AbortController().signal, own, act: { secret: false, at: 0, knows: () => undefined, ends: () => undefined },
    hands: async () => "", saw: () => ({ width: 0, height: 0 }), seen: () => undefined, sends: () => undefined, did: () => undefined, ...more,
  };
  return (action) => does(action, its);
}

/** Has it `goes` through a page of the person's own browser, and then one of Ovis's: or only of the one that is named. */
export async function inBrowsers(goes: (browser: string, page: ControlledPage, own: boolean) => Promise<void>, only = process.argv[2]): Promise<void> {
  process.env["OVIS_CHROME_PATH"] ||= chromePath();
  process.env["OVIS_BROWSER_NO_SANDBOX"] ||= "1";
  const dir = mkdtempSync(join(tmpdir(), "live-")), port = join(dir, "own", "DevToolsActivePort");
  // the password store of a desktop asks somebody to open it, and Chrome asks no site for anything before that
  const chrome = only === "ovis" ? undefined : spawn(chromePath(), ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${join(dir, "own")}`, "--no-first-run", "--no-sandbox", "--password-store=basic", "about:blank"], { stdio: "ignore" });
  try {
    if (chrome) {
      await until("Chrome is there", () => existsSync(port) && readFileSync(port, "utf8").includes("/devtools/"));
      const [number, path] = readFileSync(port, "utf8").trim().split("\n"), socket = new WebSocket(`ws://127.0.0.1:${number}${path}`);
      await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
      const there = new Cdp((message) => { socket.send(JSON.stringify(message)); });
      socket.onmessage = ({ data }) => {
        const { method, sessionId, params } = JSON.parse(String(data)) as { method?: string; sessionId?: string; params?: { targetInfo?: { type: string } } };
        // the gate knows of tabs alone, as the extension does: Chrome has workers of its own besides
        if (method === "Target.attachedToTarget" && sessionId === undefined && params?.targetInfo?.type !== "page") return;
        there.hears(String(data));
      };
      const { gate, openPage } = ownBrowser({ mac: false, gate: (says) => new Gate(there, { named: () => true, leads: async () => true, came: () => true }, says, () => undefined, { made: new Map(), changed: () => undefined }) });
      assert.equal(await gate.begins(), true);
      const page = await openPage({ onFrame: () => undefined, onExit: () => undefined });
      page.looked(true);
      try { await goes("their own", page, true); } finally { page.close(); }
      await gate.closes();
      socket.close();
    }
    if (only !== "own") {
      const page = await new AgentBrowser(join(dir, "agent")).openPage({ onFrame: () => undefined, onExit: () => undefined });
      try { await goes("Ovis's", page, false); } finally { page.close(); }
    }
  } finally {
    if (chrome) {
      chrome.kill();
      await new Promise((resolve) => { if (chrome.exitCode !== null || chrome.signalCode !== null) resolve(null); else chrome.once("exit", resolve); });
    }
    // it writes its profile as it closes
    await until("the browser of Ovis is closed", () => !lstatSync(join(dir, "agent", "SingletonLock"), { throwIfNoEntry: false }));
    rmSync(dir, { recursive: true, force: true });
  }
}
