/**
 * Shared programmatic TypeScript 7.1+ API helper for Ovis scripts and convention tests.
 *
 * `typescript/sync`'s default POSIX channel reads Node's private `child.stdout._handle.fd`,
 * which is undefined in Bun. {@link BunSyncTransport} provides a cross-platform `SyncTransport`
 * backed by a non-reffed Bun `Worker` + `SharedArrayBuffer` + `Atomics`, keeping synchronous
 * helper callers intact and ~3x faster than TS 6.0 via raw binary MessagePack framing.
 */
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import * as ast from "typescript/ast";
import { API as SyncAPI, flattenDiagnosticMessage, type PrintNodeOptions, type RetainedSourceFile } from "typescript/sync";
import type { SyncTransport } from "typescript/sync/transport";

const STATE_INIT = -1;
const STATE_IDLE = 0;
const STATE_REQ_FINAL = 1;
const STATE_RESP_OK = 2;
const STATE_RESP_ERR = 3;
const STATE_RESP_CHUNK = 4;
const STATE_RESP_ACK = 5;
const STATE_CLOSE = 6;
const STATE_REQ_CHUNK = 7;

const SHARED_BUFFER_BYTES = 4 * 1024 * 1024;
const INIT_TIMEOUT_MS = 30_000;
const encoder = new TextEncoder();
const decoder = new TextDecoder();

function resolveTscExe(): string {
  const pkg = `@typescript/typescript-${process.platform}-${process.arch}/package.json`;
  const pkgPath = fileURLToPath(import.meta.resolve(pkg));
  const exe = join(dirname(pkgPath), "lib", process.platform === "win32" ? "tsc.exe" : "tsc");
  if (!existsSync(exe)) throw new Error(`TypeScript native executable not found: ${exe}`);
  return exe;
}

function inferCaseSensitiveFileNames(): boolean {
  if (process.platform === "win32") return false;
  const selfPath = fileURLToPath(import.meta.url);
  const flipped = selfPath.replace(/\w/g, (ch) => (ch === ch.toUpperCase() ? ch.toLowerCase() : ch.toUpperCase()));
  return !existsSync(flipped);
}

/**
 * Cross-platform `SyncTransport` talking MessagePack to `tsc --api` via a background Worker.
 * Tracks the spawned child PID in shared memory so `process.on("exit")` and {@link close}
 * guarantee zero leftover `tsc` processes (`scripts/test-leftovers.ts`).
 */
export class BunSyncTransport implements SyncTransport {
  lastBytesSent = 0;
  lastBytesReceived = 0;
  private readonly worker: Worker;
  private readonly ctrl: Int32Array;
  private readonly dataBuf: Uint8Array;
  private readonly onExit: () => void;
  private closed = false;

  constructor(cwd: string = process.cwd()) {
    const ctrlSab = new SharedArrayBuffer(5 * Int32Array.BYTES_PER_ELEMENT);
    const dataSab = new SharedArrayBuffer(SHARED_BUFFER_BYTES);
    this.ctrl = new Int32Array(ctrlSab);
    this.dataBuf = new Uint8Array(dataSab);
    Atomics.store(this.ctrl, 0, STATE_INIT);
    Atomics.store(this.ctrl, 3, 0);

    const exe = resolveTscExe();
    const args = [
      "--api",
      "--cwd",
      cwd,
      `--useCaseSensitiveFileNames=${inferCaseSensitiveFileNames()}`,
    ];
    this.worker = new Worker(new URL("./ts-sync-worker.ts", import.meta.url), { ref: false });
    this.onExit = () => {
      const pid = Atomics.load(this.ctrl, 3);
      if (pid > 0) {
        try { process.kill(pid); } catch { /* already exited */ }
      }
      try { this.worker.terminate(); } catch { /* already terminated */ }
    };
    process.on("exit", this.onExit);

    this.worker.postMessage({ exe, args, ctrlSab, dataSab });
    const initDeadline = Date.now() + INIT_TIMEOUT_MS;
    while (Atomics.load(this.ctrl, 0) === STATE_INIT) {
      const remaining = initDeadline - Date.now();
      if (remaining <= 0) {
        this.close();
        throw new Error(`Timed out after ${INIT_TIMEOUT_MS}ms waiting for tsc --api worker startup`);
      }
      Atomics.wait(this.ctrl, 0, STATE_INIT, remaining);
    }
    if (Atomics.load(this.ctrl, 0) === STATE_RESP_ERR) {
      const len = Atomics.load(this.ctrl, 2);
      const message = decoder.decode(this.dataBuf.slice(0, len));
      this.close();
      throw new Error(`Failed to start tsc --api: ${message}`);
    }
  }

