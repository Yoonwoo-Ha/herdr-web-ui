import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import { core } from "./core.ts";
import type { Runtime } from "./runtime.ts";

interface Call { id: string; method: string; params: Record<string, unknown> }
const AT_ONCE = 8 * 1024 * 1024;

/**
 * For tests: a herdr-core that reaches the machine `lab`, over a socket of its own. What it does with a file that is put beside
 * a terminal is as 0.1.23 was seen to do: 8 MiB at once and no more, under a name of plain letters, and another one where
 * that is taken. The programs of that machine run here, for whoever asks through herdr-core.
 */
export class Lab {
  /** Where a terminal there runs. There is such a folder on this PC too, which is another one. */
  readonly folder: string;
  /** Where that machine has the files that were put there. */
  readonly files: string;
  readonly runtime: Runtime;
  readonly calls: Call[] = [];
  /** Asked before each of them is answered: it may refuse one. */
  hears: (call: Call) => "refuses" | void = () => {};
  readonly #root = realpathSync(mkdtempSync(join(tmpdir(), "lab-")));
  readonly #server: { stop(force?: boolean): void };

  constructor() {
    const socket = process.platform === "win32" ? `\\\\.\\pipe\\ovis-test-${crypto.randomUUID()}` : join(this.#root, "core.sock");
    [this.folder, this.files] = ["shop", "files"].map((name) => join(this.#root, name)) as [string, string];
    for (const folder of [this.folder, this.files]) mkdirSync(folder);
    this.#server = Bun.listen<{ parts: Buffer[] }>({ unix: socket, socket: {
      open(connection) { connection.data = { parts: [] }; },
      data: (connection, part) => {
        connection.data.parts.push(Buffer.from(part));
        if (part.at(-1) !== 0x0a) return;
        const { id, method, params } = JSON.parse(Buffer.concat(connection.data.parts).toString()) as Call;
        connection.data.parts = [];
        if (method !== "machine.list") this.calls.push({ id, method, params });
        const refuses = method !== "machine.list" && this.hears({ id, method, params }) === "refuses";
        connection.write(`${JSON.stringify({ jsonrpc: "2.0", id, ...refuses ? { error: { code: -32_000, message: "that terminal is gone", data: { kind: "not_found" } } } : this.#answer(method, params) })}\n`);
      },
    } });
    this.runtime = core(socket, undefined, { name: "lab", id: "m1" });
  }
  [Symbol.dispose](): void { this.#server.stop(true); rmSync(this.#root, { recursive: true, force: true }); }

  #answer(method: string, params: Call["params"]): object {
    const refused = (kind: string, message: string): object => ({ error: { code: -32_000, message, data: { kind } } }), terminal = { address: "lab/t1", state: "live", cwd: this.folder, labels: {}, records: {} };
    if (method === "machine.list") return { result: { machines: [{ id: "m1", name: "lab", version: "0.1.23" }] } };
    if (method === "terminal.list") return { result: { terminals: [terminal] } };
    if (method === "doc.get") return { result: { version: 0 } };
    if (method === "machine.exec" && params["on"] === "m1") {
      const { exitCode: code, stdout } = Bun.spawnSync(params["argv"] as string[], { env: { PATH: process.env["PATH"], LC_ALL: "C" } });
      return { result: { code, stdout: stdout.toString("base64"), timed_out: false, truncated: false } };
    }
    if (params["terminal"] !== "m1/t1") return refused("not_found", `no terminal "${String(params["terminal"])}"`);
    if (method === "terminal.get") return { result: terminal };
    if (method !== "terminal.put") return refused("unknown_method", method);
    const bytes = Buffer.from(String(params["data"]), "base64"), name = String(params["name"]).replace(/^.*\//s, "").replace(/^\.+/, "").replace(/[^\w.-]/gu, "_") || "file", kind = extname(name);
    if (bytes.length > AT_ONCE) return refused("invalid_params", "at most 8 MB per put");
    if (name.length > 255) return refused("internal", "cannot write the file: Filename too long (os error 36)");
    let path = join(this.files, name);
    for (let n = 2; existsSync(path); n++) path = join(this.files, `${name.slice(0, name.length - kind.length)}-${n}${kind}`);
    writeFileSync(path, bytes);
    return { result: { bytes: bytes.length, path } };
  }
}
