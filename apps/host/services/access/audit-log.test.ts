import { afterEach, describe, expect, it, spyOn } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Link } from "../../../../packages/fap-link/link.ts";
import type { Access } from "./access.ts";
import { RETRY } from "../fap/ops.ts";
import { bounded } from "../../relay/test-helpers.ts";
import { AUDIT_FILE, AuditLog, auditActor, auditStatus, auditTail, auditedLink, firstWord, type AuditActor } from "./audit-log.ts";

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
const stateDir = () => { const dir = mkdtempSync(join(tmpdir(), "ovis-audit-")); dirs.push(dir); return dir; };
const lines = (dir: string) => readFileSync(join(dir, AUDIT_FILE), "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line) as Record<string, unknown>);

const phone = { id: "0123456789abcdef", label: "Phone", role: "drive" as const };
const relay: Access = { level: "full", via: "relay", role: "drive", device: phone };
const local: Access = { level: "full", via: "local", role: "drive" };
const facts = (access: Access, extra: Partial<Parameters<typeof auditActor>[0]> = {}) => ({
  access, ownWindow: access.level === "full" && access.via === "local", bridge: false, vouchedPeer: false, address: null, node: null, headers: new Headers(), ...extra,
});
const phoneActor: AuditActor = { who: { via: "relay", device: phone.id, label: "Phone" } };

describe("who a request is", () => {
  it("names a remote device, another PC and a program that names itself, and nobody for this PC's own window", () => {
    expect(auditActor(facts(relay))).toEqual(phoneActor);
    expect(auditActor(facts(relay, { vouchedPeer: true }))).toEqual({ who: { via: "relay", device: phone.id, label: "Phone", pc: true } });
    expect(auditActor(facts({ level: "full", via: "tailscale", role: "drive", login: "me@example.com" }, { node: "laptop" })))
      .toEqual({ who: { via: "tailscale", login: "me@example.com", node: "laptop" } });
    expect(auditActor(facts({ level: "full", via: "token", role: "drive" }, { address: "192.168.1.7" }))).toEqual({ who: { via: "token", address: "192.168.1.7" } });
    expect(auditActor(facts(local, { bridge: true }))).toEqual({ who: { via: "bridge" } });
    // the owner at this PC's own screen is not logged
    expect(auditActor(facts(local))).toBeNull();
    expect(auditActor(facts({ level: "none", reason: "token_required" }))).toBeNull();
    // an MCP or SDK client on this PC names itself, and is logged
    const mcp = new Headers({ "x-ovis-client": "mcp:claude-code", "x-ovis-tool": "sessions.send" });
    expect(auditActor(facts(local, { headers: mcp }))).toEqual({ who: { via: "local" }, client: "mcp:claude-code", tool: "sessions.send" });
    // a label that is not a plain name is dropped, never written
    expect(auditActor(facts(local, { headers: new Headers({ "x-ovis-client": "mcp:x\",\"who\":{\"via\":\"relay\"}" }) }))).toBeNull();
  });
});

describe("the remote action log", () => {
  it("writes an owner-only line per HTTP action, with its target and never its text", async () => {
    const dir = stateDir();
    const log = new AuditLog(dir, { now: () => Date.parse("2026-12-17T12:00:00Z") });
    const send = new Request("https://pc.invalid/api/pane/input", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ pane_id: "w1:p2", text: "export TOKEN=hunter2" }) });
    const pending = log.beginRequest(phoneActor, send, new URL(send.url));
    await send.json();
    await pending?.end("/api/pane/input", 200);
    const open = new Request("https://pc.invalid/api/tab/create", { method: "POST", body: JSON.stringify({ workspace_id: "w1", cwd: "/home/me/repo",
      agent: { kind: "claude", name: "claude", args: ["--api-key", "sk-secret"] }, first_message: "my plans", env: { SECRET: "x" } }) });
    const opening = log.beginRequest(phoneActor, open, new URL(open.url));
    await open.json();
    await opening?.end("/api/tab/create", 500);
    const file = new Request("https://pc.invalid/api/fs/text?pane_id=w1:p2&path=notes.md");
    await log.beginRequest(phoneActor, file, new URL(file.url))?.end("/api/fs/text", 200);
    // reads that change nothing and the client's own bookkeeping are left out
    for (const [path, method] of [["/api/health", "GET"], ["/api/telemetry", "POST"], ["/api/pane/conversation", "GET"]] as const) {
      const quiet = new Request(`https://pc.invalid${path}`, { method, ...(method === "POST" ? { body: "{}" } : {}) });
      expect(log.beginRequest(phoneActor, quiet, new URL(quiet.url))).toBeNull();
    }
    expect(log.beginRequest(null, send, new URL(send.url))).toBeNull();

    expect(lines(dir)).toEqual([
      { at: "2026-12-17T12:00:00.000Z", who: phoneActor.who, what: "POST /api/pane/input", target: { pane: "w1:p2" }, outcome: "ok", status: 200 },
      { at: "2026-12-17T12:00:00.000Z", who: phoneActor.who, what: "POST /api/tab/create", target: { workspace: "w1", cwd: "/home/me/repo", command: "claude" }, outcome: "failed", status: 500 },
      { at: "2026-12-17T12:00:00.000Z", who: phoneActor.who, what: "GET /api/fs/text", target: { pane: "w1:p2", path: "notes.md" }, outcome: "ok", status: 200 },
    ]);
    const raw = readFileSync(join(dir, AUDIT_FILE), "utf8");
    for (const secret of ["hunter2", "sk-secret", "my plans", "SECRET"]) expect(raw).not.toContain(secret);
    if (process.platform !== "win32") expect(statSync(join(dir, AUDIT_FILE)).mode & 0o777).toBe(0o600);
    log.close();
  });

  it("writes one line when a connection starts typing into a pane, and a command's first word only", () => {
    const dir = stateDir();
    let now = 0;
    const log = new AuditLog(dir, { now: () => now });
    const frames = log.frames(phoneActor);
    for (const text of ["l", "s", "\r"]) frames({ type: "input", pane_id: "w1:p2", text }, false);
    now = 61_000;
    frames({ type: "keys", pane_id: "w1:p2", keys: ["Enter"] }, false);
    frames({ type: "submit", id: 1, pane_id: "w1:p2", text: "/model opus-secret", payload: "/model opus-secret" }, false);
    frames({ type: "submit", id: 2, pane_id: "w1:p2", text: "please read my diary", payload: "please read my diary" }, true);
    frames({ type: "secret", id: 3, pane_id: "w1:p2", prompt: "Password", secret: "hunter2" }, false);
    frames({ type: "ping", id: 4 }, false);
    expect(lines(dir).map(({ what, target, outcome }) => ({ what, target, outcome }))).toEqual([
      { what: "ws input", target: { pane: "w1:p2" }, outcome: "handled" },
      { what: "ws keys", target: { pane: "w1:p2" }, outcome: "handled" },
      { what: "ws submit", target: { pane: "w1:p2", command: "/model" }, outcome: "handled" },
      { what: "ws submit", target: { pane: "w1:p2" }, outcome: "failed" },
      { what: "ws secret", target: { pane: "w1:p2" }, outcome: "handled" },
    ]);
    const raw = readFileSync(join(dir, AUDIT_FILE), "utf8");
    for (const secret of ["opus-secret", "diary", "hunter2", "Password"]) expect(raw).not.toContain(secret);
  });

  it("records the agent link's writes by op and thread, never the prompt", async () => {
    const dir = stateDir();
    const log = new AuditLog(dir);
    const answers: Record<string, unknown> = { thread_send: { kind: "ok" }, thread_list: { kind: "ok", threads: [] }, thread_create: { kind: "error", error: { code: "device_unavailable", message: "no" } } };
    const link = { call: async (op: string) => answers[op] } as unknown as Link;
    const audited = auditedLink(link, log, phoneActor);
    await audited.call("thread_send", { thread: "t-1", prompt: "my secret plan" });
    await audited.call("thread_list", {});
    await audited.call("thread_create", { harness: "codex", prompt: "another secret" });
    expect(lines(dir).map(({ what, target, outcome }) => ({ what, target, outcome }))).toEqual([
      { what: "fap thread_send", target: { thread: "t-1" }, outcome: "ok" },
      { what: "fap thread_create", target: { command: "codex" }, outcome: "failed" },
    ]);
    expect(readFileSync(join(dir, AUDIT_FILE), "utf8")).not.toContain("secret");
  });

  it("keeps its size bounded by rotating, and tails across the rotation", () => {
    const dir = stateDir();
    const log = new AuditLog(dir, { fileBytes: 600, files: 3 });
    const frames = log.frames(phoneActor);
    for (let index = 0; index < 40; index++) frames({ type: "take-over", pane_id: `w1:p${index}` }, false);
    const kept = readdirSync(dir).filter((name) => name.startsWith(AUDIT_FILE)).sort();
    expect(kept).toEqual([AUDIT_FILE, `${AUDIT_FILE}.1`, `${AUDIT_FILE}.2`]);
    for (const name of kept) expect(statSync(join(dir, name)).size).toBeLessThanOrEqual(600);
    expect(auditTail(dir, 3).map((line) => (JSON.parse(line) as { target: { pane: string } }).target.pane)).toEqual(["w1:p37", "w1:p38", "w1:p39"]);
    expect(auditStatus(dir)).toMatchObject({ path: join(dir, AUDIT_FILE), files: 3, last_error: null });
    log.close();
  });

  it("tells a write error while it lasts, warns once per failing streak, and keeps writing once it can", () => {
    if (process.platform === "win32" || process.getuid?.() === 0) return;
    const dir = stateDir();
    const log = new AuditLog(dir, { now: () => Date.parse("2026-12-17T12:00:00Z") });
    const warning = spyOn(console, "warn").mockImplementation(() => {});
    try {
      writeFileSync(join(dir, AUDIT_FILE), "", { mode: 0o600 });
      chmodSync(join(dir, AUDIT_FILE), 0o400);
      for (const pane of ["w1:p1", "w1:p2"]) log.frames(phoneActor)({ type: "take-over", pane_id: pane }, false);
      expect(auditStatus(dir).last_error).toEqual({ code: "EACCES", at: "2026-12-17T12:00:00.000Z" });
      expect(warning.mock.calls).toEqual([["Remote action log not written: remote-actions.jsonl (EACCES)"]]);
      chmodSync(join(dir, AUDIT_FILE), 0o600);
      log.frames(phoneActor)({ type: "take-over", pane_id: "w1:p3" }, false);
      expect(lines(dir)).toHaveLength(1);
      expect(auditStatus(dir).last_error).toBeNull();
      // a log that is not a file is reported as failing, never counted as a log file
      log.close();
      rmSync(join(dir, AUDIT_FILE));
      mkdirSync(join(dir, AUDIT_FILE));
      const again = new AuditLog(dir);
      again.frames(phoneActor)({ type: "take-over", pane_id: "w1:p4" }, false);
      expect(auditStatus(dir)).toMatchObject({ files: 0, bytes: 0, last_error: { code: "EISDIR" } });
      expect(warning).toHaveBeenCalledTimes(2);
      again.close();
    } finally { warning.mockRestore(); }
  });

  it("never writes its error file through a symlink", () => {
    if (process.platform === "win32") return;
    const dir = stateDir();
    const elsewhere = join(stateDir(), "elsewhere.txt");
    writeFileSync(elsewhere, "unchanged");
    symlinkSync(elsewhere, join(dir, "remote-actions.error.json"));
    mkdirSync(join(dir, AUDIT_FILE));
    const warning = spyOn(console, "warn").mockImplementation(() => {});
    try {
      new AuditLog(dir).frames(phoneActor)({ type: "take-over", pane_id: "w1:p1" }, false);
    } finally { warning.mockRestore(); }
    expect(readFileSync(elsewhere, "utf8")).toBe("unchanged");
  });
});