  /** PID of the backing `tsc --api` child process, or 0 if closed. */
  get childPid(): number {
    return Atomics.load(this.ctrl, 3);
  }

  requestSync(method: string, payload: string): string {
    return decoder.decode(this.requestBinarySync(method, encoder.encode(payload)));
  }

  requestBinarySync(method: string, payload: Uint8Array): Uint8Array {
    if (this.closed) throw new Error("BunSyncTransport is closed");
    const methodBytes = encoder.encode(method);
    const totalLen = methodBytes.byteLength + payload.byteLength;
    this.lastBytesSent = payload.byteLength;
    Atomics.store(this.ctrl, 1, totalLen);
    Atomics.store(this.ctrl, 4, methodBytes.byteLength);

    if (totalLen <= this.dataBuf.byteLength) {
      this.dataBuf.set(methodBytes, 0);
      this.dataBuf.set(payload, methodBytes.byteLength);
      Atomics.store(this.ctrl, 2, totalLen);
      Atomics.store(this.ctrl, 0, STATE_REQ_FINAL);
      Atomics.notify(this.ctrl, 0);
    } else {
      const combined = new Uint8Array(totalLen);
      combined.set(methodBytes, 0);
      combined.set(payload, methodBytes.byteLength);
      let offset = 0;
      while (offset < totalLen) {
        const chunkLen = Math.min(this.dataBuf.byteLength, totalLen - offset);
        this.dataBuf.set(combined.subarray(offset, offset + chunkLen), 0);
        offset += chunkLen;
        const isLast = offset >= totalLen;
        Atomics.store(this.ctrl, 2, chunkLen);
        Atomics.store(this.ctrl, 0, isLast ? STATE_REQ_FINAL : STATE_REQ_CHUNK);
        Atomics.notify(this.ctrl, 0);
        if (!isLast) {
          while (Atomics.load(this.ctrl, 0) === STATE_REQ_CHUNK) {
            Atomics.wait(this.ctrl, 0, STATE_REQ_CHUNK);
          }
        }
      }
    }

    let full: Uint8Array | null = null;
    let offset = 0;
    for (;;) {
      let state = Atomics.load(this.ctrl, 0);
      while (state === STATE_REQ_FINAL || state === STATE_RESP_ACK) {
        Atomics.wait(this.ctrl, 0, state);
        state = Atomics.load(this.ctrl, 0);
      }
      const respTotal = Atomics.load(this.ctrl, 1);
      const chunkLen = Atomics.load(this.ctrl, 2);
      if (state === STATE_RESP_OK || state === STATE_RESP_ERR) {
        let out: Uint8Array;
        if (full !== null) {
          full.set(this.dataBuf.subarray(0, chunkLen), offset);
          out = full;
        } else {
          // slice() produces a fresh ArrayBuffer with byteOffset === 0, required by RemoteSourceFile.
          out = this.dataBuf.slice(0, chunkLen);
        }
        Atomics.store(this.ctrl, 0, STATE_IDLE);
        this.lastBytesReceived = out.byteLength;
        if (state === STATE_RESP_ERR) throw new Error(decoder.decode(out));
        return out;
      }
      if (state === STATE_RESP_CHUNK) {
        full ??= new Uint8Array(respTotal);
        full.set(this.dataBuf.subarray(0, chunkLen), offset);
        offset += chunkLen;
        Atomics.store(this.ctrl, 0, STATE_RESP_ACK);
        Atomics.notify(this.ctrl, 0);
      }
    }
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    process.off("exit", this.onExit);
    const pidBefore = Atomics.load(this.ctrl, 3);
    if (pidBefore > 0) {
      Atomics.store(this.ctrl, 0, STATE_CLOSE);
      Atomics.notify(this.ctrl, 0);
      Atomics.wait(this.ctrl, 0, STATE_CLOSE, 500);
      const remaining = Atomics.load(this.ctrl, 3);
      if (remaining > 0) {
        try { process.kill(remaining, "SIGKILL"); } catch { /* already exited */ }
      }
    }
    try { this.worker.terminate(); } catch { /* already terminated */ }
  }
}

