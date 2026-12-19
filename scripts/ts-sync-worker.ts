/**
 * Worker backing {@link BunSyncTransport} in `./ts-api.ts`.
 *
 * Spawns the native TypeScript 7.1+ `tsc --api` binary via `Bun.spawn` and relays
 * MessagePack 3-tuple RPC frames between its stdio pipes and a `SharedArrayBuffer`
 * synchronized with `Atomics`. This avoids `typescript/sync`'s Node-only
 * `child.stdout._handle.fd` assumption while working identically on Linux, macOS,
 * and Windows under Bun.
 */

// MessagePack 3-tuple wire protocol matching typescript/dist/api/syncChannel.js.
const MSG_REQUEST = 1;
const MSG_RESPONSE = 4;
const MSG_ERROR = 5;
const MSGPACK_FIXARRAY3 = 0x93;
const MSGPACK_UINT8 = 0xcc;
const MSGPACK_BIN8 = 0xc4;
const MSGPACK_BIN16 = 0xc5;
const MSGPACK_BIN32 = 0xc6;

// SharedArrayBuffer ctrl Int32Array slots:
//   [0] state:
//         -1 = initializing
//          0 = idle (worker waits)
//          1 = final request chunk ready in dataBuf (main -> worker)
//          2 = final OK response chunk ready in dataBuf (worker -> main)
//          3 = final ERROR response chunk ready in dataBuf (worker -> main)
//          4 = non-final response chunk ready in dataBuf (worker -> main)
//          5 = response chunk acknowledged (main -> worker)
//          6 = close requested (main -> worker)
//          7 = non-final request chunk ready in dataBuf (main -> worker)
//          8 = request chunk acknowledged (worker -> main)
//   [1] request: total bytes (methodLen + payloadLen) / response: total byte length
//   [2] request: chunkLen (or methodLen on final single-chunk) / response: chunkLen
//   [3] child tsc --api pid (0 when not running)
//   [4] request methodLen (always set on request start)
const STATE_IDLE = 0;
const STATE_REQ_FINAL = 1;
const STATE_RESP_OK = 2;
const STATE_RESP_ERR = 3;
const STATE_RESP_CHUNK = 4;
const STATE_CLOSE = 6;
const STATE_REQ_CHUNK = 7;
const STATE_REQ_ACK = 8;

interface InitMessage {
  readonly exe: string;
  readonly args: readonly string[];
  readonly ctrlSab: SharedArrayBuffer;
  readonly dataSab: SharedArrayBuffer;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function binHeaderSize(len: number): number {
  return len < 0x100 ? 2 : len < 0x10000 ? 3 : 5;
}

function writeBinHeader(buf: Uint8Array, off: number, len: number): number {
  if (len < 0x100) {
    buf[off++] = MSGPACK_BIN8;
    buf[off++] = len;
  } else if (len < 0x10000) {
    buf[off++] = MSGPACK_BIN16;
    buf[off++] = (len >>> 8) & 0xff;
    buf[off++] = len & 0xff;
  } else {
    buf[off++] = MSGPACK_BIN32;
    buf[off++] = (len >>> 24) & 0xff;
    buf[off++] = (len >>> 16) & 0xff;
    buf[off++] = (len >>> 8) & 0xff;
    buf[off++] = len & 0xff;
  }
  return off;
}

class PipeReader {
  private readonly reader: ReadableStreamDefaultReader<Uint8Array>;
  private readonly chunks: Uint8Array[] = [];
  private offset = 0;
  private available = 0;

  constructor(stream: ReadableStream<Uint8Array>) {
    this.reader = stream.getReader();
  }

  private async ensure(n: number): Promise<void> {
    while (this.available < n) {
      const { value, done } = await this.reader.read();
      if (done) throw new Error("Unexpected EOF while reading from tsc --api child process");
      this.chunks.push(value);
      this.available += value.byteLength;
    }
  }

  async readByte(): Promise<number> {
    await this.ensure(1);
    const first = this.chunks[0]!;
    const byte = first[this.offset++]!;
    this.available -= 1;
    if (this.offset >= first.byteLength) {
      this.chunks.shift();
      this.offset = 0;
    }
    return byte;
  }