describe("what the log keeps of a command", () => {
  it("skips leading variable assignments and leaves out anything shaped like a token", () => {
    expect(firstWord("GITHUB_TOKEN=ghp_abcdef123456 claude --resume")).toBe("claude");
    expect(firstWord("env OPENAI_API_KEY=sk-live-XYZ A=1 /usr/local/bin/codex exec")).toBe("codex");
    expect(firstWord("OPENAI_API_KEY=sk-live-XYZ")).toBeUndefined();
    for (const token of ["ghp_abcdefghijklmnopqrstuvwxyz0123456789", "sk-live-abcdefghijklmnop", "xoxb-1234-5678-abcdef", "AKIAABCDEFGHIJKLMNOP", "eyJhbGciOiJIUzI1NiJ9.e30.x", "Zk3s9QpL2mN8vR4tY7uW1xA6cE0bH5jD"]) {
      expect(firstWord(`${token} --flag`)).toBe("[redacted]");
    }
    for (const command of ["claude", "codex", "/model", "opencode", "gemini-cli"]) expect(firstWord(`${command} x`)).toBe(command);
  });

  it("reads a quoted assignment whole, and skips what env's own options take", () => {
    expect(firstWord("PASSWORD='my secret phrase' psql -h db")).toBe("psql");
    expect(firstWord('API_KEY="hunter two" claude')).toBe("claude");
    expect(firstWord("env -u HOME -C /tmp A='x y' codex exec")).toBe("codex");
    expect(firstWord("env --unset=HOME codex")).toBe("codex");
    expect(firstWord("TOKEN='never closed claude")).toBeUndefined();
  });

  it("names an agent launched with a secret in front of it, without the secret", async () => {
    const dir = stateDir();
    const log = new AuditLog(dir);
    const body = JSON.stringify({ workspace_id: "w1", agent: { kind: "GITHUB_TOKEN=ghp_LIVEROUTE123 claude" } });
    const create = new Request("https://pc.invalid/api/tab/create", { method: "POST", headers: { "content-type": "application/json", "content-length": String(body.length) }, body });
    const creating = log.beginRequest(phoneActor, create, new URL(create.url));
    await create.json();
    await creating?.end("/api/tab/create", 502);
    expect(lines(dir).map(({ target }) => target)).toEqual([{ workspace: "w1", command: "claude" }]);
    expect(readFileSync(join(dir, AUDIT_FILE), "utf8")).not.toContain("ghp_");
  });
});

