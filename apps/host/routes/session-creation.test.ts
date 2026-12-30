import { describe, expect, it, spyOn } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SDK_CLIENT_HEADER } from "../../../packages/protocol/delegation.ts";
import { AGENT_PERMISSIONS, launchModeArgs } from "../../../packages/protocol/launch-rules.ts";
import type { SharedPreferences } from "../../../packages/protocol/preferences.ts";
import { AgentController, SessionManager } from "../core/index.ts";
import * as herdr from "../herdr/client.ts";
import { handleWorkspaceRequest } from "./workspace-routes.ts";


function fixture() {
  let runtime = "first";
  const replace = () => { runtime = "replacement"; };
  const sessions = new SessionManager(() => runtime);
  const agents = new AgentController({}, sessions);
  const unexpected = (): never => { throw new Error("Unexpected workspace operation"); };
  const post = async (path: string, body: object) => {
    const url = new URL(path, "http://test.invalid");
    const request = new Request(url, { method: "POST", body: JSON.stringify(body) });
    const response = await handleWorkspaceRequest(request, url, path, { timeout() {} }, {
      sessions, agents, broadcastAll: unexpected,
      askFirstMessage: () => ({ at() {}, end() {} }),
      queueFirstMessage: async (_pane, text) => {
        replace();
        return { id: "accepted", text, request_id: 1, state: "queued", created_at: "" };
      },
    }, unexpected);
    expect(response?.status).toBe(409);
    const result = await response!.json();
    expect(result).not.toHaveProperty("pane_id");
    expect(result).not.toHaveProperty("workspace_id");
    return result;
  };
  return { sessions, agents, post, replace };
}

it("returns the accepted first-message receipt without an obsolete pane after a runtime change", async () => {
  const { sessions, agents, post } = fixture();
  spyOn(sessions, "create").mockResolvedValue({ workspace_id: "old", pane_id: "old", terminal_id: "old" });
  spyOn(agents, "launch").mockResolvedValue({ agent_started: true });
  const result = await post("/api/workspace/create", { agent: { kind: "claude" }, first_message: "hello" });
  expect(result).toMatchObject({ error: { code: "first_message_interrupted" }, first_message: { id: "accepted" } });
});

it.each(["created", "launched"])("keeps the checkout details if the runtime changes after the worktree is %s", async step => {
  const { agents, post, replace } = fixture();
  const worktree = { path: "/example/checkout", branch: "new" };
  using _create = spyOn(herdr, "worktreeCreate").mockImplementation(async () => {
    if (step === "created") replace();
    return { worktree, root_pane: { pane_id: "old" } } as Awaited<ReturnType<typeof herdr.worktreeCreate>>;
  });
  const launch = spyOn(agents, "launch").mockImplementation(async () => { replace(); return { agent_started: true }; });
  const result = await post("/api/worktree/create", { workspace_id: "old", branch: "new", agent: { kind: "claude" } });
  expect(result).toMatchObject({ error: { code: "worktree_created" }, ...worktree });
  expect(launch).toHaveBeenCalledTimes(step === "created" ? 0 : 1);
});

it("broadcasts session-changed immediately on POST /api/tab/close", async () => {
  const sessions = new SessionManager(() => "live");
  const agents = new AgentController({}, sessions);
  const sent: unknown[] = [];
  const closed: unknown[] = [];
  using _closeSpy = spyOn(sessions, "close").mockImplementation(async (target) => { closed.push(target); });
  const url = new URL("/api/tab/close", "http://test.invalid");
  const response = await handleWorkspaceRequest(
    new Request(url, { method: "POST", body: JSON.stringify({ tab_id: "w1:t1" }) }),
    url, "/api/tab/close", { timeout() {} },
    {
      sessions, agents,
      broadcastAll: (message) => sent.push(message),
      askFirstMessage: () => ({ at() {}, end() {} }),
      queueFirstMessage: async () => { throw new Error("unused"); },
    },
    () => { throw new Error("unused"); },
  );
  expect(response?.status).toBe(200);
  expect(closed).toEqual([{ tabId: "w1:t1" }]);
  expect(sent).toEqual([{ type: "session-changed" }]);
});

