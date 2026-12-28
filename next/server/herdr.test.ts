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

it("types nothing into a herdr that was started anew while the last call before was still on its way", async () => {
  const folder = mkdtempSync(join(tmpdir(), "herdr-")), socket = process.platform === "win32" ? `\\\\.\\pipe\\ovis-test-${crypto.randomUUID()}` : join(folder, "herdr.sock");
  const typed: string[] = [];
  let run = "first";
  const server = Bun.listen({ unix: socket, socket: {
    // it is another one by the time somebody is let in
    open() { run = "second"; },
    data(connection, line) {
      const { id, method } = JSON.parse(line.toString()) as { id: string; method: string };
      typed.push(method);
      connection.write(`${JSON.stringify({ id, result: {} })}\n`);
    },
  } });
  try {
    const runtime = herdr(socket), stays = (wanted: string) => (): void => { if (run !== wanted) throw new Error(`It is the ${run} by now`); };
    for (const input of [{ text: "Go on" }, { key: "enter" }]) { run = "first"; await expect(runtime.type("w1:p1", input, undefined, stays("first"))).rejects.toThrow("It is the second by now"); }
    expect(typed).toEqual([]);
    // and the next one goes as ever
    await runtime.type("w1:p1", { key: "enter" }, undefined, stays("second"));
    expect(typed).toEqual(["pane.send_keys"]);
  } finally { server.stop(true); rmSync(folder, { recursive: true, force: true }); }
});
