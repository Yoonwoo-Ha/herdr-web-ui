import { describe, expect, it } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, watch, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import type { CompletionTracker } from "./panes/completion.ts";
import type { PushService } from "./services/notify/push-payload.ts";
import type { BridgeDescriptor } from "./services/machines/bridge.ts";
import { MachineManager } from "./services/machines/machines.ts";
import type { SshConnection } from "./services/machines/ssh.ts";
import { tcpForward } from "./services/machines/machine-tunnel.fixture.ts";
import { provenTunnel } from "./services/machines/bridge-proof.ts";

/** ssh as the app's tunnel sees it, each forward carried byte for byte (ssh's local forward) and ended with the test */
function forwardingSsh(stops: (() => void)[]): SshConnection {
  return { whenClosed: (stop: () => void) => stops.push(stop), forward: async (remote: number) => {
    const forward = tcpForward(remote);
    stops.push(() => forward.stop());
    return { port: forward.port, listening: () => true, close: async () => { forward.stop(); } };
  } } as unknown as SshConnection;
}

/** a bridge as `ovis-server remote` starts it on a PC over SSH, in a fresh home, and the descriptor it registers */
async function remoteBridge(root: string, session: string, env: Record<string, string>, use: (descriptor: BridgeDescriptor) => Promise<void>): Promise<void> {
  const herdr = Bun.which("herdr");
  expect(herdr).not.toBeNull();
  const home = join(root, "home");
  const xdg = join(root, "xdg");
  // where a bridge registers: ~/.ovis/bridges, each folder the account's alone, as the bridge's own check requires
  const bridges = join(home, ".ovis", "bridges");
  mkdirSync(bridges, { recursive: true, mode: 0o700 });
  for (const folder of [home, join(home, ".ovis"), bridges]) chmodSync(folder, 0o700);
  const full = { PATH: "/usr/bin:/bin", HOME: home, XDG_CONFIG_HOME: xdg, XDG_STATE_HOME: join(root, "state"), HERDR_REMOTE_SESSION: session, HERDR_REMOTE_START_NEW: "1", OVIS_HERDR_BIN: herdr!, ...env };
  const socket = join(xdg, "herdr/sessions", session, "herdr.sock");
  const path = join(bridges, createHash("sha256").update(socket).digest("hex") + ".json");
  const watcher = watch(bridges);
  let child: ReturnType<typeof Bun.spawn> | undefined;
  try {
    const registered = new Promise<BridgeDescriptor>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("the bridge did not register within 60 s")), 60_000);
      const check = () => {
        if (!existsSync(path)) return;
        clearTimeout(timer);
        resolve(JSON.parse(readFileSync(path, "utf8")) as BridgeDescriptor);
      };
      watcher.on("change", check);
      child = Bun.spawn([process.execPath, join(import.meta.dir, "remote-entry.ts")], { env: full, stdin: "ignore", stdout: "inherit", stderr: "inherit" });
      void child.exited.then((code) => { clearTimeout(timer); reject(new Error(`the bridge exited with ${code} before it registered`)); });
      check();
    });
    await use(await registered);
  } finally {
    watcher.close();
    if (child) { child.kill(); await child.exited; }
    Bun.spawnSync([herdr!, "--session", session, "server", "stop"], { env: full });
  }
}

describe("remote entry shell agents", () => {
  it.skipIf(process.platform === "win32")("offers an agent installed only on the login shell's PATH", async () => {
    const root = mkdtempSync("/tmp/hre-");
    const login = join(root, "login bin");
    mkdirSync(login);
    writeFileSync(join(login, "gjc"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    const shell = join(root, "login-shell");
    writeFileSync(shell, `#!/bin/sh\nif [ "$1" = "-l" ] && [ "$2" = "-c" ]; then PATH='${login}:/usr/bin:/bin'; export PATH; exec /bin/sh -c "$3"; fi\nexec /bin/sh "$@"\n`, { mode: 0o755 });
    expect(Bun.which("gjc", { PATH: "/usr/bin:/bin" })).toBeNull();
    const stops: (() => void)[] = [];
    try {
      await remoteBridge(root, "t51", { SHELL: shell }, async (descriptor) => {
        const endpoint = await provenTunnel(forwardingSsh(stops), descriptor);
        const response = await fetch(`${endpoint.url}/api/agents`, { headers: { authorization: `Bearer ${endpoint.token}` } });
        expect(response.status).toBe(200);
        const { agents } = await response.json() as { agents: { kind: string; label: string; installed: boolean }[] };
        expect(agents).toContainEqual({ kind: "gjc", label: "Gajae Code", installed: true });
      });
    } finally { for (const stop of stops) stop(); rmSync(root, { recursive: true, force: true }); }
  }, 90_000);
});

describe("remote entry bridge channel", () => {
  // the app's tunnel, given nothing but the descriptor that bridge wrote, through a stand-in for ssh's forward
  it.skipIf(process.platform === "win32")("answers the protected channel its own registration names, so the app's tunnel opens", async () => {
    const root = mkdtempSync("/tmp/hrp-");
    const manager = new MachineManager(join(root, "manager"), {} as PushService, {} as CompletionTracker);
    const stops: (() => void)[] = [];
    const ssh = forwardingSsh(stops);
    const tunnel = (manager as unknown as { tunnel(ssh: SshConnection, descriptor: BridgeDescriptor): Promise<{ url: string; token: string }> }).tunnel.bind(manager);
    try {
      await remoteBridge(root, "t52", {}, async (descriptor) => {
        const endpoint = await tunnel(ssh, descriptor);
        // the app is handed its adapter's own secret: the bridge's token stays in the adapter
        expect(endpoint.token).not.toBe(descriptor.token);
        expect((await fetch(`${endpoint.url}/api/agents`, { headers: { authorization: `Bearer ${endpoint.token}` } })).status).toBe(200);
        // and the bridge's own plain port takes its token no more: only its channel does
        expect((await fetch(`http://127.0.0.1:${descriptor.port}/api/agents`, { headers: { authorization: `Bearer ${descriptor.token}` } })).status).toBe(401);
      });
    } finally {
      for (const stop of stops) stop();
      await manager.stop();
      rmSync(root, { recursive: true, force: true });
    }
  }, 90_000);
});