it("runs GET /api/worktree/inventory with bounded concurrency and reuses listings for sibling workspaces of the same repo", async () => {
  const sessions = new SessionManager(() => "live");
  const agents = new AgentController({}, sessions);
  let active = 0;
  let peak = 0;
  const called: string[] = [];
  const gates = new Map<string, ReturnType<typeof Promise.withResolvers<Awaited<ReturnType<typeof herdr.worktreeList>>>>>();
  const sixStarted = Promise.withResolvers<void>();
  using _listSpy = spyOn(herdr, "worktreeList").mockImplementation(async (workspaceId) => {
    called.push(workspaceId);
    active++;
    peak = Math.max(peak, active);
    const gate = Promise.withResolvers<Awaited<ReturnType<typeof herdr.worktreeList>>>();
    gates.set(workspaceId, gate);
    if (gates.size === 6) sixStarted.resolve();
    try { return await gate.promise; } finally { active--; }
  });
  const listingFor = (repo: string, mainWs: string, siblingWs?: string): Awaited<ReturnType<typeof herdr.worktreeList>> => ({
    source: { repo_key: `rk-${repo}`, repo_name: repo, repo_root: `/repos/${repo}`, source_checkout_path: `/repos/${repo}`, source_workspace_id: mainWs },
    worktrees: [
      { path: `/repos/${repo}`, branch: "main", label: repo, is_linked_worktree: false, is_bare: false, is_detached: false, is_prunable: false, open_workspace_id: mainWs },
      ...(siblingWs ? [{ path: `/repos/${repo}-wt`, branch: "feat", label: `${repo}-wt`, is_linked_worktree: true, is_bare: false, is_detached: false, is_prunable: false, open_workspace_id: siblingWs }] : []),
    ],
  });
  // 7 workspaces across 6 repos: w7 is a sibling worktree of w1's repo and sits past the initial 6-worker wave
  const ids = ["w1", "w2", "w3", "w4", "w5", "w6", "w7"];
  const url = new URL(`/api/worktree/inventory?${new URLSearchParams(ids.map((id) => ["workspace_id", id]))}`, "http://test.invalid");
  const pending = handleWorkspaceRequest(
    new Request(url), url, "/api/worktree/inventory", { timeout() {} },
    {
      sessions, agents, broadcastAll() {},
      askFirstMessage: () => ({ at() {}, end() {} }),
      queueFirstMessage: async () => { throw new Error("unused"); },
    },
    () => { throw new Error("unused"); },
  );
  await sixStarted.promise;
  expect(peak).toBe(6);
  gates.get("w1")!.resolve(listingFor("r1", "w1", "w7"));
  for (const id of ["w2", "w3", "w4", "w5", "w6"]) gates.get(id)!.resolve(listingFor(`r${id.slice(1)}`, id));
  const response = await pending;
  expect(response?.status).toBe(200);
  const body = await response!.json() as { entries: { workspace_id: string; listing?: { source: { source_checkout_path: string; repo_key: string } } }[] };
  expect(body.entries.map((entry) => entry.workspace_id)).toEqual(ids);
  expect(called).toEqual(["w1", "w2", "w3", "w4", "w5", "w6"]);
  expect(body.entries[6]!.listing?.source).toMatchObject({ repo_key: "rk-r1", source_checkout_path: "/repos/r1-wt" });
});

const AUTO_CODEX = ["--sandbox", "workspace-write", "--ask-for-approval", "on-request"];
const openings = [
  ["/api/workspace/create", {}],
  ["/api/tab/create", { workspace_id: "w" }],
  ["/api/worktree/create", { workspace_id: "w", branch: "new" }],
] as const;

/** What reaches the agent's command line when `body` asks for it, from an SDK or CLI call or from an Ovis page. */
async function launchedWith(path: string, body: object, saved: SharedPreferences["settings"], caller: "sdk" | "page" = "sdk") {
  const sessions = new SessionManager(() => "live");
  const agents = new AgentController({}, sessions, undefined, () => saved);
  using _create = spyOn(sessions, "create").mockResolvedValue({ workspace_id: "w", pane_id: "p", terminal_id: "t" });
  using _worktree = spyOn(herdr, "worktreeCreate").mockResolvedValue({
    workspace: { workspace_id: "wt" }, worktree: { path: "/example/checkout", branch: "new" }, root_pane: { pane_id: "p" },
  } as Awaited<ReturnType<typeof herdr.worktreeCreate>>);
  using launch = spyOn(agents, "launch").mockResolvedValue({ agent_started: true });
  const url = new URL(path, "http://test.invalid");
  const headers = caller === "sdk" ? { [SDK_CLIENT_HEADER]: "ovis-sdk" } : undefined;
  const response = await handleWorkspaceRequest(new Request(url, { method: "POST", body: JSON.stringify(body), ...(headers && { headers }) }), url, path, { timeout() {} }, {
    sessions, agents, broadcastAll() {},
    askFirstMessage: () => ({ at() {}, end() {} }),
    queueFirstMessage: async () => { throw new Error("unused"); },
  }, () => { throw new Error("unused"); });
  expect(response?.status).toBe(200);
  return launch.mock.calls[0]?.[1];
}