let sharedApi: SyncAPI | null = null;
const pendingLeases: RetainedSourceFile[] = [];
const LEASE_FLUSH_BATCH = 64;

function flushLeases(api: SyncAPI): void {
  if (pendingLeases.length === 0) return;
  const leases = pendingLeases.splice(0);
  api.batch(...leases.map((lease) => lease.dispose.gen()));
}

/** Creates an isolated synchronous TypeScript 7.1+ API instance. Dispose via `using` or `.close()`. */
export function createTsApi(cwd: string = process.cwd()): SyncAPI {
  return new SyncAPI({ transport: new BunSyncTransport(cwd) });
}

/** Process-wide synchronous TypeScript 7.1+ API singleton, lazily started and auto-cleaned on exit. */
export function getTsApi(): SyncAPI {
  return (sharedApi ??= createTsApi());
}

/** Shuts down the shared TypeScript API process, if started. Idempotent. */
export function closeTsApi(): void {
  pendingLeases.length = 0;
  if (sharedApi === null) return;
  const api = sharedApi;
  sharedApi = null;
  api.close();
}

/**
 * Parses `text` as a TypeScript/JavaScript source file via the native Go parser.
 * Releases remote server leases in batches while returning the locally decoded AST.
 */
export function parseSourceFile(fileName: string, text: string, scriptKind?: ast.ScriptKind): ast.SourceFile {
  const api = getTsApi();
  const retained = api.createSourceFile(fileName, text, scriptKind !== undefined ? { scriptKind } : undefined);
  pendingLeases.push(retained);
  if (pendingLeases.length >= LEASE_FLUSH_BATCH) flushLeases(api);
  return retained.sourceFile;
}

export interface ParseDiagnostic {
  readonly line: number;
  readonly pos: number;
  readonly message: string;
}

/**
 * Syntactic diagnostics for a parsed `SourceFile`.
 * Zero extra IPC when the AST has no syntax errors (`NodeFlags.ThisNodeOrAnySubNodesHasError`).
 */
export function parseDiagnostics(fileName: string, text: string, sf: ast.SourceFile): ParseDiagnostic[] {
  if ((sf.flags & ast.NodeFlags.ThisNodeOrAnySubNodesHasError) === 0) return [];
  const { diagnostics = [] } = getTsApi().transpileModule(text, { fileName, reportDiagnostics: true });
  return diagnostics.map((diagnostic) => ({
    line: (diagnostic.startPosition?.line ?? sf.getLineAndCharacterOfPosition(diagnostic.pos).line) + 1,
    pos: diagnostic.pos,
    message: flattenDiagnosticMessage(diagnostic, "\n"),
  }));
}

/** Prints an AST node via the native TypeScript 7.1+ printer (comments stripped, LF normalized). */
export function printNode(node: ast.Node, options?: PrintNodeOptions): string {
  return getTsApi().printer.printNode(node, options).replaceAll("\r\n", "\n");
}
