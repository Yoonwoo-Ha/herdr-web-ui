import { expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { herdr } from "./herdr.ts";

it("takes a terminal that herdr names no processes of for one whose shell is still to come", async () => {
  const folder = mkdtempSync(join(tmpdir(), "herdr-")), socket = process.platform === "win32" ? `\\\\.\\pipe\\ovis-test-${crypto.randomUUID()}` : join(folder, "herdr.sock");
  const answers: Record<string, object> = {
    "pane.get": { pane: { pane_id: "w1:p1", terminal_id: "t1", agent_status: "unknown", cwd: "C:\\shop" } },
    // as herdr 0.9.3 says it on Windows of one that was just opened
    "pane.process_info": { process_info: { pane_id: "w1:p1", shell_pid: 12 } },
  };
  const server = Bun.listen({ unix: socket, socket: { data(connection, line) {
    const { id, method } = JSON.parse(line.toString()) as { id: string; method: string };
    connection.write(`${JSON.stringify({ id, result: answers[method] })}\n`);
  } } });
  try {
    expect(await herdr(socket).running("w1:p1")).toEqual({ folder: "C:\\shop", session: null, processes: [] });
  } finally { server.stop(true); rmSync(folder, { recursive: true, force: true }); }
});