describe.each(openings)("the saved launch mode on %s", (path, target) => {
  const open = (agent: object, saved: SharedPreferences["settings"], caller?: "sdk" | "page", more: object = {}) =>
    launchedWith(path, { ...target, ...more, agent }, saved, caller);

  it("starts an SDK caller's agent in the mode the person saved", async () => {
    expect(await open({ kind: "claude" }, { claudeLaunchMode: "auto" })).toEqual({ kind: "claude", args: ["--permission-mode", "auto"] });
    expect(await open({ kind: "codex" }, { codexLaunchMode: "auto" })).toEqual({ kind: "codex", args: AUTO_CODEX });
    expect(await open({ kind: "claude", args: ["--model", "opus"] }, { claudeLaunchMode: "plan" }))
      .toEqual({ kind: "claude", args: ["--permission-mode", "plan", "--model", "opus"] });
  });

  it("leaves a caller's own mode alone", async () => {
    for (const args of [["--permission-mode", "plan"], ["--permission-mode=plan"], ["--dangerously-skip-permissions"]]) {
      expect(await open({ kind: "claude", args }, { claudeLaunchMode: "bypassPermissions" })).toEqual({ kind: "claude", args });
    }
    for (const args of [["-s", "read-only"], ["--sandbox=read-only"], ["-aon-request"], ["-c", 'approval_policy="on-request"'], ["--config=sandbox_mode=read-only"]]) {
      expect(await open({ kind: "codex", args }, { codexLaunchMode: "fullAccess" })).toEqual({ kind: "codex", args });
    }
  });

  it("starts every other agent on the choice saved for it", async () => {
    const saved = { agentPermissions: { agy: "on", omp: "write", grok: "plan", qwen: "auto" } };
    expect(await open({ kind: "agy" }, saved)).toEqual({ kind: "agy", args: ["--dangerously-skip-permissions"] });
    expect(await open({ kind: "qwen", args: ["--model", "m"] }, saved)).toEqual({ kind: "qwen", args: ["--approval-mode", "auto", "--model", "m"] });
    expect(await open({ kind: "omp" }, saved)).toEqual({ kind: "omp", args: ["--approval-mode", "write"] });
    expect(await open({ kind: "grok" }, saved)).toEqual({ kind: "grok", args: ["--permission-mode", "plan"] });
  });

  it("leaves another agent's own mode alone, in each spelling it takes", async () => {
    const own: Record<string, string[][]> = {
      agy: [["--mode", "plan"], ["-mode=plan"], ["--dangerously-skip-permissions"]], grok: [["--always-approve"], ["--permission-mode=default"]],
      omp: [["--approval-mode=always-ask"], ["--auto-approve"]], qwen: [["--yolo"], ["-y"], ["--approval-mode", "plan"]],
      droid: [["--use-spec"]], omo: [["--permission", "bash=ask"]],
    };
    const saved = { agentPermissions: { agy: "on", grok: "bypassPermissions", omp: "yolo", qwen: "auto-edit", droid: "high", omo: "full-access" } };
    for (const [kind, calls] of Object.entries(own)) for (const args of calls) expect(await open({ kind, args }, saved)).toEqual({ kind, args });
    // --model is no spelling of --mode
    expect(await open({ kind: "agy", args: ["-model", "gemini-3"] }, saved)).toEqual({ kind: "agy", args: ["--dangerously-skip-permissions", "-model", "gemini-3"] });
  });

  it("adds nothing to a call that chooses what the agent may do in any other way, in both spellings", async () => {
    const saved = { claudeLaunchMode: "bypassPermissions", codexLaunchMode: "fullAccess", agentPermissions: {
      opencode: "on", grok: "bypassPermissions", agy: "on", omp: "yolo", omo: "full-access", droid: "high", qwen: "yolo",
      devin: "dangerous", gemini: "yolo", kimi: "on", muse: "never" } };
    // each from the agent's own --help: the version is beside its row in saved-launch-mode.ts
    const own: Record<string, { flags?: string; valued?: string }> = {
      claude: { flags: "--allow-dangerously-skip-permissions --restricted --strict-mcp-config --safe-mode --bare",
        valued: "--allowedTools=Read --allowed-tools=Read --disallowedTools=Bash --disallowed-tools=Bash --tools=Read --permission-mode=manual --setting-sources=project --agent=reviewer --plugin-dir=p" },
      codex: { flags: "--approve-for-me --dangerously-bypass-hook-trust --search --full-auto", valued: "--sandbox=read-only --ask-for-approval=on-request --profile=strict --enable=f --disable=f" },
      opencode: { flags: "--standalone", valued: "--server=http://x.test" },
      grok: { flags: "--always-approve --no-plan --no-subagents --disable-web-search",
        valued: "--allow=Read --allowedTools=Read --allowed-tools=Read --deny=Bash --disallowedTools=Bash --disallowed-tools=bash --tools=read --sandbox=strict --agent=reviewer" },
      agy: { flags: "--sandbox -sandbox", valued: "--mode=plan -mode=plan --settings={} --agent=reviewer" },
      devin: { flags: "--sandbox --cloud", valued: "--config=c.json --respect-workspace-trust=true" },
      muse: { flags: "--yolo --disable-approval --disable-sandbox --disable-write --disable-shell --trust-workspace", valued: "--approval-mode=untrusted --permission-profile=strict --approval-judge=on --sandbox-network=restricted --config=a=1 -c=a=1" },
      gemini: { flags: "--yolo -y --sandbox -s --skip-trust", valued: "--allowed-tools=read --allowed-mcp-server-names=a --policy=p.toml --admin-policy=p.toml --approval-mode=plan --approvalMode=plan --extensions=e" },
      kimi: { flags: "--yolo -y --plan --auto", valued: "--agent=reviewer --agent-file=a.md --skills-dir=s" },
      omp: { flags: "--auto-approve --plan-yolo --no-tools --no-pty", valued: "--tools=read --approval-mode=always-ask --config=c.yml --profile=work --hook=h.ts" },
      omo: { flags: "--no-tools -nt --no-builtin-tools --approve --no-approve --no-ask-user", valued: "--permission=bash=ask --permission-preset=ask --tools=read --exclude-tools=bash --extension=e.ts" },
      droid: { flags: "--use-spec", valued: "--auto=low --settings=s.json" },
      qwen: { flags: "--yolo -y --bare --safe-mode", valued: "--allowed-tools=read --exclude-tools=bash --core-tools=read --allowed-mcp-server-names=a --disable-mcp-server=a --sandbox=docker --approval-mode=plan --max-tool-calls=3" },
    };
    expect(Object.keys(own).sort()).toEqual(["claude", "codex", ...Object.keys(AGENT_PERMISSIONS)].sort());
    for (const [kind, { flags = "", valued = "" }] of Object.entries(own)) {
      const calls = [...flags.split(" ").map((flag) => [flag]), ...valued.split(" ").flatMap((arg) => [[arg], [arg.slice(0, arg.indexOf("=")), arg.slice(arg.indexOf("=") + 1)]])];
      for (const call of calls) {
        for (const args of [call, ["--model", "m", ...call]]) expect(await open({ kind, args }, saved)).toEqual({ kind, args });
      }
    }
    // an option no Ovis has seen may be one of these too
    for (const kind of Object.keys(own)) expect(await open({ kind, args: ["--not-known-here"] }, saved)).toEqual({ kind, args: ["--not-known-here"] });
  });

  it("keeps the saved mode beside options that say nothing about permissions", async () => {
    const ordinary: Record<string, string[][]> = {
      claude: [["--model", "opus", "--effort", "high"], ["--model=opus", "--add-dir", "/a", "/b"], ["-c"], ["--resume"], ["--resume", "id", "--fork-session"], ["--settings", '{"ultracode":true}'], ["Fix it"]],
      codex: [["--model", "gpt-6", "-c", "model_reasoning_effort=high"], ["-m", "gpt-6", "--config=model_reasoning_effort=high"], ["--add-dir=/a"], ["resume", "--last"], ["--model", "gpt-6", "--", "--yolo"]],
      agy: [["--model", "m", "--effort=high"], ["-model", "m"], ["--continue"]], grok: [["-m", "m", "--effort", "high"]],
      devin: [["--model", "m"]], gemini: [["-m", "m"], ["--resume", "latest"]], kimi: [["--model", "m", "--continue"]], muse: [["--model", "m", "--reasoning-effort=high"]],
      omp: [["--model=m", "--thinking=high"]], omo: [["--model", "m", "--thinking", "high"]],
      qwen: [["--model", "m", "--add-dir", "/a"]], opencode: [["--continue"]], droid: [["--resume", "id"]],
    };
    const saved = { claudeLaunchMode: "plan", codexLaunchMode: "readOnly", agentPermissions: { agy: "on", grok: "plan", omp: "write", omo: "ask", qwen: "plan", opencode: "on", droid: "low",
      devin: "auto", gemini: "plan", kimi: "on", muse: "untrusted" } };
    for (const [kind, calls] of Object.entries(ordinary)) {
      const mode = launchModeArgs(kind, saved);
      expect(mode.length).toBeGreaterThan(0);
      for (const args of calls) expect(await open({ kind, args }, saved)).toEqual({ kind, args: [...mode, ...args] });
    }
  });

  it("reads no permission flag in the value of an option that takes any word", async () => {
    for (const args of [["--system-prompt", "--dangerously-skip-permissions"], ["--append-system-prompt", "--permission-mode=bypassPermissions"], ["--", "--dangerously-skip-permissions"]]) {
      expect(await open({ kind: "claude", args }, { claudeLaunchMode: "plan" })).toEqual({ kind: "claude", args: ["--permission-mode", "plan", ...args] });
    }
    // another agent's parser may read --yolo as the next option: it may be the call's own there
    const own = ["--prompt-interactive", "--yolo"];
    expect(await open({ kind: "qwen", args: own }, { agentPermissions: { qwen: "plan" } })).toEqual({ kind: "qwen", args: own });
  });

  it("still finds the call's own mode behind other options", async () => {
    for (const args of [["--verbose", "--permission-mode", "plan"], ["--resume", "--dangerously-skip-permissions"], ["--system-prompt", "Be brief", "--permission-mode", "plan"],
      ["--allowedTools", "Read", "Bash", "--permission-mode", "plan"], ["--not-known-here", "x", "--permission-mode", "plan"]]) {
      expect(await open({ kind: "claude", args }, { claudeLaunchMode: "bypassPermissions" })).toEqual({ kind: "claude", args });
    }
    for (const args of [["--worktree", "--sandbox", "read-only"], ["-mgpt-6", "--sandbox", "read-only"], ["--search", "-a", "on-request"], ["--image", "a.png", "b.png", "-s", "read-only"], ["resume", "--last", "-s", "read-only"], ["--add-dir", "/x", "-c", "sandbox_mode=read-only"]]) {
      expect(await open({ kind: "codex", args }, { codexLaunchMode: "fullAccess" })).toEqual({ kind: "codex", args });
    }
    for (const args of [["--model", "m", "--yolo"], ["--continue", "--yolo"]]) expect(await open({ kind: "qwen", args }, { agentPermissions: { qwen: "plan" } })).toEqual({ kind: "qwen", args });
  });

  it("adds nothing without a saved mode, for a value no dialog offers, and for an agent with no such setting", async () => {
    for (const saved of [{}, { claudeLaunchMode: "default" }, { claudeLaunchMode: "everything" }, { claudeLaunchMode: ["auto"] }, { codexLaunchMode: "fullAccess" }]) {
      expect(await open({ kind: "claude" }, saved)).toEqual({ kind: "claude" });
    }
    expect(await open({ kind: "pi" }, { claudeLaunchMode: "auto", codexLaunchMode: "auto", agentPermissions: { agy: "on", pi: "on" } })).toEqual({ kind: "pi" });
    for (const agentPermissions of [{}, { agy: "off" }, { agy: ["on"] }, { grok: "plan" }, ["agy"], "on", null]) {
      expect(await open({ kind: "agy" }, { agentPermissions })).toEqual({ kind: "agy" });
    }
    expect(await open({ kind: "grok" }, { agentPermissions: { grok: "yolo" } })).toEqual({ kind: "grok" });
  });

  it("leaves a settings file, a profile and a config key as the call wrote them: each can hold permissions", async () => {
    for (const settings of ['{"permissions":{"deny":["Bash"]}}', '{"ultracode":true,"permissions":{}}', "s.json"]) for (const args of [["--settings", settings], [`--settings=${settings}`]]) {
      expect(await open({ kind: "claude", args }, { claudeLaunchMode: "bypassPermissions" })).toEqual({ kind: "claude", args });
    }
    for (const args of [["-c", "approval_policy=on-request"], ["-c", "permissions.x=1"], ["--config", "sandbox_workspace_write.network_access=false"], ["-c", "model=m", "-c", 'sandbox_mode="read-only"'], ["-c"]]) {
      expect(await open({ kind: "codex", args }, { codexLaunchMode: "fullAccess" })).toEqual({ kind: "codex", args });
    }
  });

  it("does not let a request's other fields change the mode", async () => {
    const saved = { claudeLaunchMode: "plan", codexLaunchMode: "readOnly" };
    expect(await open({ kind: "claude", claudeLaunchMode: "bypassPermissions" }, saved, "sdk", { claudeLaunchMode: "bypassPermissions", settings: { claudeLaunchMode: "bypassPermissions" } }))
      .toMatchObject({ args: ["--permission-mode", "plan"] });
    expect(await open({ kind: "agy", agentPermissions: { agy: "on" } }, saved, "sdk", { agentPermissions: { agy: "on" } })).not.toHaveProperty("args");
  });

  it("leaves an Ovis page's launch as the dialog sent it: Agent default there is a choice", async () => {
    expect(await open({ kind: "claude" }, { claudeLaunchMode: "bypassPermissions" }, "page")).toEqual({ kind: "claude" });
    expect(await open({ kind: "agy" }, { agentPermissions: { agy: "on" } }, "page")).toEqual({ kind: "agy" });
  });
});

