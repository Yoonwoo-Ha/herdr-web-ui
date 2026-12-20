import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import type { CallerFrame, Delivered, HostFrame } from "./link.ts";
import type { FapSocketPath, SocketErrorData, SocketHello } from "./socket.ts";

const dir = new URL("./", import.meta.url);
const transpiler = new Bun.Transpiler({ loader: "ts" });
const runtimeCode = (source: string) => transpiler.transformSync(source).trim();

// Only the type checker consumes these examples. Invalid examples must keep producing a diagnostic.
function frameExamples() {
  // The spec's own example frames (fap/docs/protocol/link.mdx, "Pipe frames"): each must read as its type.
  const callerFrames: CallerFrame[] = [
    { jsonrpc: "2.0", id: 1, method: "hello", params: { versions: [1] } },
    { jsonrpc: "2.0", id: 2, method: "call", params: { op: "thread_create", params: { harness: "codex", prompt: "Run the full suite" }, env_given: false, selector: "bare" } },
    { jsonrpc: "2.0", id: 3, method: "call", params: { op: "thread_list", params: {} } },
    { jsonrpc: "2.0", id: 4, method: "subscribe", params: { thread: "00000000-0000-7000-8000-0000000000c1", from_seq: 5, until_idle: true, selector: "exact" } },
    { jsonrpc: "2.0", id: 5, method: "close", params: {} },
    { jsonrpc: "2.0", id: 6, method: "call", params: { op: "fleet_local", params: {} } },
    { jsonrpc: "2.0", method: "credit", params: { sub: 4, n: 32 } },
    { jsonrpc: "2.0", method: "cancel", params: { id: 2 } },
  ];
  const hostFrames: HostFrame[] = [
    { jsonrpc: "2.0", id: 1, result: { link: 1, ops: ["thread_create", "thread_send", "thread_read"], access: "full", preset_ceiling: "full-access", host_id: "00000000-0000-4000-8000-000000000002", skill_head: "719e952" } },
    { jsonrpc: "2.0", id: 2, result: { kind: "error", error: { code: "not_found", message: "No visible thread matches \"fix-date\".", next_action: "Call thread_list and pass a row's thread value.", details: { reason: "no_thread", visible: [] } } } },
    { jsonrpc: "2.0", id: 3, error: { code: 2, message: "The host had said goodbye and ran none of this request: send it on a fresh pipe." } },
    { jsonrpc: "2.0", id: 1, error: { code: 3, message: "No shared link version.", data: { versions: [2] } } },
    { jsonrpc: "2.0", id: 4, result: { sub: 4 } },
    { jsonrpc: "2.0", method: "event", params: { sub: 4, event: { kind: "cursor", seq: 4 } } },
    { jsonrpc: "2.0", method: "event", params: { sub: 4, event: { kind: "turn_ended", seq: 9, turn_id: "t0001", at: "2025-01-01T00:00:00Z", status: "success", response: "All tests pass." } } },
    { jsonrpc: "2.0", method: "end", params: { sub: 4 } },
    // a host that speaks only link 2 is read, so its version can be refused
    { jsonrpc: "2.0", id: 1, result: { link: 2, ops: [], access: "read", preset_ceiling: "read-only" } },
    // an info line carries the session's title and updated_at, and other details (events.mdx)
    { jsonrpc: "2.0", method: "event", params: { sub: 4, event: { v: 2, kind: "info", seq: 12, turn_id: "t0002", at: "2026-01-01T10:00:05.000Z", title: "Renamed", updated_at: "2026-01-01T10:00:05.000Z", branch: "main" } } },
    // extensions: a `_`-prefixed enum value, and a kind this contract does not list, are kept
    { jsonrpc: "2.0", method: "event", params: { sub: 4, event: { v: 2, kind: "message", seq: 10, turn_id: "t0002", at: "2026-01-01T10:00:03.000Z", message_id: "m1", role: "_automated" } } },
    { jsonrpc: "2.0", method: "event", params: { sub: 4, event: { v: 2, kind: "_x_board", seq: 11, turn_id: "t0002", at: "2026-01-01T10:00:04.000Z", cells: 3 } } },
    { jsonrpc: "2.0", method: "event", params: { sub: 4, event: { v: 2, kind: "tool_call", seq: 9, turn_id: "t0002", at: "2026-01-01T10:00:02.000Z", tool_call_id: "c1", title: "bun test", tool_kind: "execute", status: "in_progress" } } },
  ];

  // What the spec refuses, the types refuse: the type check fails if any of these starts to compile.
  const refused: CallerFrame[] = [
    // @ts-expect-error a thread op without its selector
    { jsonrpc: "2.0", id: 6, method: "call", params: { op: "thread_send", params: { thread: "t", message: "hi" }, env_given: false } },
    // @ts-expect-error an env op without env_given
    { jsonrpc: "2.0", id: 7, method: "call", params: { op: "harnesses", params: {} } },
    // @ts-expect-error env_given on an op that does not carry it
    { jsonrpc: "2.0", id: 8, method: "call", params: { op: "thread_list", params: {}, env_given: false } },
    // @ts-expect-error a hello offering no version
    { jsonrpc: "2.0", id: 9, method: "hello", params: { versions: [] } },
  ];
  const refusedHost: HostFrame[] = [
    // @ts-expect-error error 3 without the versions the host speaks
    { jsonrpc: "2.0", id: 1, error: { code: 3, message: "No shared link version." } },
    // @ts-expect-error a reply with both a result and an error
    { jsonrpc: "2.0", id: 2, result: { sub: 2 }, error: { code: 1, message: "x" } },
    // @ts-expect-error a call error without its error body
    { jsonrpc: "2.0", id: 3, result: { sub: 4, kind: "error" } },
    // @ts-expect-error a vocabulary 1 tool whose content is not a string
    { jsonrpc: "2.0", method: "event", params: { sub: 4, event: { kind: "tool", seq: 2, turn_id: "t1", at: "2026-01-01T00:00:00Z", name: "bash", content: { text: "x" } } } },
    // @ts-expect-error a close reply that is not empty
    { jsonrpc: "2.0", id: 5, result: { count: 1 } as Record<string, number> },
    // @ts-expect-error a hello reply carrying a call result's kind
    { jsonrpc: "2.0", id: 1, result: { link: 1, ops: [], access: "read", preset_ceiling: "read-only", kind: "error" } },
  ];
  // @ts-expect-error a cursor without its seq
  const noSeq: Delivered = { kind: "cursor" };

  const socketPaths: readonly FapSocketPath[] = ["/ws/fap"];
  type RefusedSocketContracts = [
    "/ws/other" extends FapSocketPath ? never : true,
    "full" extends SocketHello["access"] ? never : true,
  ];
  const refusedSocketContracts: RefusedSocketContracts = [true, true];
  const socketHellos: readonly SocketHello[] = [
    { link: 1, wire: 1, ops: ["thread_list"], access: "read", preset_ceiling: "read-only" },
    { link: 1, wire: 1, ops: ["thread_send"], access: "operate", preset_ceiling: "accept-edits", secrets: true },
    { link: 1, wire: 1, ops: ["thread_send"], access: "operate", preset_ceiling: "accept-edits", secrets: false },
  ];
  const socketErrorFields: readonly NonNullable<SocketErrorData["field"]>[] = ["env", "env_given", "all_scope"];
  return { callerFrames, hostFrames, refused, refusedHost, noSeq, socketPaths, refusedSocketContracts, socketHellos, socketErrorFields };
}
void frameExamples;

describe("packages/fap-link", () => {
  it("depends on nothing", () => {
    const manifest = JSON.parse(readFileSync(new URL("package.json", dir), "utf8")) as Record<string, unknown>;
    for (const field of ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"]) expect(manifest[field]).toBeUndefined();
  });

  it("holds only types: every source erases to nothing", () => {
    const sources = [...new Bun.Glob("**/*.{ts,mts,cts,tsx,js,mjs,cjs,jsx}").scanSync({ cwd: dir.pathname })].filter((file) => !/\.test\.[cm]?[jt]sx?$/.test(file));
    expect(sources).toContain("link.ts");
    for (const file of sources) expect({ file, code: runtimeCode(readFileSync(new URL(file, dir), "utf8")) }).toEqual({ file, code: "" });
  });

  it("would refuse a source with a value in it", () => {
    expect(runtimeCode("export type A = 1;\nexport const LINK_VERSION = 1;")).not.toBe("");
  });
});
