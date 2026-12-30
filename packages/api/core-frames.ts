import { createConnection, type Socket } from "node:net";

/** The kinds of frame on herdr-core's connections (its schema/README.md): `[channel u32][kind u8][length u32][payload]`. */
export const DATA = 0, CREDIT = 1, CLOSE = 2, RESIZE = 3, FOCUS = 4, FACTS = 5;
/** What a terminal's CLOSE says where its program is over. The other reasons are herdr-core's own (`holder_lost`, `server_stop`): it may be back. */
export const EXITED = /"reason":"(?:exited|killed)"/;
const HEAD = 9;

/** One terminal looked at, or typed into, through a connection. */
export interface Channel {
  send(kind: number, payload?: string | Uint8Array): void;
  /** Says that so many bytes were read: herdr-core sends no more than 256 KiB ahead of that. */
  credit(bytes: number): void;
}
export type Took = (kind: number, payload: Buffer, channel: Channel) => void;

interface Answer { id?: number; error?: { message: string }; result?: unknown }

/** A connection to herdr-core that stays: its calls, and a channel for each terminal attached through it. */
export class Frames {
  /** Settles when the connection is over, whoever ended it. */
  readonly ended: Promise<void>;
  readonly #connection: Socket;
  readonly #ready: Promise<void>;
  readonly #calls = new Map<number, { answered: (answer: Answer) => void; failed: (error: Error) => void }>();
  readonly #channels = new Map<number, (kind: number, payload: Buffer) => void>();
  #calledLast = 0;
  #rest: Buffer = Buffer.alloc(0);
  #framed = false;
  /** Why nothing is answered any more. */
  #over: Error | undefined;

  constructor(socket: string, private readonly ms = 10_000) {
    const ready = Promise.withResolvers<void>(), ended = Promise.withResolvers<void>();
    this.#ready = ready.promise;
    this.#ready.catch(() => {});
    this.ended = ended.promise;
    const connection = this.#connection = createConnection(socket);
    const params = { framed: true, generation: 1, features: ["resize_notifications"] };
    connection.once("connect", () => connection.write(`${JSON.stringify({ jsonrpc: "2.0", id: 0, method: "hello", params })}\n`));
    connection.on("data", (part: Buffer) => { try { this.#read(part, () => ready.resolve()); } catch (error) { connection.destroy(error as Error); } });
    let why = new Error("herdr-core closed the connection");
    connection.once("error", (error) => { why = error; });
    connection.once("close", () => {
      this.#over = why;
      ready.reject(why);
      for (const { failed } of this.#calls.values()) failed(why);
      this.#calls.clear();
      ended.resolve();
    });
  }

  /** `took` is given all that comes on the channel, from the first frame on: that may be before this is answered. */
  async attach(params: { terminal: string; cols: number; rows: number } & Record<string, unknown>, took: Took): Promise<Channel> {
    let id = 0;
    const channel: Channel = {
      send: (kind, payload = "") => { if (this.#channels.has(id)) this.#write(id, kind, payload); },
      credit(bytes) {
        const count = Buffer.alloc(4);
        count.writeUInt32LE(bytes);
        this.send(CREDIT, count);
      },
    };
    await this.call("terminal.attach", params, (result) => {
      ({ channel: id } = result as { channel: number });
      this.#channels.set(id, (kind, payload) => took(kind, payload, channel));
    });
    return channel;
  }

  end(): void {
    this.#connection.destroy();
  }

  async call(method: string, params: object, answered?: (result: unknown) => void): Promise<unknown> {
    if (this.#over) throw this.#over;
    const { promise, resolve, reject } = Promise.withResolvers<unknown>();
    const timer = setTimeout(() => reject(new Error(`${method}: no answer in ${this.ms} ms`)), this.ms);
    const id = ++this.#calledLast;
    let isOver = false;
    this.#ready.then(() => {
      // nobody waits for it any more
      if (isOver) return;
      this.#calls.set(id, { failed: reject, answered: ({ error, result }) => {
        if (error) return reject(new Error(`${method}: ${error.message}`));
        answered?.(result);
        resolve(result);
      } });
      this.#write(0, DATA, JSON.stringify({ jsonrpc: "2.0", id, method, params }));
    }, reject);
    try {
      return await promise;
    } finally {
      isOver = true;
      clearTimeout(timer);
      this.#calls.delete(id);
    }
  }

  #write(channel: number, kind: number, payload: string | Uint8Array): void {
    const body = Buffer.from(payload as string), head = Buffer.alloc(HEAD);
    head.writeUInt32LE(channel, 0);
    head[4] = kind;
    head.writeUInt32LE(body.length, 5);
    this.#connection.write(Buffer.concat([head, body]));
  }

  #read(part: Buffer, ready: () => void): void {
    this.#rest = this.#rest.length ? Buffer.concat([this.#rest, part]) : part;
    if (!this.#framed) {
      const end = this.#rest.indexOf("\n");
      if (end < 0) return;
      const { error } = JSON.parse(this.#rest.subarray(0, end).toString()) as Answer;
      if (error) throw new Error(error.message);
      this.#rest = this.#rest.subarray(end + 1);
      this.#framed = true;
      ready();
    }
    for (let length; this.#rest.length >= HEAD && this.#rest.length >= (length = HEAD + this.#rest.readUInt32LE(5)); this.#rest = this.#rest.subarray(length)) {
      const channel = this.#rest.readUInt32LE(0), kind = this.#rest[4]!, payload = this.#rest.subarray(HEAD, length);
      if (channel !== 0) this.#channels.get(channel)?.(kind, payload);
      else {
        const answer = JSON.parse(payload.toString()) as Answer;
        const call = this.#calls.get(answer.id!), late = (answer.result as { channel?: number } | undefined)?.channel;
        if (call) call.answered(answer);
        // opened for one who no longer waits for it
        else if (late) this.#write(late, CLOSE, "");
      }
      if (kind === CLOSE) this.#channels.delete(channel);
    }
  }
}
