import { expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  forgetGeminiPane,
  forgetGeminiState,
  geminiChatsDir,
  geminiProjectSlug,
  geminiResolveTranscript,
  geminiSessionFiles,
  geminiTranscriptPath,
  isGeminiProcess,
} from "./store.ts";

const tempDir = (prefix: string) => realpathSync(mkdtempSync(join(tmpdir(), prefix)));

it("identifies gemini CLI processes", () => {
  expect(isGeminiProcess(["gemini"])).toBe(true);
  expect(isGeminiProcess(["/usr/local/bin/gemini"])).toBe(true);
  expect(isGeminiProcess(["C:\\Users\\User\\AppData\\Roaming\\npm\\gemini.cmd"])).toBe(true);
  expect(isGeminiProcess(["node", "/home/user/.asdf/installs/nodejs/22.14.0/lib/node_modules/@google/gemini-cli/bundle/index.js"])).toBe(true);
  expect(isGeminiProcess(["bun", "gemini"])).toBe(true);

  expect(isGeminiProcess(["claude"])).toBe(false);
  expect(isGeminiProcess(["codex"])).toBe(false);
  expect(isGeminiProcess(["node", "server.js"])).toBe(false);
  expect(isGeminiProcess(["node", "/srv/gemini-cli-tests/server.js"])).toBe(false);
  expect(isGeminiProcess(["node", "/repo/node_modules/@google/gemini-cli/tools/other.js"])).toBe(false);
  expect(isGeminiProcess([])).toBe(false);
});

