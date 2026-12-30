import { expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Holds } from "./core-hold.ts";
import { coreTerminal } from "./core-terminal.ts";

/** A herdr-core whose terminal has 200x120, and that attaches nobody. */
function refusing() {
  const folder = mkdtempSync(join(tmpdir(), "next-hold-")), socket = join(folder, "core.sock"), asked: string[] = [];
  const server = Bun.listen<{ rest: Buffer; framed: boolean }>({ unix: socket, socket: {
    open(connection) { connection.data = { rest: Buffer.alloc(0), framed: false }; },
    data(connection, part) {
      const { data } = connection;
      data.rest = Buffer.concat([data.rest, part]);
      if (!data.framed) {
        const end = data.rest.indexOf("\n");
        if (end < 0) return;
        data.framed = true;
        data.rest = data.rest.subarray(end + 1);
        connection.write(`${JSON.stringify({ id: 0, result: {} })}\n`);
      }
      for (let length; data.rest.length >= 9 && data.rest.length >= (length = 9 + data.rest.readUInt32LE(5)); data.rest = data.rest.subarray(length)) {
        const { id, method } = JSON.parse(data.rest.subarray(9, length).toString()) as { id: number; method: string };
        asked.push(method);
        const body = Buffer.from(JSON.stringify(method === "terminal.attach" ? { id, error: { message: "no" } } : { id, result: { cols: 200, rows: 120, state: "live", pid: 1 } })), head = Buffer.alloc(9);
        head.writeUInt32LE(body.length, 5);
        connection.write(Buffer.concat([head, body]));
      }
    },
  } });
  return { socket, asked, [Symbol.dispose]: () => { server.stop(true); rmSync(folder, { recursive: true }); } };
}

it("keeps no size that the terminal never had, as herdr-core let nobody attach", async () => {
  using hc = refusing();
  const had: unknown[] = [], rests: unknown[] = [];
  const holds = { had: (_: string, grid: unknown) => { had.push(grid); }, rest: async (_: string, grid: unknown) => { rests.push(grid); }, drop: async () => {} } as unknown as Holds;
  const terminal = coreTerminal(hc.socket, "t1", { columns: 200, rows: 120 }, { columns: 159, rows: 50 }, 1, holds);
  await terminal.leave();
  expect(hc.asked).toContain("terminal.attach");
  expect({ had, rests }).toEqual({ had: [], rests: [null] });
});

it("lets go at once of a terminal whose herdr-core has ended, as who comes back waits for that", async () => {
  const hc = refusing(), holds = { had: () => {}, rest: async () => {}, drop: async () => {} } as unknown as Holds;
  const terminal = coreTerminal(hc.socket, "t1", { columns: 200, rows: 120 }, null, 1, holds), ended = Promise.withResolvers<void>();
  await terminal.type(new TextEncoder().encode("a")).catch(() => {});
  terminal.look({ screen: () => {}, print: () => {}, shown: () => {}, end: () => { ended.resolve(); } }, 0);
  await ended.promise;
  hc[Symbol.dispose]();
  await Bun.sleep(100);
  const from = performance.now();
  await terminal.leave();
  expect(performance.now() - from).toBeLessThan(500);
});