describe("a terminal connection's frames", () => {
  it("calls an action a connection that may not type sent refused, and one handled otherwise", () => {
    const dir = stateDir();
    const frames = new AuditLog(dir).frames(phoneActor);
    frames({ type: "insert", id: 1, pane_id: "w1:p1", text: "rm -rf /" }, false, true);
    frames({ type: "submit", id: 2, pane_id: "w1:p2", text: "hello", payload: "hello" }, false, true);
    frames({ type: "take-over", pane_id: "w1:p3" }, false, true);
    frames({ type: "submit", id: 3, pane_id: "w1:p4", text: "hello", payload: "hello" }, false, false);
    expect(lines(dir).map(({ what, outcome }) => [what, outcome])).toEqual([["ws insert", "refused"], ["ws submit", "refused"], ["ws take-over", "handled"], ["ws submit", "handled"]]);
  });

  it("names a slash command only when its name is not all that was sent", () => {
    const dir = stateDir();
    const frames = new AuditLog(dir).frames(phoneActor);
    for (const text of ["/hunter2", "/model opus", "  /compact  "]) frames({ type: "submit", id: 1, pane_id: "w1:p1", text, payload: text }, false);
    expect(lines(dir).map(({ target }) => target)).toEqual([
      { pane: "w1:p1", command: "[slash command]" }, { pane: "w1:p1", command: "/model" }, { pane: "w1:p1", command: "[slash command]" },
    ]);
    expect(readFileSync(join(dir, AUDIT_FILE), "utf8")).not.toContain("hunter2");
  });

  it("keeps what it remembers of typing bounded, however many panes a connection names", () => {
    const dir = stateDir();
    const frames = new AuditLog(dir, { now: () => 0 }).frames(phoneActor);
    frames({ type: "input", pane_id: "w1:first", text: "a" }, false);
    for (let index = 0; index < 5_000; index++) frames({ type: "input", pane_id: `w9:p${index}`, text: "a" }, false, true);
    // the oldest pane was let go: typing there again within the pause is a new line, not remembered forever
    frames({ type: "input", pane_id: "w1:first", text: "b" }, false);
    expect(lines(dir).filter(({ target }) => (target as { pane: string }).pane === "w1:first")).toHaveLength(2);
  });

  it("names no tool for a connection, whose tool is only the one that opened it", async () => {
    const dir = stateDir();
    const log = new AuditLog(dir);
    const mcp: AuditActor = { who: { via: "local" }, client: "mcp:claude-code", tool: "agents.list" };
    log.frames(mcp)({ type: "take-over", pane_id: "w1:p1" }, false);
    await auditedLink({ call: async () => ({ kind: "ok" }) } as unknown as Link, log, mcp).call("thread_send", { thread: "t-1" });
    expect(lines(dir).map(({ client, tool }) => [client, tool])).toEqual([["mcp:claude-code", undefined], ["mcp:claude-code", undefined]]);
  });
});