it("resolves project slug from projects.json with parent traversal", () => {
  const home = tempDir("gemini-test-home-");
  try {
    const projectsFile = join(home, "projects.json");
    const projectRoot = "/home/user/work/my-repo";
    writeFileSync(
      projectsFile,
      JSON.stringify({
        projects: {
          [projectRoot]: "my-repo-slug",
          "/home/user/other": "other-slug",
        },
      }),
    );

    // Exact match
    expect(geminiProjectSlug(projectRoot, home)).toBe("my-repo-slug");

    // Subdirectory traversal
    const subDir = join(projectRoot, "src", "components");
    expect(geminiProjectSlug(subDir, home)).toBe("my-repo-slug");

    // Unregistered directory
    expect(geminiProjectSlug("/home/user/unregistered", home)).toBe(null);

    // Missing projects.json
    expect(geminiProjectSlug(projectRoot, join(home, "nonexistent"))).toBe(null);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

it("scans and sorts gemini session files by mtime", () => {
  const dir = tempDir("gemini-chats-");
  try {
    const file1 = join(dir, "session-2026-12-09T10-00-aaaa1111.jsonl");
    const file2 = join(dir, "session-2026-12-09T11-00-bbbb2222.jsonl");
    const file3 = join(dir, "session-2026-12-09T12-00-cccc3333.jsonl");
    const unrelated = join(dir, "notes.txt");

    writeFileSync(file1, "{}\n");
    writeFileSync(file2, "{}\n");
    writeFileSync(file3, "{}\n");
    writeFileSync(unrelated, "hello\n");

    const t1 = new Date("2026-12-09T10:00:00Z");
    const t2 = new Date("2026-12-09T11:00:00Z");
    const t3 = new Date("2026-12-09T12:00:00Z");

    utimesSync(file1, t1, t1);
    utimesSync(file2, t2, t2);
    utimesSync(file3, t3, t3);

    const files = geminiSessionFiles(dir);
    expect(files.length).toBe(3);
    expect(files[0]!.path).toBe(file3);
    expect(files[1]!.path).toBe(file2);
    expect(files[2]!.path).toBe(file1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it("resolves transcript path and detects unwritten vs active sessions", async () => {
  const home = tempDir("gemini-transcript-home-");
  try {
    forgetGeminiState();
    const projectRoot = "/home/user/project";
    const slug = "test-project";
    writeFileSync(join(home, "projects.json"), JSON.stringify({ projects: { [projectRoot]: slug } }));

    const chatsDir = geminiChatsDir(slug, home);
    mkdirSync(chatsDir, { recursive: true });

    // Empty chats directory returns null
    const noSession = await geminiTranscriptPath("pane-1", projectRoot, { geminiHome: home });
    expect(noSession).toBe(null);

    // Unwritten session (header line only, no prompt)
    const headerOnly = join(chatsDir, "session-2026-12-09T13-00-11111111.jsonl");
    writeFileSync(
      headerOnly,
      JSON.stringify({ sessionId: "11111111-0000-0000-0000-000000000000", startTime: "2026-12-09T13:00:00.000Z" }) + "\n",
    );
    const t13 = new Date("2026-12-09T13:00:00Z");
    utimesSync(headerOnly, t13, t13);

    const unwritten = await geminiTranscriptPath("pane-1", projectRoot, { geminiHome: home });
    expect(unwritten).toEqual({
      unwritten: {
        id: "11111111-0000-0000-0000-000000000000",
        path: headerOnly,
      },
    });

    // Active session with user prompt
    const active = join(chatsDir, "session-2026-12-09T14-00-22222222.jsonl");
    writeFileSync(
      active,
      JSON.stringify({ sessionId: "22222222-0000-0000-0000-000000000000", startTime: "2026-12-09T14:00:00.000Z" }) + "\n" +
      JSON.stringify({ id: "msg-1", type: "user", content: [{ text: "Hello Gemini" }] }) + "\n",
    );
    const t14 = new Date("2026-12-09T14:00:00Z");
    utimesSync(active, t14, t14);

    const found = await geminiTranscriptPath("pane-1", projectRoot, { geminiHome: home });
    expect(found).toEqual({ path: active });

    // Sticky cache verification: pane-1 reuses active path even if a newer session appears
    const newer = join(chatsDir, "session-2026-12-09T15-00-33333333.jsonl");
    writeFileSync(
      newer,
      JSON.stringify({ sessionId: "33333333-0000-0000-0000-000000000000", startTime: "2026-12-09T15:00:00.000Z" }) + "\n" +
      JSON.stringify({ id: "msg-2", type: "user", content: [{ text: "Newer prompt" }] }) + "\n",
    );
    const t15 = new Date("2026-12-09T15:00:00Z");
    utimesSync(newer, t15, t15);

    const cached = await geminiTranscriptPath("pane-1", projectRoot, { geminiHome: home });
    expect(cached).toEqual({ path: active });

    // After forgetting pane-1, it picks up the newer session
    forgetGeminiPane("pane-1");
    const fresh = await geminiTranscriptPath("pane-1", projectRoot, { geminiHome: home });
    expect(fresh).toEqual({ path: newer });
  } finally {
    forgetGeminiState();
    rmSync(home, { recursive: true, force: true });
  }
});

it("resolves transcript directly from worktree cwd or resume selector in geminiResolveTranscript", async () => {
  const dir = tempDir("gemini-resolve-args-");
  const origHome = process.env.GEMINI_HOME;
  try {
    const home = join(dir, "home");
    process.env.GEMINI_HOME = home;

    const worktree = join(dir, "worktree-1");
    mkdirSync(worktree, { recursive: true });
    mkdirSync(join(home, "tmp", "worktree-slug", "chats"), { recursive: true });
    writeFileSync(join(home, "projects.json"), JSON.stringify({ projects: { [worktree]: "worktree-slug" } }));

    const wtSession = join(home, "tmp", "worktree-slug", "chats", "session-2026-12-11T12-00-wt.jsonl");
    writeFileSync(wtSession, JSON.stringify({ sessionId: "wt-uuid-12345678" }) + "\n" + JSON.stringify({ id: "u1", type: "user", content: [{ text: "worktree prompt" }] }) + "\n");

    // 1. Process cwd takes precedence over initial pane root
    const fromCwd = await geminiResolveTranscript("p-cwd", "/initial/pane/root", {
      foreground_processes: [
        { pid: process.pid, argv: ["gemini"], cwd: worktree },
      ],
    });
    expect(fromCwd).toEqual({ path: wtSession });

    // 2. Resume selector matching by ID
    const fromResume = await geminiTranscriptPath("p-resume", worktree, { geminiHome: home, sessionId: "wt-uuid-12345678" });
    expect(fromResume).toEqual({ path: wtSession });
  } finally {
    forgetGeminiState();
    if (origHome !== undefined) process.env.GEMINI_HOME = origHome;
    else delete process.env.GEMINI_HOME;
    rmSync(dir, { recursive: true, force: true });
  }
});

it("matches Gemini's resume index, latest and full IDs even when another chat was edited last", async () => {
  const home = tempDir("gemini-resume-");
  const previous = process.env.GEMINI_HOME;
  process.env.GEMINI_HOME = home;
  try {
    const cwd = join(home, "project");
    const dir = geminiChatsDir("project", home);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(home, "projects.json"), JSON.stringify({ projects: { [cwd]: "project" } }));
    const session = (hour: number, id: string, kind = "main", prompt = id) => {
      const startTime = `2026-12-09T0${hour}:00:00Z`;
      const path = join(dir, `session-${hour}-${id.slice(0, 8)}.jsonl`);
      writeFileSync(path, JSON.stringify({ sessionId: id, startTime, kind }) + "\n"
        + JSON.stringify({ id: "prompt", type: "user", content: [{ text: prompt }] }) + "\n");
      utimesSync(path, new Date(startTime), new Date(startTime));
      return path;
    };
    session(1, "bootstrap", "main", `<session_context>${"files".repeat(2000)}</session_context>`);
    session(2, "helper", "subagent");
    const first = session(3, "first");
    const id = "1abc1111-3333-4444-8888-123456789012";
    const second = session(4, id);
    const third = session(5, "third");
    const resume = (...args: string[]) => geminiResolveTranscript("resume", cwd, {
      foreground_processes: [{ argv: ["gemini", ...args], cwd }],
    });
    expect(await resume("--resume", "1")).toEqual({ path: first });
    expect(await resume("--resume", id)).toEqual({ path: second });
    expect(await resume("-r", "2")).toEqual({ path: second });
    expect(await resume("--resume=2")).toEqual({ path: second });
    utimesSync(first, new Date(), new Date());
    expect(await resume("--resume", "latest")).toEqual({ path: third });
    expect(await resume("-r")).toEqual({ path: third });
    // A later sibling can exist by the time Chat is opened for the first time.
    const atLaunch = { geminiHome: home, processStartTimeMs: Date.parse("2026-12-09T04:30:00Z") };
    expect(await geminiTranscriptPath("late-read", cwd, { ...atLaunch, sessionId: "latest" })).toEqual({ path: second });
    expect(await geminiTranscriptPath("late-index", cwd, { ...atLaunch, sessionId: "3" })).toBeNull();
    expect(await resume("--resume", "01")).toBeNull();
    expect(await resume("--resume", "2foo")).toBeNull();
    expect(await resume("--resume", "4")).toBeNull();
    expect(await resume("--resume", "unknown")).toBeNull();
    expect(await geminiResolveTranscript("shell", cwd, { foreground_processes: [{ argv: ["bash"] }] })).toBeNull();
  } finally {
    forgetGeminiState();
    if (previous === undefined) delete process.env.GEMINI_HOME;
    else process.env.GEMINI_HOME = previous;
    rmSync(home, { recursive: true, force: true });
  }
});

it("never binds a fresh Gemini pane to a previous or ambiguous project chat", async () => {
  const home = tempDir("gemini-start-");
  try {
    const cwd = join(home, "project");
    const dir = geminiChatsDir("project", home);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(home, "projects.json"), JSON.stringify({ projects: { [cwd]: "project" } }));
    const options = { geminiHome: home, processStartTimeMs: Date.parse("2026-12-10T01:00:00Z") };
    const session = (minute: number) => {
      const path = join(dir, `session-${minute}.jsonl`);
      const startTime = new Date(options.processStartTimeMs + minute * 60_000).toISOString();
      writeFileSync(path, JSON.stringify({ sessionId: String(minute), startTime }) + "\n"
        + JSON.stringify({ id: "prompt", type: "user", content: "hello" }) + "\n");
      return path;
    };
    session(-1);
    expect(await geminiTranscriptPath("fresh", cwd, options)).toBeNull();
    const own = session(1);
    expect(await geminiTranscriptPath("fresh", cwd, options)).toEqual({ path: own });
    expect(await geminiTranscriptPath("empty", cwd, { ...options, nextLaunch: async () => options.processStartTimeMs + 1000 })).toBeNull();
    const cleared = session(2);
    expect(await geminiTranscriptPath("other", cwd, options)).toBeNull();
    expect(await geminiTranscriptPath("fresh", cwd, options)).toEqual({ path: own });
    writeFileSync(join(home, "tmp", "project", "logs.json"), JSON.stringify([
      { sessionId: "1", type: "user", message: "/clear", timestamp: "2026-12-10T01:01:59Z" },
    ]));
    expect(await geminiTranscriptPath("fresh", cwd, options)).toEqual({ path: cleared });
  } finally {
    forgetGeminiState();
    rmSync(home, { recursive: true, force: true });
  }
});
