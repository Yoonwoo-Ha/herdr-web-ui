import { afterAll, beforeAll, describe, expect, it, spyOn } from "bun:test";
import { linkSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import * as herdr from "../herdr/client.ts";
import { errorResponse } from "../herdr/worded-errors.ts";
import { forwardMachineRequest } from "../services/machines/machine-proxy.ts";
import { createServer } from "../index.ts";

describe("shared file routes hardening (#6520)", () => {
  let root: string;
  let stateDir: string;
  let workspaceDir: string;
  let outsideDir: string;
  let gitWorkspaceDir: string;
  let server: ReturnType<typeof createServer>;
  const url = (path: string) => `http://127.0.0.1:${server.port}${path}`;
  const q = (value: string) => encodeURIComponent(value);

  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), "ovis-fs-hardening-"));
    stateDir = join(root, "state");
    workspaceDir = join(root, "workspace");
    outsideDir = join(root, "outside");
    gitWorkspaceDir = join(root, "repo", ".git");
    mkdirSync(join(stateDir, "nested"), { recursive: true });
    mkdirSync(join(workspaceDir, "sub"), { recursive: true });
    mkdirSync(outsideDir, { recursive: true });
    mkdirSync(gitWorkspaceDir, { recursive: true });

    writeFileSync(join(stateDir, "secret.txt"), "STATE-SECRET");
    writeFileSync(join(stateDir, "nested", "token.txt"), "NESTED-STATE-SECRET");
    writeFileSync(join(outsideDir, "outside.txt"), "OUTSIDE-SECRET");
    writeFileSync(join(workspaceDir, "hello.txt"), "WORKSPACE-OK");
    writeFileSync(join(workspaceDir, ".env"), "API_KEY=secret");
    writeFileSync(join(gitWorkspaceDir, "config"), "[core]\n\trepositoryformatversion = 0\n");

    server = createServer({
      port: 0,
      hostname: "127.0.0.1",
      stateDir,
      token: "",
      tailscaleOwner: null,
      machines: false,
      sidecar: false,
    });
  });

  afterAll(async () => {
    await server.stop();
    rmSync(root, { recursive: true, force: true });
  });

  const assertNoAbsolutePath = (text: string) => {
    expect(text).not.toContain(root);
    expect(text).not.toContain(stateDir);
    expect(text).not.toMatch(/(?:^|[\s"':(])\/(?:tmp|private|home|Users|var|etc|run)\//);
    expect(text).not.toMatch(/[A-Za-z]:\\/);
  };

  it("refuses protected Ovis state folder and subfolders on /api/fs/stat, /api/fs/file, and /api/workspace/directories", async () => {
    for (const target of [join(stateDir, "secret.txt"), join(stateDir, "nested", "token.txt")]) {
      const statRes = await fetch(url(`/api/fs/stat?path=${q(target)}`));
      expect(statRes.status).toBe(403);
      assertNoAbsolutePath(await statRes.text());

      const fileRes = await fetch(url(`/api/fs/file?path=${q(target)}`));
      expect(fileRes.status).toBe(403);
      const body = await fileRes.text();
      expect(body).not.toContain("STATE-SECRET");
      assertNoAbsolutePath(body);
    }

    for (const dirTarget of [stateDir, join(stateDir, "nested")]) {
      const dirRes = await fetch(url(`/api/workspace/directories?path=${q(dirTarget)}&files=1`));
      expect(dirRes.status).toBe(403);
      assertNoAbsolutePath(await dirRes.text());
    }
  });

  it("refuses symlinks at leaf and intermediate segments inside a workspace and on directory listing", async () => {
    const leafLink = join(workspaceDir, "link-secret.txt");
    const dirLink = join(workspaceDir, "link-dir");
    symlinkSync(join(outsideDir, "outside.txt"), leafLink);
    symlinkSync(outsideDir, dirLink);

    const get = spyOn(herdr, "paneGet").mockImplementation(async (paneId) => ({
      pane_id: paneId,
      workspace_id: "w1",
      tab_id: "w1:t1",
      cwd: workspaceDir,
      agent_status: "idle",
    }) as unknown as Awaited<ReturnType<typeof herdr.paneGet>>);

    try {
      for (const rel of ["link-secret.txt", "link-dir/outside.txt", "../outside/outside.txt"]) {
        const res = await fetch(url(`/api/fs/file?pane_id=w1:p1&path=${q(rel)}`));
        expect(res.status).toBe(403);
        const text = await res.text();
        expect(text).not.toContain("OUTSIDE-SECRET");
        assertNoAbsolutePath(text);
      }

      const dirRes = await fetch(url(`/api/workspace/directories?pane_id=w1:p1&path=link-dir`));
      expect(dirRes.status).toBe(403);
      assertNoAbsolutePath(await dirRes.text());
    } finally {
      get.mockRestore();
    }
  });

  it("refuses hardlinks (link count > 1) to a protected file", async () => {
    const hardlink = join(workspaceDir, "hardlinked-secret.txt");
    linkSync(join(stateDir, "secret.txt"), hardlink);

    const get = spyOn(herdr, "paneGet").mockImplementation(async (paneId) => ({
      pane_id: paneId,
      workspace_id: "w1",
      tab_id: "w1:t1",
      cwd: workspaceDir,
      agent_status: "idle",
    }) as unknown as Awaited<ReturnType<typeof herdr.paneGet>>);

    try {
      const res = await fetch(url(`/api/fs/file?pane_id=w1:p1&path=hardlinked-secret.txt`));
      expect(res.status).toBe(403);
      const text = await res.text();
      expect(text).not.toContain("STATE-SECRET");
      assertNoAbsolutePath(text);

      const absRes = await fetch(url(`/api/fs/file?path=${q(hardlink)}`));
      expect(absRes.status).toBe(403);
      assertNoAbsolutePath(await absRes.text());
    } finally {
      get.mockRestore();
    }
  });

  it("refuses a workspace root that is itself a protected folder, its ancestor, or inside it", async () => {
    const get = spyOn(herdr, "paneGet");
    try {
      for (const [label, cwd, rel] of [
        ["stateDir", stateDir, "secret.txt"],
        ["inside stateDir", join(stateDir, "nested"), "token.txt"],
        ["ancestor of stateDir", root, "workspace/hello.txt"],
      ] as const) {
        get.mockImplementation(async (paneId) => ({
          pane_id: paneId,
          workspace_id: "w1",
          tab_id: "w1:t1",
          cwd,
          agent_status: "idle",
        }) as unknown as Awaited<ReturnType<typeof herdr.paneGet>>);

        const res = await fetch(url(`/api/fs/file?pane_id=w1:p1&path=${q(rel)}`));
        expect([label, res.status]).toEqual([label, 403]);
        assertNoAbsolutePath(await res.text());
      }
    } finally {
      get.mockRestore();
    }
  });

  it("refuses config directly under a workspace root that is itself .git", async () => {
    const get = spyOn(herdr, "paneGet").mockImplementation(async (paneId) => ({
      pane_id: paneId,
      workspace_id: "w1",
      tab_id: "w1:t1",
      cwd: gitWorkspaceDir,
      agent_status: "idle",
    }) as unknown as Awaited<ReturnType<typeof herdr.paneGet>>);

    try {
      const res = await fetch(url(`/api/fs/file?pane_id=w1:p1&path=config`));
      expect(res.status).toBe(403);
      const text = await res.text();
      expect(text).not.toContain("repositoryformatversion");
      assertNoAbsolutePath(text);
    } finally {
      get.mockRestore();
    }
  });

  it.skipIf(process.platform === "win32")("refuses a FIFO leaf without blocking", async () => {
    const fifo = join(workspaceDir, "pipe.fifo");
    expect(Bun.spawnSync(["mkfifo", fifo]).exitCode).toBe(0);

    const started = performance.now();
    const res = await fetch(url(`/api/fs/file?path=${q(fifo)}`));
    expect(performance.now() - started).toBeLessThan(2_000);
    expect(res.status).toBe(403);
    assertNoAbsolutePath(await res.text());

    const statRes = await fetch(url(`/api/fs/stat?path=${q(fifo)}`));
    expect(statRes.status).toBe(403);
    assertNoAbsolutePath(await statRes.text());
  });

  it("never carries an absolute path in legacy herdr socket connection errors", async () => {
    const missingSocket = join(root, "private-home", ".config", "herdr", "herdr.sock");
    let caught: unknown;
    try {
      await herdr.herdrRpc("ping", {}, missingSocket, 1000);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeDefined();
    const response = errorResponse(caught);
    expect(response.status).toBe(502);
    const body = await response.text();
    expect(body).not.toContain(missingSocket);
    expect(body).not.toContain(root);
    assertNoAbsolutePath(body);

    // Forwarded PC-to-PC error answers also scrub legacy herdr socket paths (even from an older peer).
    const peer = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () =>
        Response.json(
          { error: { code: "connect_failed", message: `cannot reach herdr at ${missingSocket}: ENOENT` } },
          { status: 502 },
        ),
    });
    try {
      const forwarded = await forwardMachineRequest(
        {
          endpoint: () => ({ url: `http://127.0.0.1:${peer.port}`, token: "t" }),
          retryNow: () => {},
          trackTerminal: () => () => {},
          refreshAfterMove: () => () => {},
          moveOfferSoon: () => {},
          list: () => [],
        },
        {
          request: new Request("http://127.0.0.1/api/machines/pc1/fs/file?path=notes.txt"),
          url: new URL("http://127.0.0.1/api/machines/pc1/fs/file?path=notes.txt"),
          path: "fs/file",
          id: "pc1",
          kind: "api",
          readOnly: false,
          owner: true,
          herdrSidebar: undefined,
        },
      );
      expect(forwarded.status).toBe(502);
      const forwardedText = await forwarded.text();
      expect(forwardedText).not.toContain(missingSocket);
      expect(forwardedText).not.toContain(root);
      assertNoAbsolutePath(forwardedText);
    } finally {
      await peer.stop(true);
    }
  });
});