  async readExact(n: number): Promise<Uint8Array> {
    if (n === 0) return new Uint8Array(0);
    await this.ensure(n);
    const out = new Uint8Array(n);
    let pos = 0;
    while (pos < n) {
      const first = this.chunks[0]!;
      const take = Math.min(first.byteLength - this.offset, n - pos);
      out.set(first.subarray(this.offset, this.offset + take), pos);
      this.offset += take;
      this.available -= take;
      pos += take;
      if (this.offset >= first.byteLength) {
        this.chunks.shift();
        this.offset = 0;
      }
    }
    return out;
  }

  async readBin(): Promise<Uint8Array> {
    const marker = await this.readByte();
    let size: number;
    if (marker === MSGPACK_BIN8) {
      size = await this.readByte();
    } else if (marker === MSGPACK_BIN16) {
      const h = await this.readExact(2);
      size = (h[0]! << 8) | h[1]!;
    } else if (marker === MSGPACK_BIN32) {
      const h = await this.readExact(4);
      size = ((h[0]! << 24) | (h[1]! << 16) | (h[2]! << 8) | h[3]!) >>> 0;
    } else {
      throw new Error(`Expected MessagePack bin marker (0xc4-0xc6), received 0x${marker.toString(16)}`);
    }
    return this.readExact(size);
  }
}

async function sendAndRecv(
  proc: Bun.Subprocess<"pipe", "pipe", "inherit">,
  reader: PipeReader,
  methodBytes: Uint8Array,
  payload: Uint8Array,
): Promise<{ ok: boolean; data: Uint8Array }> {
  const total = 2 + binHeaderSize(methodBytes.length) + methodBytes.length + binHeaderSize(payload.length) + payload.length;
  const frame = new Uint8Array(total);
  let off = 0;
  frame[off++] = MSGPACK_FIXARRAY3;
  frame[off++] = MSG_REQUEST;
  off = writeBinHeader(frame, off, methodBytes.length);
  frame.set(methodBytes, off);
  off += methodBytes.length;
  off = writeBinHeader(frame, off, payload.length);
  frame.set(payload, off);

  const written = proc.stdin.write(frame);
  if (written instanceof Promise) await written;
  const flushed = proc.stdin.flush();
  if (flushed instanceof Promise) await flushed;

  const marker = await reader.readByte();
  if (marker !== MSGPACK_FIXARRAY3) {
    throw new Error(`Expected MessagePack fixarray3 (0x93), received 0x${marker.toString(16)}`);
  }
  const typeByte = await reader.readByte();
  const msgType = typeByte <= 0x7f ? typeByte : typeByte === MSGPACK_UINT8 ? await reader.readByte() : -1;
  const name = await reader.readBin();
  const respPayload = await reader.readBin();

  if (msgType === MSG_RESPONSE) {
    if (name.byteLength !== methodBytes.byteLength || name.some((b, i) => b !== methodBytes[i])) {
      throw new Error(`Method mismatch from tsc --api: expected ${decoder.decode(methodBytes)}, got ${decoder.decode(name)}`);
    }
    return { ok: true, data: respPayload };
  }
  if (msgType === MSG_ERROR) {
    return { ok: false, data: respPayload };
  }
  throw new Error(`Unsupported message type from tsc --api: ${msgType}`);
}

function sendResponse(ctrl: Int32Array, dataBuf: Uint8Array, ok: boolean, data: Uint8Array): void {
  const finalState = ok ? STATE_RESP_OK : STATE_RESP_ERR;
  if (data.byteLength <= dataBuf.byteLength) {
    dataBuf.set(data, 0);
    Atomics.store(ctrl, 1, data.byteLength);
    Atomics.store(ctrl, 2, data.byteLength);
    Atomics.store(ctrl, 0, finalState);
    Atomics.notify(ctrl, 0);
    return;
  }
  let offset = 0;
  while (offset < data.byteLength) {
    const chunkLen = Math.min(dataBuf.byteLength, data.byteLength - offset);
    dataBuf.set(data.subarray(offset, offset + chunkLen), 0);
    offset += chunkLen;
    const isLast = offset >= data.byteLength;
    Atomics.store(ctrl, 1, data.byteLength);
    Atomics.store(ctrl, 2, chunkLen);
    Atomics.store(ctrl, 0, isLast ? finalState : STATE_RESP_CHUNK);
    Atomics.notify(ctrl, 0);
    if (!isLast) {
      while (Atomics.load(ctrl, 0) === STATE_RESP_CHUNK) {
        Atomics.wait(ctrl, 0, STATE_RESP_CHUNK);
      }
    }
  }
}

function readRequest(ctrl: Int32Array, dataBuf: Uint8Array, initialState: number): { methodBytes: Uint8Array; payload: Uint8Array } {
  const totalLen = Atomics.load(ctrl, 1);
  const methodLen = Atomics.load(ctrl, 4);
  if (initialState === STATE_REQ_FINAL) {
    const chunkLen = Atomics.load(ctrl, 2);
    const all = dataBuf.slice(0, chunkLen);
    return { methodBytes: all.subarray(0, methodLen), payload: all.subarray(methodLen) };
  }
  const full = new Uint8Array(totalLen);
  let offset = 0;
  let state = initialState;
  for (;;) {
    const chunkLen = Atomics.load(ctrl, 2);
    full.set(dataBuf.subarray(0, chunkLen), offset);
    offset += chunkLen;
    if (state === STATE_REQ_FINAL) break;
    Atomics.store(ctrl, 0, STATE_REQ_ACK);
    Atomics.notify(ctrl, 0);
    for (;;) {
      state = Atomics.load(ctrl, 0);
      if (state === STATE_REQ_CHUNK || state === STATE_REQ_FINAL) break;
      Atomics.wait(ctrl, 0, state);
    }
  }
  return { methodBytes: full.subarray(0, methodLen), payload: full.subarray(methodLen) };
}

async function runWorker({ exe, args, ctrlSab, dataSab }: InitMessage): Promise<void> {
  const ctrl = new Int32Array(ctrlSab);
  const dataBuf = new Uint8Array(dataSab);
  let proc: Bun.Subprocess<"pipe", "pipe", "inherit">;
  try {
    proc = Bun.spawn([exe, ...args], {
      stdin: "pipe",
      stdout: "pipe",
      stderr: "inherit",
    });
  } catch (error) {
    const bytes = encoder.encode(error instanceof Error ? error.message : String(error));
    sendResponse(ctrl, dataBuf, false, bytes);
    return;
  }

  Atomics.store(ctrl, 3, proc.pid);
  Atomics.store(ctrl, 0, STATE_IDLE);
  Atomics.notify(ctrl, 0);

  const reader = new PipeReader(proc.stdout);

  for (;;) {
    let state = Atomics.load(ctrl, 0);
    while (state !== STATE_REQ_FINAL && state !== STATE_REQ_CHUNK && state !== STATE_CLOSE) {
      Atomics.wait(ctrl, 0, state);
      state = Atomics.load(ctrl, 0);
    }
    if (state === STATE_CLOSE) {
      try { void proc.stdin.end(); } catch { /* already closed */ }
      try { proc.kill(); } catch { /* already exited */ }
      try { await proc.exited; } catch { /* already exited */ }
      Atomics.store(ctrl, 3, 0);
      Atomics.store(ctrl, 0, STATE_IDLE);
      Atomics.notify(ctrl, 0);
      return;
    }

    try {
      const { methodBytes, payload } = readRequest(ctrl, dataBuf, state);
      const { ok, data } = await sendAndRecv(proc, reader, methodBytes, payload);
      sendResponse(ctrl, dataBuf, ok, data);
    } catch (error) {
      const bytes = encoder.encode(error instanceof Error ? error.message : String(error));
      sendResponse(ctrl, dataBuf, false, bytes);
    }
  }
}

self.addEventListener("message", (event: MessageEvent<InitMessage>) => {
  void runWorker(event.data).catch((error: unknown) => {
    const ctrl = new Int32Array(event.data.ctrlSab);
    const dataBuf = new Uint8Array(event.data.dataSab);
    const bytes = encoder.encode(error instanceof Error ? error.message : String(error));
    sendResponse(ctrl, dataBuf, false, bytes);
  });
}, { once: true });
