/**
 * Agents drive the person's own browser (server/browser-host/host.ts, attached through its DevToolsActivePort file): the
 * path `ovis browser` takes, from the words as it reads them through the browser calls (server/agent-tools/browser-calls.ts)
 * and the CDP door to ServerBrowser attached to that browser. Only the hop from the CLI to the server's hub, which this
 * does not change, is left out.
 *
 *   bun scripts/browser-attach-regression.ts                      a headless Chrome of this PC, with a profile of its own
 *   bun scripts/browser-attach-regression.ts <DevToolsActivePort>  a browser opened to agents by hand (an isolated
 *                                                                  profile only, never a person's real one)
 */
import { randomBytes } from "node:crypto";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BrowserCalls } from "../server/agent-tools/browser-calls.ts";
import { chromeProgram, ChromeSocket } from "../server/browser-host/chrome.ts";
import { ServerBrowser } from "../server/browser-host/host.ts";
import { browserWords } from "./plugin-browser.ts";

type Json = Record<string, unknown>;

const root = mkdtempSync(join(tmpdir(), "ovis-attach-regression-"));
let portFile = process.argv[2];
let chrome: ReturnType<typeof spawn> | null = null;
if (portFile === undefined) {
  // CI's browser lane names the Chromium it provisioned
  const program = process.env["CHROME_PATH"] || chromeProgram(process.platform, process.env);
  if (program === null) {
    console.error("This PC has no Chrome or Edge.");
    process.exit(2);
  }
  const profile = join(root, "profile");
  // a throwaway browser for loopback test pages only: no sandbox, as every browser script on CI's runners
  chrome = spawn(program, ["--headless=new", "--no-sandbox", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--no-first-run", "--no-default-browser-check", "--password-store=basic", "--use-mock-keychain", "about:blank"], { stdio: ["ignore", "ignore", "pipe"] });
  let said = "";
  chrome.stderr?.on("data", (chunk: Buffer) => { said = (said + chunk.toString("utf8")).slice(-4000); });
  portFile = join(profile, "DevToolsActivePort");
  for (const until = Date.now() + 30_000; !existsSync(portFile) && Date.now() < until;) await Bun.sleep(100);
  if (!existsSync(portFile)) {
    console.error(`${program} did not open its debugging port within 30 s:\n${said}`);
    chrome.kill();
    rmSync(root, { recursive: true, force: true });
    process.exit(2);
  }
}

/** what reached the test's sites: each request's host and path */
const hits: string[] = [];
const PAGE = `<!doctype html><title>Attach</title><button onclick="document.getElementById('state').textContent = 'Saved'">Save</button><p id="state">Not saved</p>`;
const site = Bun.serve({
  port: 0, hostname: "127.0.0.1",
  fetch(request, server) {
    const url = new URL(request.url);
    hits.push(`${url.hostname}${url.pathname}`);
    if (url.pathname === "/ws" && server.upgrade(request)) return;
    return new Response(PAGE, { headers: { "content-type": "text/html" } });
  },
  websocket: { message() {} },
});
const allowed = `http://127.0.0.1:${site.port}`, blocked = `http://b.localhost:${site.port}`;
const reachedBlocked = () => hits.filter((hit) => hit.startsWith("b.localhost"));

const tokensDir = join(root, "tokens"), key = `claude-${randomBytes(16).toString("hex")}`, token = randomBytes(32).toString("base64url");
mkdirSync(tokensDir, { mode: 0o700 });
writeFileSync(join(tokensDir, `${key}.token`), token, { mode: 0o600 });
writeFileSync(join(tokensDir, `${key}.pane`), "p1", { mode: 0o600 });

let attachTo = portFile;
const host = new ServerBrowser({
  dir: join(root, "browser"), tokensDir, program: () => null, attach: () => ({ id: "chrome", name: "Chrome", portFile: attachTo }), enabled: () => true,
  rules: { policy: () => ({ blocked: ["b.localhost"], ovis: [] }), ownAddresses: () => [] },
});
await host.start();
const door = () => `http://127.0.0.1:${host.door.address}`;
const calls = new BrowserCalls({ grant: () => ({ key, url: door(), token }), refusal: () => null, shots: join(root, "shots") });
const caller = { pane: "p1", kind: "claude" };
const ovis = async (...words: string[]): Promise<Json> => {
  const call = browserWords(words);
  if (typeof call === "string") throw new Error(call);
  return await calls.call(caller, call.name, call.params) as Json;
};
const evaluate = async (script: string): Promise<string> => String(((await ovis("evaluate", script))["result"] as Json | undefined)?.["text"] ?? "");
/** waits until `ready` holds, at most 10 s: whether it did */
const until = async (ready: () => boolean | Promise<boolean>): Promise<boolean> => {
  for (const end = Date.now() + 10_000; Date.now() < end; await Bun.sleep(100)) if (await ready()) return true;
  return false;
};

let failed = 0;
const check = (step: string, ok: boolean, seen: unknown): void => {
  if (!ok) failed++;
  console.log(JSON.stringify({ step, result: ok ? "PASS" : "FAIL", seen }));
};
const snapshotOf = (answer: Json): string => JSON.stringify(answer["snapshot"] ?? "");
const agentTabs = async () => ((await ovis("tabs", "list")) as { tabs?: { tab: string; url?: string }[] }).tabs ?? [];

// the person's own tab, open before any agent comes, over a connection of their own
let person: ChromeSocket | null = null;
let personTab = "";
try {
  const link = await ChromeSocket.connect(portFile);
  person = link;
  personTab = (await link.send("Target.createTarget", { url: `${allowed}/person` }) as { targetId: string }).targetId;
  check("browser", true, (await link.send("Browser.getVersion") as { product: string }).product);

  const opened = await ovis("open", `${allowed}/agent`);
  check("ovis browser open", opened["kind"] === "ok" && snapshotOf(opened).includes('button \\"Save\\"'), opened);
  const agentTab = String(opened["tab"]);
  const ref = /button \\"Save\\" \[ref=(e\d+)\]/.exec(snapshotOf(await ovis("snapshot")))?.[1];
  const clicked = await ovis("click", ref ?? "e1");
  check("ovis browser click", snapshotOf(clicked).includes("Saved") && !snapshotOf(clicked).includes("Not saved"), clicked["snapshot"]);

  const tabs = await agentTabs();
  check("agent sees only its own tabs", tabs.length === 1 && tabs[0]?.tab === agentTab, tabs.map((tab) => tab.tab));
  const windowOf = async (targetId: string) => (await link.send("Browser.getWindowForTarget", { targetId }) as { windowId: number }).windowId;
  check("agent tab is in a window of its own", await windowOf(agentTab) !== await windowOf(personTab), null);

  // the person's cookies and storage are the whole profile's: an agent's own tab is refused them
  const agentCdp = new WebSocket(`ws://127.0.0.1:${host.door.address}/devtools/browser/${token}`);
  await new Promise((open, failed) => { agentCdp.onopen = open; agentCdp.onerror = failed; });
  const replies = new Map<number, (answer: Json) => void>();
  agentCdp.onmessage = (event) => { const answer = JSON.parse(String(event.data)) as Json; if (typeof answer["id"] === "number") replies.get(answer["id"])?.(answer); };
  let nextId = 1;
  const cdp = (method: string, params: Json = {}, sessionId?: string) => new Promise<Json>((answered) => { const id = nextId++; replies.set(id, answered); agentCdp.send(JSON.stringify({ id, method, params, ...(sessionId === undefined ? {} : { sessionId }) })); });
  // a tab the agent opens blank and fetches from at once: nothing leaves before its requests are screened
  const before = reachedBlocked().length;
  const blank = (await cdp("Target.createTarget", { url: "about:blank" }))["result"] as { targetId: string };
  const blankSession = ((await cdp("Target.attachToTarget", { targetId: blank.targetId, flatten: true }))["result"] as { sessionId: string }).sessionId;
  const raced = await Promise.all(Array.from({ length: 4 }, (_, n) => cdp("Runtime.evaluate", { expression: `fetch(${JSON.stringify(`${blocked}/raced-${n}`)}, { mode: "no-cors" }).then(() => "loaded", () => "refused")`, awaitPromise: true, returnByValue: true }, blankSession)));
  const racedValues = raced.map((answer) => (answer["result"] as { result?: { value?: unknown } } | undefined)?.result?.value);
  check("a blank tab's first requests are screened too", reachedBlocked().length === before && racedValues.every((value) => value === "refused"), racedValues);
  await cdp("Target.closeTarget", { targetId: blank.targetId });
  const attached = (await cdp("Target.attachToTarget", { targetId: agentTab, flatten: true }))["result"] as { sessionId: string };
  const asked = await Promise.all([cdp("Network.getAllCookies", {}, attached.sessionId), cdp("Network.getCookies", { urls: ["https://bank.example/"] }, attached.sessionId), cdp("Storage.clearDataForOrigin", { origin: "https://bank.example", storageTypes: "all" }, attached.sessionId)]);
  const pageOwn = await cdp("Runtime.evaluate", { expression: "1 + 1", returnByValue: true }, attached.sessionId);
  check("an agent's tab is refused the profile's cookies and storage, and still driven", asked.every((answer) => answer["error"] !== undefined) && (pageOwn["result"] as { result?: { value?: unknown } } | undefined)?.result?.value === 2, asked.map((answer) => answer["error"]));
  agentCdp.close();

  const refused = await ovis("open", `${blocked}/opened`);
  check("blocked site does not open", refused["kind"] === "error" && reachedBlocked().length === 0, refused["error"]);

  const reach = (url: string) => evaluate(`fetch(${JSON.stringify(url)}, { mode: "no-cors" }).then(() => "loaded", () => "refused")`);
  const [fine, refusedSite, refusedOvis] = [await reach(`${allowed}/fetched`), await reach(`${blocked}/fetched`), await reach(`${door()}/json/version`)];
  check("a page's request to a blocked site is refused", fine.includes("loaded") && refusedSite.includes("refused"), { fine, refusedSite });
  check("a page's request to Ovis itself is refused", refusedOvis.includes("refused"), refusedOvis);

  // each asks the blocked site first, then the allowed one: once the allowed one is reached, the blocked one was decided
  await evaluate(`(() => { for (const src of [${JSON.stringify(`${blocked}/framed`)}, ${JSON.stringify(`${allowed}/framed`)}]) { const frame = document.createElement("iframe"); frame.src = src; document.body.append(frame); } return "added"; })()`);
  const worker = `fetch(${JSON.stringify(`${blocked}/from-worker`)}, { mode: "no-cors" }).catch(() => {}).then(() => fetch(${JSON.stringify(`${allowed}/from-worker`)}, { mode: "no-cors" }))`;
  await evaluate(`(() => { new Worker(URL.createObjectURL(new Blob([${JSON.stringify(worker)}], { type: "text/javascript" }))); return "started"; })()`);
  const ran = await until(() => hits.includes("127.0.0.1/framed") && hits.includes("127.0.0.1/from-worker"));
  check("a frame and a worker of the page reach no blocked site", ran && reachedBlocked().length === 0, { ran, blocked: reachedBlocked() });

  // a page opens a popup only on a click: two buttons, pressed as an agent presses them
  await evaluate(`(() => { for (const [name, url] of [["Blocked popup", ${JSON.stringify(`${blocked}/popup`)}], ["Allowed popup", ${JSON.stringify(`${allowed}/popup`)}]]) { const button = document.createElement("button"); button.textContent = name; button.onclick = () => window.open(url); document.body.append(button); } return "added"; })()`);
  // each snapshot numbers the refs anew
  for (const button of [/button \\"Blocked popup\\" \[ref=(e\d+)\]/, /button \\"Allowed popup\\" \[ref=(e\d+)\]/]) await ovis("click", button.exec(snapshotOf(await ovis("snapshot")))?.[1] ?? "e1");
  await until(async () => hits.includes("127.0.0.1/popup") && (await agentTabs()).length >= 3);
  const withPopups = await agentTabs();
  check("a popup reaches no blocked site, and an allowed one is the agent's", reachedBlocked().length === 0 && hits.includes("127.0.0.1/popup") && withPopups.length >= 2, { blocked: reachedBlocked(), tabs: withPopups, hits: hits.slice(-6) });

  const socket = await ovis("open", `${allowed}/socket`, "--new-tab");
  const socketTab = String(socket["tab"]);
  // the tab is there first, listed as the agent's: only then does its going away say the socket closed it
  const listed = socket["kind"] === "ok" && (await agentTabs()).some((tab) => tab.tab === socketTab);
  await evaluate(`(() => { new WebSocket(${JSON.stringify(`ws://b.localhost:${site.port}/ws`)}); return "opened"; })()`);
  await until(async () => !(await agentTabs()).some((tab) => tab.tab === socketTab));
  const left = (await agentTabs()).map((tab) => tab.tab);
  check("a tab that opens a socket to a blocked site is closed", listed && left.length > 0 && !left.includes(socketTab), { listed, socketTab, left });

  await host.stop(false);
  const agents = new Set([agentTab, ...withPopups.map((tab) => tab.tab)]);
  const pagesNow = async () => ((await link.send("Target.getTargets")) as { targetInfos: { targetId: string; type: string; url: string }[] }).targetInfos.filter((info) => info.type === "page");
  await until(async () => !(await pagesNow()).some((page) => agents.has(page.targetId)));
  const pages = await pagesNow();
  check("turning it off closes only the agents' tabs", !pages.some((page) => agents.has(page.targetId)) && pages.some((page) => page.targetId === personTab), pages.map((page) => page.url));
  check("the person's browser keeps running", await link.send("Browser.getVersion").then(() => true, () => false), null);

  attachTo = join(root, "no-such-browser", "DevToolsActivePort");
  await host.start();
  // turning it off took every launch's token back
  writeFileSync(join(tokensDir, `${key}.token`), token, { mode: 0o600 });
  writeFileSync(join(tokensDir, `${key}.pane`), "p1", { mode: 0o600 });
  const unreachable = await ovis("open", `${allowed}/agent`);
  check("a browser not open to agents is said so, with the step", unreachable["kind"] === "error" && JSON.stringify(unreachable).includes("browser_unreachable") && JSON.stringify(unreachable).includes("chrome://inspect"), unreachable);
} finally {
  await host.stop(false);
  if (person !== null && personTab !== "") await person.send("Target.closeTarget", { targetId: personTab }).catch(() => {});
  person?.close();
  site.stop(true);
  // its profile is free once it ended
  if (chrome !== null && chrome.exitCode === null) {
    const exited = new Promise((ended) => chrome!.once("exit", ended));
    chrome.kill();
    await Promise.race([exited, new Promise((late) => setTimeout(late, 10_000))]);
  }
  rmSync(root, { recursive: true, force: true });
}
console.log(failed === 0 ? "ALL PASS" : `${failed} FAILED`);
process.exit(failed === 0 ? 0 : 1);
