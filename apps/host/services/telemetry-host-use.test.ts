import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tempFolders } from "../../../packages/protocol/fs-test-helpers.ts";
import type { PendingMessage } from "../../../packages/protocol/socket-frames.ts";
import type { TelemetryCounts } from "../../../packages/protocol/telemetry.ts";
import { NOTICE_VERSION } from "../../../packages/protocol/telemetry-notice.ts";
import { FEATURE_REQUESTS } from "../../../next/bridge/lib/featureUse.ts";
import { SERVED } from "../routes/served-routes.test-helpers.ts";
import { HOST_USE_ROUTES } from "./telemetry-host-use.ts";
import { Telemetry } from "./telemetry.ts";

const newDir = tempFolders("telemetry-host-");
afterEach(newDir.removeAll);

const DAY_MS = 86_400_000;
const COUNTS_URL = "https://telemetry.test/v1/counts";

function server({ notice = true } = {}) {
  const clock = { now: Date.parse("2026-10-08T12:00:00Z") };
  const sent: TelemetryCounts[] = [];
  const stateDir = newDir();
  const telemetry = new Telemetry({
    stateDir, version: "0.5.20", env: {}, platform: "linux", arch: "x64", previousVersion: () => null, countsOn: true,
    activeUrl: "https://telemetry.test/v1/active", countsUrl: COUNTS_URL, now: () => clock.now, noticeGraceMs: 0,
    fetch: (async (url: string, init: { body: string }) => {
      if (url === COUNTS_URL) sent.push(JSON.parse(init.body) as TelemetryCounts);
      return new Response(null, { status: 204 });
    }) as unknown as typeof fetch,
    setTimer: () => ({ clear: () => {} }),
  });
  const see = () => telemetry.change({ notice_seen: true, notice_version: NOTICE_VERSION });
  if (notice) see();
  const today = () => { telemetry.host.flush(); return telemetry.status().counts?.host; };
  return { telemetry, clock, sent, see, today, stateDir };
}

const call = (client: string | null, method = "POST", headers: Record<string, string> = {}) =>
  new Request("http://localhost/api/x?pane=secret-pane", { method, headers: { ...(client === null ? {} : { "x-ovis-client": client }), ...headers } });
const message = (id: string, state: PendingMessage["state"], code?: string): PendingMessage =>
  ({ id, request_id: 1, state, text: "secret text", created_at: "2026-10-08T12:00:00Z", ...(code === undefined ? {} : { error: { code, message: code } }) });

