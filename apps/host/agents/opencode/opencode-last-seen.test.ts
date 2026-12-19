import { afterAll, expect, it, spyOn } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { HerdrPane, SessionSnapshot } from "../../../../packages/protocol/protocol.ts";
import { OPENCODE_LAST_SEEN_SOURCE } from "../../../../packages/protocol/opencode-session.ts";
import { sendCommandAsData } from "../../panes/command-data-send.ts";
import { paneTranscript } from "../../panes/transcript-paths.ts";
import * as herdr from "../../herdr/client.ts";
import { closeOpenCodeNative } from "../../panes/opencode-native.ts";
import { forgetOpenCodeService, openCodeServiceOptions } from "./opencode-service.ts";
import { opencodeTabsOn } from "./opencode.ts";

// An untitled OpenCode 2.4.5 session at rest is only the one last seen on the pane's screen (herdr-core): Chat reads it,
// but not over OpenCode's home screen, and nothing is sent to it, as the TUI may show another by now (#5423)
const session = "ses_db742ce65ffeE0cqaIO78a5Ld1";
const recorded = (name: string) => readFileSync(join(import.meta.dir, "../../fixtures", `${name}.txt`), "utf8");
const posts: string[] = [];
const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch(request) {
  const url = new URL(request.url);
  if (request.method === "POST") { posts.push(url.pathname); return new Response(null, { status: 204 }); }
  if (url.pathname === "/api/info") return Response.json({ version: "2.4.5", pid: process.pid });
  if (url.pathname === `/api/session/${session}`) return Response.json({ data: { id: session } });
  return new Response(null, { status: 404 });
} });
const dir = mkdtempSync(join(tmpdir(), "opencode-last-seen-"));
writeFileSync(join(dir, "service.json"), JSON.stringify({ url: server.url.origin, pid: process.pid, password: "x", version: "2.4.5" }));
openCodeServiceOptions.stateDir = dir;
forgetOpenCodeService();
let live: HerdrPane;
let screen = "";
const rpc = spyOn(herdr, "herdrRpc").mockImplementation((async (method: string) => {
  // as herdr-core's adapter answers: no scroll geometry
  if (method === "pane.get") return { pane: live };
  if (method === "pane.read") return { read: { text: screen } };
  return { process_info: { foreground_processes: [] } };
}) as never);
afterAll(async () => {
  closeOpenCodeNative();
  rpc.mockRestore();
  delete openCodeServiceOptions.stateDir;
  forgetOpenCodeService();
  await server.stop(true);
  rmSync(dir, { recursive: true, force: true });
});

const bound = (source: string): HerdrPane => ({ pane_id: "p_1", agent: "opencode", agent_status: "idle", cwd: "/home/user/project", agent_session: { agent: "opencode", source, kind: "id", value: session } }) as unknown as HerdrPane;
const transcript = () => paneTranscript("p_1", undefined, { panes: [live] } as unknown as SessionSnapshot, undefined, join(dir, "opencode.db"));

it("reads the session last seen in an OpenCode pane, but not while the pane shows OpenCode's home screen", async () => {
  live = bound(OPENCODE_LAST_SEEN_SOURCE);
  screen = recorded("opencode-permission-2.4.5-a");
  expect(await transcript()).toMatchObject({ source: "opencode-transcript", session });
  screen = recorded("opencode-home-2.4.5");
  await expect(transcript()).rejects.toThrow("no_session_id");
});

