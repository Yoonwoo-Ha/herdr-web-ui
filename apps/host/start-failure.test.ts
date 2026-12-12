import { expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

it("a busy port leaves no work running after the caller retries and stops the host", async () => {
  const root = mkdtempSync(join(tmpdir(), "ovis-status-bind-"));
  const busy = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
  try {
    const script = `
      import { createServer } from ${JSON.stringify(join(import.meta.dir, "index.ts"))};
      const options = { hostname: "127.0.0.1", machines: false, sidecar: false, tailscaleOwner: null, stateDir: process.env.OVIS_STATE_DIR };
      try { createServer({ ...options, port: ${busy.port} }); }
      catch (error) { console.log(error.syscall, error.code); }
      const retry = createServer({ ...options, port: 0 });
      await retry.stop();
      console.log("stopped");
    `;
    const child = Bun.spawn([process.execPath, "-e", script], {
      env: { HOME: root, PATH: process.env["PATH"] ?? "", HERDR_SOCKET: join(root, "herdr.sock"), OVIS_STATE_DIR: join(root, "state") },
      stdin: "ignore", stdout: "pipe", stderr: "pipe", timeout: 10_000,
    });
    const [output, errors, exit] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    expect(output.trim().split("\n")).toEqual(["listen EADDRINUSE", "stopped"]);
    expect(exit, errors).toBe(0);
  } finally {
    await busy.stop(true);
    rmSync(root, { recursive: true, force: true });
  }
}, 15_000);
