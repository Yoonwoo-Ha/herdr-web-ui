import { afterAll, expect, it } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GITHUB_SIGN_IN_COMMAND, type GitHubCliStatus, type GitHubSignInStarted } from "../../../packages/protocol/pull-request.ts";
import { privateTestHerdr } from "../../../scripts/test-herdr.ts";
import { paneRead, sessionSnapshot } from "../herdr/client.ts";
import { createServer } from "../index.ts";

const SECRET = "test-github-sign-in-secret";
const TEST_MS = 90_000;
const root = realpathSync(mkdtempSync(join(tmpdir(), "ghs-")));
const bin = join(root, "bin");
mkdirSync(bin);
// a gh signed in to nothing: what the sign-in tab runs prints its arguments instead of starting GitHub's flow
writeFileSync(join(bin, "gh"), `#!/bin/sh
if [ "$1" = "auth" ] && [ "$2" = "status" ]; then echo "You are not logged into any GitHub hosts. To log in, run: gh auth login" >&2; exit 1; fi
echo "stand-in gh ran: $*"
`);
chmodSync(join(bin, "gh"), 0o755);
const entered = { socket: process.env["HERDR_SOCKET"], path: process.env["PATH"] };
let herdr: Awaited<ReturnType<typeof privateTestHerdr>> | null = null;
let server: ReturnType<typeof createServer> | null = null;

afterAll(async () => {
  await server?.stop();
  await herdr?.stop();
  if (entered.socket === undefined) delete process.env["HERDR_SOCKET"]; else process.env["HERDR_SOCKET"] = entered.socket;
  process.env["PATH"] = entered.path;
  rmSync(root, { recursive: true, force: true });
}, TEST_MS);

const api = async <T>(path: string, init: RequestInit = {}): Promise<{ status: number; body: T }> => {
  const response = await fetch(`http://127.0.0.1:${server!.port}${path}`, { ...init, headers: { authorization: `Bearer ${SECRET}`, "content-type": "application/json", "x-herdr-machine": "1" } });
  return { status: response.status, body: await response.json() as T };
};

it.skipIf(process.platform === "win32")("opens a tab that runs gh auth login in its shell, for the person to answer there", async () => {
  process.env["PATH"] = `${bin}:${entered.path ?? ""}`;
  herdr = await privateTestHerdr(join(root, "h"));
  process.env["HERDR_SOCKET"] = herdr.socket;
  server = createServer({ port: 0, hostname: "127.0.0.1", token: SECRET, stateDir: join(root, "state") });

  expect((await api<GitHubCliStatus>("/api/workspace/github/status")).body).toEqual({ gh: "found", accounts: [] });
  const started = await api<GitHubSignInStarted>("/api/workspace/github/sign-in", { method: "POST", body: "{}" });
  expect(started.status).toBe(200);
  expect(started.body).toEqual({ pane_id: expect.any(String), workspace_id: expect.any(String) });

  const snapshot = await sessionSnapshot(herdr.socket);
  expect(snapshot.workspaces.find((workspace) => workspace.workspace_id === started.body.workspace_id)?.label).toBe("GitHub sign-in");
  let text = "";
  const deadline = Date.now() + 30_000;
  const socket = herdr.socket;
  const read = async () => { text = (await paneRead({ paneId: started.body.pane_id, source: "recent", lines: 50 }, socket)).text; return text.includes("stand-in gh ran:"); };
  while (!(await read()) && Date.now() < deadline) await Bun.sleep(25);
  expect(text).toContain(GITHUB_SIGN_IN_COMMAND);
  expect(text).toContain("stand-in gh ran: auth login --hostname github.com --git-protocol https --web");
}, TEST_MS);