describe("what runs without a page, for the anonymous counts", () => {
  test("a program's calls are counted by what they are, a page's own requests and refused calls are not, and no name is kept", () => {
    const { telemetry, today } = server();
    telemetry.host.request(call("ovis-sdk"), "/api/native-tasks/start", 200, false);
    telemetry.host.request(call("secret-program"), "/api/agents", 200, false);
    telemetry.host.request(call("mcp:secret-client"), "/api/agents", 200, false);
    telemetry.host.request(call("mcp:secret-client", "POST", { "x-ovis-tool": "secret_tool" }), "/api/asks/create", 200, false);
    telemetry.host.request(call("ovis-sdk"), "/api/delegations/create", 403, false);
    telemetry.host.request(call(null), "/api/native-tasks/start", 200, false);
    const told = today();
    expect(told).toEqual({ counts: { agent_ask: 1, mcp_call: 1, sdk_call: 1, sdk_program: 1, task_start: 1 }, shown: ["mcp"] });
    expect(JSON.stringify(telemetry.status())).not.toContain("secret");
  });

  test("over the home network's HTTPS each connection of a page counts, today's or the new one's, and not what it loads", () => {
    const { telemetry, today } = server(), page = (path: string): Request => new Request(`https://192.168.0.2${path}`);
    telemetry.host.request(page("/v1/panes/p/chat"), "/v1", 200, true);
    telemetry.host.request(page("/v1/events"), "/v1", 200, false);
    expect(today()?.counts).toEqual({});
    telemetry.host.request(page("/v1/events"), "/v1", 200, true);
    for (let i = 0; i < 2; i++) telemetry.host.request(page("/ws"), "/ws", 101, true);
    expect(today()?.counts).toEqual({ lan_https: 2 });
  });

  test("a page of a device that may only watch, which counts nothing itself, is counted by its connections alone", () => {
    const { telemetry, today } = server(), ask = (path: string, status: number, watches: boolean): void => telemetry.host.request(new Request(`http://localhost${path}`), "/v1", status, false, watches);
    ask("/v1/panes/p/chat", 200, true);
    ask("/v1/panes/p/terminal", 101, true);
    ask("/v1/events", 403, true);
    ask("/v1/events", 200, false);
    expect(today()?.counts).toEqual({});
    ask("/v1/events", 200, true);
    for (let i = 0; i < 2; i++) ask("/ws", 101, true);
    // the range of three
    expect(today()?.counts).toEqual({ watching_open: 2 });
  });

  test("a queued message is told once as waiting, as stuck when it was, and as how it ended", () => {
    const { telemetry, today } = server();
    telemetry.host.queue([message("a", "queued"), message("b", "queued")]);
    telemetry.host.queue([message("a", "queued"), message("b", "held", "send_failed")]);
    telemetry.host.queue([message("b", "held", "send_failed")], [{ id: "a", outcome: "sent" }]);
    telemetry.host.queue([], [{ id: "a", outcome: "sent" }, { id: "b", outcome: "discarded" }]);
    expect(today()).toEqual({ counts: { queue_sent: 1, queue_stuck: 1, queue_wait: 1, queue_withdrawn: 1 }, shown: [] });
  });

  test("a message queued before an off says nothing after it", () => {
    const { telemetry, today } = server();
    telemetry.host.queue([message("a", "queued")]);
    telemetry.change({ enabled: false });
    telemetry.change({ enabled: true });
    telemetry.host.queue([message("a", "held", "send_failed")]);
    telemetry.host.queue([], [{ id: "a", outcome: "sent" }]);
    expect(today()).toEqual({ counts: {}, shown: [] });
  });

  test("nothing from before the notice or from before an off is kept, even when it was still on its way, and what comes after is", () => {
    const { telemetry, see, today } = server({ notice: false });
    telemetry.host.count("sdk_call");
    see();
    telemetry.host.count("mcp_call");
    expect(today()).toEqual({ counts: { mcp_call: 1 }, shown: [] });
    telemetry.host.count("sdk_call");
    telemetry.change({ enabled: false });
    telemetry.change({ enabled: true });
    telemetry.host.count("pc_job");
    expect(today()).toEqual({ counts: { pc_job: 1 }, shown: [] });
  });

  test("a day kept by an app that counted no features is sent without saying they were unused", async () => {
    const { telemetry, clock, sent, stateDir } = server();
    telemetry.change({ counts: { width: "wide", add: { chat_send: 1 }, shown: [], generation: 0 } });
    const file = join(stateDir, "telemetry.json");
    const saved = JSON.parse(readFileSync(file, "utf8")) as { counts: Record<string, unknown>[] };
    for (const side of ["host", "next_narrow", "next_wide"]) delete saved.counts[0]![side];
    writeFileSync(file, JSON.stringify(saved));
    clock.now += DAY_MS;
    await telemetry.active([]);
    for (let i = 0; i < 100 && sent.length === 0; i++) await Bun.sleep(5);
    expect(sent.map((message) => [message.wide, "host" in message, "next_wide" in message])).toEqual([[{ counts: { chat_send: 1 }, shown: [] }, false, false]]);
  });

  test("the new client's uses and screens go beside today's, never among them", async () => {
    const { telemetry, clock, sent } = server();
    const generation = telemetry.status().counts_generation;
    telemetry.tallyCounts({ width: "next_narrow", add: { chat_send: 2, to_next: 1 }, shown: ["composer"], generation });
    telemetry.tallyCounts({ width: "narrow", add: { chat_send: 1 }, shown: [], generation });
    await telemetry.active([], { surface: "mobile-pwa", next: true });
    await telemetry.active([], { surface: "browser" });
    expect(telemetry.status().active.usage).toMatchObject({ surfaces: ["browser"], next_surfaces: ["mobile-pwa"] });
    clock.now += DAY_MS;
    await telemetry.active([]);
    for (let i = 0; i < 100 && sent.length === 0; i++) await Bun.sleep(5);
    expect(sent[0]).toMatchObject({ narrow: { counts: { chat_send: 1 }, shown: [] }, wide: null, next_narrow: { counts: { chat_send: 1, to_next: 1 }, shown: ["composer"] }, next_wide: null });
  });

  test("a day with no page open is sent with the next visit", async () => {
    const { telemetry, clock, sent } = server();
    telemetry.host.count("pc_job");
    clock.now += DAY_MS;
    telemetry.host.flush();
    await telemetry.active([]);
    for (let i = 0; i < 100 && sent.length === 0; i++) await Bun.sleep(5);
    expect(sent.map(({ day, narrow, wide, host }) => ({ day, narrow, wide, host }))).toEqual([{ day: "2026-10-08", narrow: null, wide: null, host: { counts: { pc_job: 1 }, shown: [] } }]);
  });

  test("every counted path is one this server answers a POST on", () => {
    const served = (path: string) => Object.entries(SERVED).some(([route, methods]) =>
      route.replace(/:[a-z_]+/g, ":id") === path && methods.split(" ").includes("POST"));
    const counted = [...Object.keys(HOST_USE_ROUTES), ...Object.keys(FEATURE_REQUESTS)].map((path) => path.replace("/api/", ""));
    expect(counted.filter((path) => !served(path))).toEqual([]);
  });
});