describe("an approval", () => {
  it("names the option chosen, never the text typed with it", async () => {
    const dir = stateDir();
    const log = new AuditLog(dir);
    for (const answer of [{ option_index: 1, custom_text: "my secret note" }, { option_indices: [0, 2] }, { custom_text: "typed answer" }]) {
      const request = new Request("https://pc.invalid/api/pane/prompt/answer", { method: "POST", body: JSON.stringify({ pane_id: "w1:p2", prompt_id: "q1", ...answer }) });
      const pending = log.beginRequest(phoneActor, request, new URL(request.url));
      await request.json();
      await pending?.end("/api/pane/prompt/answer", 200);
    }
    expect(lines(dir).map(({ target }) => target)).toEqual([{ pane: "w1:p2", option: "1" }, { pane: "w1:p2", option: "0,2" }, { pane: "w1:p2" }]);
    const raw = readFileSync(join(dir, AUDIT_FILE), "utf8");
    for (const secret of ["my secret note", "typed answer"]) expect(raw).not.toContain(secret);
  });
});

describe("a request the log never holds up or changes", () => {
  it("answers at once when the route leaves a body unread that never ends", async () => {
    const dir = stateDir();
    const log = new AuditLog(dir);
    const endless = new Request("https://pc.invalid/api/fs/text?path=a.md", { method: "PUT", body: new ReadableStream<Uint8Array>({ pull() {} }), duplex: "half" } as RequestInit);
    await bounded(log.beginRequest(phoneActor, endless, new URL(endless.url))!.end("/api/fs/text", 413), 5_000, "the line of a refused upload");
    expect(lines(dir)).toEqual([expect.objectContaining({ what: "PUT /api/fs/text", target: { path: "a.md" }, outcome: "refused", status: 413 })]);
  });

  it("reads no more than a small prefix of a large body, whatever the route does with it", async () => {
    const dir = stateDir();
    const log = new AuditLog(dir);
    let pulled = 0;
    const chunk = new Uint8Array(64 * 1024).fill(0x20);
    const big = new ReadableStream<Uint8Array>({ pull(controller) { pulled += 1; if (pulled > 1024) controller.close(); else controller.enqueue(chunk); } });
    const upload = new Request("https://pc.invalid/api/fs/text?path=b.md", { method: "PUT", body: big, duplex: "half" } as RequestInit);
    await bounded(log.beginRequest(phoneActor, upload, new URL(upload.url))!.end("/api/fs/text", 413), 5_000, "the line of a large upload");
    expect(pulled).toBeLessThanOrEqual(8);
    expect(lines(dir)).toHaveLength(1);
  });

  it("keeps a malformed escape in a path as it came, and an unmatched route by its path", async () => {
    const dir = stateDir();
    const log = new AuditLog(dir);
    for (const path of ["/api/browser-panels/%ZZ", "/api/browser-panels/%E0%A4%A/control/input"]) {
      const request = new Request(`https://pc.invalid${path}`, { method: "DELETE" });
      await log.beginRequest(phoneActor, request, new URL(request.url))!.end(`/api/browser-panels/:id`, 404);
    }
    const probe = new Request("https://pc.invalid/api/nope", { method: "POST" });
    await log.beginRequest(phoneActor, probe, new URL(probe.url))!.end("unmatched", 404);
    expect(lines(dir).map(({ what, target }) => [what, target])).toEqual([
      ["DELETE /api/browser-panels/:id", { browser: "%ZZ" }],
      ["DELETE /api/browser-panels/:id", { browser: "%E0%A4%A" }],
      ["POST /api/nope", undefined],
    ]);
  });
});