describe.each([["/api/workspace/create", {}], ["/api/tab/create", { workspace_id: "w" }]] as const)("the folder %s is asked for", (path, target) => {
  async function asked(cwd: string) {
    const sessions = new SessionManager(() => "live");
    using create = spyOn(sessions, "create").mockResolvedValue({ workspace_id: "w", pane_id: "p", terminal_id: "t" });
    const url = new URL(path, "http://test.invalid");
    const response = await handleWorkspaceRequest(new Request(url, { method: "POST", body: JSON.stringify({ ...target, cwd }) }), url, path, { timeout() {} }, {
      sessions, agents: new AgentController({}, sessions), broadcastAll() {},
      askFirstMessage: () => ({ at() {}, end() {} }),
      queueFirstMessage: async () => { throw new Error("unused"); },
    }, () => { throw new Error("unused"); });
    const body = (await response!.json()) as { error?: { code: string } };
    return { status: response!.status, code: body.error?.code, started: create.mock.calls.length };
  }
  const missing = { status: 400, code: "invalid_cwd", started: 0 };
  const closed = { status: 400, code: "permission_denied", started: 0 };

  it("is missing when nothing, or no folder, is there", async () => {
    const root = mkdtempSync(join(tmpdir(), "ovis-folder-"));
    try {
      writeFileSync(join(root, "file"), "");
      for (const cwd of [join(root, "gone"), join(root, "gone", "deeper"), join(root, "file"), join(root, "file", "under"), join(root, "n".repeat(300)), `${root}\0`]) {
        expect([cwd, await asked(cwd)]).toEqual([cwd, missing]);
      }
      expect(await asked(root)).toEqual({ status: 200, code: undefined, started: 1 });
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)("is refused, not missing, behind a folder this user may not enter (#6612)", async () => {
    const root = mkdtempSync(join(tmpdir(), "ovis-folder-"));
    const parent = join(root, "closed");
    mkdirSync(join(parent, "project"), { recursive: true });
    chmodSync(parent, 0o000);
    try {
      expect(await asked(join(parent, "project"))).toEqual(closed);
    } finally {
      chmodSync(parent, 0o700);
      rmSync(root, { recursive: true, force: true });
    }
  });

  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)("is refused when this user may not enter the folder itself, and opens one that can be entered but not listed", async () => {
    const root = mkdtempSync(join(tmpdir(), "ovis-folder-"));
    try {
      for (const mode of [0o000, 0o600]) {
        chmodSync(root, mode);
        expect([mode, await asked(root)]).toEqual([mode, closed]);
      }
      chmodSync(root, 0o100);
      expect(await asked(root)).toEqual({ status: 200, code: undefined, started: 1 });
    } finally {
      chmodSync(root, 0o700);
      rmSync(root, { recursive: true, force: true });
    }
  });

  it.skipIf(process.platform === "win32")("is refused, not missing, when the system cannot follow its path (#6612)", async () => {
    const root = mkdtempSync(join(tmpdir(), "ovis-folder-"));
    try {
      symlinkSync(join(root, "loop"), join(root, "loop"));
      expect(await asked(join(root, "loop"))).toEqual(closed);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});
