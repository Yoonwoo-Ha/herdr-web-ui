import type { Read } from "../terminal/input-ledger.ts";

/** Bound the wait for the first paint even if its end marker is missing or delayed. */
export const ATTACH_BATCH_MAX_MS = 150;
// Even 6x JSON escaping is only 240 KiB: below the 256 KiB watermark and 1 MiB legacy relay limit,
// and one ACK can arrive in 7.5 s at 32 KiB/s, before the shared pane's 10 s pause limit.
const ATTACH_FRAME_BYTES = 40 * 1024;
/**
 * Live output that follows a frame within this many ms goes on with it as one frame. hc sends a burst as thousands of
 * small chunks, and each frame costs its JSON, a WebSocket frame and an ACK (on the relay also a sealed record and a
 * mux frame each way) and a parse in the viewer: `seq 1 200000` went out as about 2,800 frames, 9,000 on the relay.
 * A chunk after a quiet spell goes at once, so typing echo is not delayed.
 */
export const ATTACH_STREAM_COALESCE_MS = 8;

/**
 * Holds a herdr-core attach's first output (the cleared screen and the history hc replays) until hc's first paint
 * ends (CoreAttachSession sees its mark and calls `end`), and passes it on as one frame. Sent frame by frame, a viewer
 * draws the history between them: the pane is seen scrolling down through it on every switch, instead of opening at
 * its newest rows. Output past the paint goes on as it comes, a burst gathered for ATTACH_STREAM_COALESCE_MS at a
 * time. Long replays and bursts are split into bounded frames. Each chunk comes with the input ledger's number at its
 * PTY read (null: output the bridge made itself), and each frame goes on with the number of the newest chunk in it: a
 * chunk held past a write keeps the number it was read at. A frame holding any piece of the first paint's PTY output
 * goes on as `paint`, a piece a mid-hold flush left behind too; one holding only the bridge's own output goes on with
 * null.
 */
export class AttachBatch {
  private held: string[] = [];
  private bytes = 0;
  /** the number the newest held chunk was read at; null: none of them came from a PTY read */
  private heldRead: number | null = null;
  /** some of what is held is PTY output read while the first paint lasted */
  private heldPaint = false;
  private state: "holding" | "streaming" | "closed" = "holding";
  private deadline: ReturnType<typeof setTimeout> | undefined;
  /** runs while live output is gathered: a chunk that comes while it runs waits for it, one that comes after goes at once */
  private gathering: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly forward: (data: string, read: Read | null) => void) {}

  push(data: string, read: number | null): void {
    if (this.state === "closed") return;
    const size = Buffer.byteLength(data);
    if (this.state === "streaming" && size <= ATTACH_FRAME_BYTES) {
      if (this.gathering === undefined) {
        this.gather();
        this.forward(data, read);
        return;
      }
      if (this.bytes + size > ATTACH_FRAME_BYTES) this.flush();
      this.hold(data, read);
      this.bytes += size;
      if (this.bytes === ATTACH_FRAME_BYTES) this.flush();
      return;
    }
    if (this.state === "streaming") this.flush();
    if (this.bytes + size <= ATTACH_FRAME_BYTES) {
      this.hold(data, read);
      this.bytes += size;
    } else {
      const bytes = Buffer.from(data);
      let start = 0;
      while (bytes.length - start > ATTACH_FRAME_BYTES - this.bytes) {
        let end = start + ATTACH_FRAME_BYTES - this.bytes;
        // The next frame must start at a UTF-8 character boundary.
        while ((bytes.readUInt8(end) & 0xc0) === 0x80) end--;
        if (end > start) this.hold(bytes.toString("utf8", start, end), read);
        this.flush();
        start = end;
      }
      if (this.state !== "holding") {
        if (this.state === "streaming") this.forward(bytes.toString("utf8", start), read);
        return;
      }
      this.hold(bytes.toString("utf8", start), read);
      this.bytes += bytes.length - start;
    }
    if (this.bytes === ATTACH_FRAME_BYTES) this.flush();
    if (this.state === "holding") this.deadline ??= setTimeout(() => this.end(), ATTACH_BATCH_MAX_MS);
  }

  /** keeps `data` for the next frame, with where it came from: each piece keeps its own, whatever was flushed before it */
  private hold(data: string, read: number | null): void {
    this.held.push(data);
    if (read === null) return;
    this.heldRead = read;
    if (this.state === "holding") this.heldPaint = true;
  }

  /** passes on what is held, and everything after it as it comes (hc's first paint ended, or the attach did) */
  end(): void {
    if (this.state === "closed") return;
    this.state = "streaming";
    clearTimeout(this.deadline);
    this.flush();
  }

  cancel(): void {
    this.state = "closed";
    clearTimeout(this.deadline);
    clearTimeout(this.gathering);
    this.gathering = undefined;
    this.held = [];
    this.heldRead = null;
    this.heldPaint = false;
    this.bytes = 0;
  }

  /** passes on what was gathered each ATTACH_STREAM_COALESCE_MS, until a spell passes with nothing to pass on */
  private gather(): void {
    this.gathering = setTimeout(() => {
      this.gathering = undefined;
      if (this.held.length === 0) return;
      this.flush();
      this.gather();
    }, ATTACH_STREAM_COALESCE_MS);
  }

  flush(): void {
    if (this.held.length === 0) return;
    const data = this.held.join("");
    const read: Read | null = this.heldPaint ? "paint" : this.heldRead;
    this.held = [];
    this.heldRead = null;
    this.heldPaint = false;
    this.bytes = 0;
    this.forward(data, read);
  }
}