describe("the agent link", () => {
  const READ_OPS = ["thread_list", "thread_read", "thread_config_get", "sessions", "harnesses", "models", "fleet", "devices"];

  it("logs every op that changes something, by what it changes and not by whether it may be retried, and no read", async () => {
    const dir = stateDir();
    const log = new AuditLog(dir);
    const link = { call: async () => ({ kind: "ok" }) } as unknown as Link;
    const audited = auditedLink(link, log, phoneActor);
    const ops = [...Object.keys(RETRY), "thread_some_future_op"];
    for (const op of ops) await audited.call(op, { thread: "t-1" });
    expect(lines(dir).map(({ what }) => what)).toEqual(ops.filter((op) => !READ_OPS.includes(op)).map((op) => `fap ${op}`));
    expect(lines(dir).map(({ what }) => what)).toContain("fap thread_config_set");
  });

  it("names a thread config change, its setting and a plain value, and a call that failed", async () => {
    const dir = stateDir();
    const log = new AuditLog(dir);
    const link = { call: async (op: string) => { if (op === "thread_send") throw new Error("pipe closed"); return { kind: "ok" }; } } as unknown as Link;
    const audited = auditedLink(link, log, phoneActor);
    await audited.call("thread_config_set", { thread: "t-1", config_id: "auto_approve", value: true });
    await audited.call("thread_config_set", { thread: "t-1", config_id: "sandbox_mode", value: "danger-full-access" });
    await audited.call("thread_config_set", { thread: "t-1", config_id: "note", value: "a long free text that is not a plain name" });
    for (const [config, value] of [["api_key", "ghp_abcdef1234567890abcdef1234567890abcd"], ["aws_secret", "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY"], ["password", "hunter2"]] as const) {
      await audited.call("thread_config_set", { thread: "t-1", config_id: config, value });
    }
    await audited.call("thread_config_set", { thread: "t-1", config_id: "ghp_abcdef1234567890abcdef1234567890abcd", value: null });
    await audited.call("request_answer", { thread: "t-1", option_id: "allow_always", comment: "my secret reason" });
    await audited.call("request_answer", { thread: "t-1", option_id: "ghp_abcdef1234567890abcdef1234567890abcd" });
    await expect(audited.call("thread_send", { thread: "t-1", prompt: "secret plan" })).rejects.toThrow("pipe closed");
    expect(lines(dir).map(({ what, target, outcome }) => ({ what, target, outcome }))).toEqual([
      { what: "fap thread_config_set", target: { thread: "t-1", config: "auto_approve", value: "true" }, outcome: "ok" },
      { what: "fap thread_config_set", target: { thread: "t-1", config: "sandbox_mode", value: "danger-full-access" }, outcome: "ok" },
      { what: "fap thread_config_set", target: { thread: "t-1", config: "note", value: "[redacted]" }, outcome: "ok" },
      { what: "fap thread_config_set", target: { thread: "t-1", config: "api_key", value: "[redacted]" }, outcome: "ok" },
      { what: "fap thread_config_set", target: { thread: "t-1", config: "aws_secret", value: "[redacted]" }, outcome: "ok" },
      { what: "fap thread_config_set", target: { thread: "t-1", config: "password", value: "[redacted]" }, outcome: "ok" },
      { what: "fap thread_config_set", target: { thread: "t-1", config: "[redacted]", value: "null" }, outcome: "ok" },
      { what: "fap request_answer", target: { thread: "t-1", option: "allow_always" }, outcome: "ok" },
      { what: "fap request_answer", target: { thread: "t-1", option: "[redacted]" }, outcome: "ok" },
      { what: "fap thread_send", target: { thread: "t-1" }, outcome: "failed" },
    ]);
    const raw = readFileSync(join(dir, AUDIT_FILE), "utf8");
    for (const secret of ["secret plan", "ghp_", "wJalrXUtnFEMI", "hunter2", "secret reason"]) expect(raw).not.toContain(secret);
  });
});