// OpenCode lays OPENCODE_CLI_CONFIG_CONTENT over its cli.json, and its default "auto" keeps tabs off only inside herdr or hc
it("reads OpenCode's tabs setting from its cli.json with the environment's config laid over it, as the OpenCode in front runs", () => {
  const config = mkdtempSync(join(tmpdir(), "opencode-tabs-"));
  try {
    const env = (overlay?: string, terminal: Record<string, string> = { HC_TERMINAL_ID: "term_1" }) =>
      ({ XDG_CONFIG_HOME: config, ...terminal, ...(overlay === undefined ? {} : { OPENCODE_CLI_CONFIG_CONTENT: overlay }) });
    expect([opencodeTabsOn(env()), opencodeTabsOn(env(undefined, { HERDR_ENV: "1" })), opencodeTabsOn(env(undefined, {}))]).toEqual([false, false, true]);
    mkdirSync(join(config, "opencode"), { recursive: true });
    writeFileSync(join(config, "opencode", "cli.json"), `{ "tabs": { "mode": "on" }, }`);
    expect([env(), env("{}"), env(`{"theme":"x"}`)].map((each) => opencodeTabsOn(each))).toEqual([true, true, true]);
    expect([opencodeTabsOn(env(`{"tabs":{"mode":"auto"}}`)), opencodeTabsOn(env(`{"tabs":{"mode":"auto"}}`, {}))]).toEqual([false, true]);
    writeFileSync(join(config, "opencode", "cli.json"), `{ "tabs": { "enabled": false } }`);
    expect([opencodeTabsOn(env()), opencodeTabsOn(env(`{"tabs":{"enabled":true}}`))]).toEqual([false, true]);
    // each layer's `enabled` stands for its own `mode` before they merge: the overlay's `enabled` beats the file's `mode`
    writeFileSync(join(config, "opencode", "cli.json"), `{ "tabs": { "mode": "off" } }`);
    expect([opencodeTabsOn(env(`{"tabs":{"enabled":true}}`)), opencodeTabsOn(env(`{"tabs":{"enabled":true,"mode":"auto"}}`))]).toEqual([true, false]);
    expect(opencodeTabsOn(env(undefined, {}))).toBe(false);
    writeFileSync(join(config, "opencode", "cli.json"), `{ "tabs": { "enabled": true } }`);
    expect([opencodeTabsOn(env()), opencodeTabsOn(env(`{"tabs":{"mode":"off"}}`))]).toEqual([true, false]);
  } finally { rmSync(config, { recursive: true, force: true }); }
});

// herdr 2713feb: OPENCODE_CONFIG_DIR is OpenCode's folder when set, as apps/host/skills/opencode.ts reads its commands
it("reads the tabs setting from OPENCODE_CONFIG_DIR's cli.json before the one under XDG_CONFIG_HOME", () => {
  const root = mkdtempSync(join(tmpdir(), "opencode-config-dir-"));
  try {
    const xdg = join(root, "xdg");
    const pointed = join(root, "pointed");
    mkdirSync(join(xdg, "opencode"), { recursive: true });
    mkdirSync(pointed, { recursive: true });
    writeFileSync(join(xdg, "opencode", "cli.json"), `{ "tabs": { "mode": "off" } }`);
    const env = (extra: Record<string, string> = {}) => ({ XDG_CONFIG_HOME: xdg, OPENCODE_CONFIG_DIR: pointed, ...extra });
    // no cli.json in the folder pointed at: the one under XDG_CONFIG_HOME still stands
    expect(opencodeTabsOn(env())).toBe(false);
    writeFileSync(join(pointed, "cli.json"), `{ "tabs": { "mode": "on" } }`);
    expect(opencodeTabsOn(env())).toBe(true);
    expect(opencodeTabsOn(env({ OPENCODE_CLI_CONFIG_CONTENT: `{"tabs":{"mode":"off"}}` }))).toBe(false);
    expect(opencodeTabsOn({ XDG_CONFIG_HOME: xdg, OPENCODE_CONFIG_DIR: "" })).toBe(false);
    // a cli.json there that sets no tabs leaves the setting to the one under XDG_CONFIG_HOME
    writeFileSync(join(pointed, "cli.json"), `{ "theme": "x" }`);
    expect(opencodeTabsOn(env())).toBe(false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

it.skipIf(process.platform === "win32")("sends /compact to an OpenCode session only while the pane shows it, never to one only last seen there", async () => {
  live = bound(OPENCODE_LAST_SEEN_SOURCE);
  expect(await sendCommandAsData(live, { agent: "opencode", kind: "compact" }, () => true)).toBeNull();
  expect(await sendCommandAsData(live, { agent: "opencode", kind: "command", name: "review", text: "/review" }, () => true)).toBeNull();
  expect(posts).toEqual([]);
  live = bound("herdr:opencode");
  const selected = { ...live, terminal_id: "previous-terminal" };
  await expect(sendCommandAsData(selected, { agent: "opencode", kind: "compact" }, () => true))
    .rejects.toMatchObject({ code: "pending_target_changed" });
  expect(posts).toEqual([]);
  expect(await sendCommandAsData(live, { agent: "opencode", kind: "compact" }, () => true)).toMatchObject({ ran: false });
  expect(posts).toEqual([`/api/session/${session}/compact`]);
});
