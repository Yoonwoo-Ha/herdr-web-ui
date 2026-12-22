import { describe, expect, it } from "bun:test";
import { ConversationUnavailable } from "../common/conversation-shared.ts";
import { DevinLockMissing, devinLockProof, type DevinProc } from "./devin-session.ts";

const LOCK = "/store/session_locks/quiet-river.lock";
const stat = (comm: string, parent: number, start: string) => `0 (${comm}) S ${parent} ${"0 ".repeat(17)}${start} 0\n`;

/** Devin (pid 10) and its ACP child (pid 11), which holds the lock of `quiet-river`. */
function fixture() {
  const files = new Map([
    ["/proc/10/stat", stat("devin", 1, "500")],
    ["/proc/10/cmdline", "/bin/devin\0"],
    ["/proc/10/task/10/children", "11 "],
    ["/proc/11/stat", stat("devin", 10, "600")],
    ["/proc/11/cmdline", "/bin/devin\0acp\0"],
    ["/proc/11/fdinfo/7", "pos:\t0\nlock:\t1: FLOCK  ADVISORY  WRITE 11 08:01:77 0 EOF\n"],
  ]);
  const folders = new Set(["/store", "/store/session_locks"]);
  const proc: DevinProc = {
    uid: 1000,
    read: (path) => {
      const text = files.get(path);
      if (text === undefined) throw Object.assign(new Error(path), { code: "ENOENT" });
      return text;
    },
    list: (path) => path === "/proc/10/task" ? ["10"] : ["7"],
    link: () => LOCK,
    real: (path) => path,
    stat: (path) => ({ dev: 1, ino: path.endsWith("/exe") ? 5 : 77, uid: 1000, isFile: () => !folders.has(path), isDirectory: () => folders.has(path) }),
  };
  const session = () => { try { return devinLockProof(10, "/store/sessions.db", proc).session; } catch (error) { return error; } };
  return { files, session };
}

describe("Devin's lock proof", () => {
  it("reads the parent and start of a process whose name holds a parenthesis and a space", () => {
    const { files, session } = fixture();
    files.set("/proc/11/stat", stat("d) S 99 (x", 10, "600"));
    expect(session()).toBe("quiet-river");
    files.set("/proc/11/stat", stat("d) S 10 (x", 99, "600"));
    expect(session()).toBeInstanceOf(ConversationUnavailable);
    expect(session()).not.toBeInstanceOf(DevinLockMissing);
  });

  it.each(["", "10 (devin", "10 (devin) S x 0", stat("devin", 1, "soon")])("refuses, not misses, Devin's own unreadable stat line %j", (line) => {
    const { files, session } = fixture();
    files.set("/proc/10/stat", line);
    expect(session()).toBeInstanceOf(ConversationUnavailable);
    expect(session()).not.toBeInstanceOf(DevinLockMissing);
  });

  it("misses the lock while a child's stat line cannot be read", () => {
    const { files, session } = fixture();
    files.set("/proc/11/stat", "11 (devin");
    expect(session()).toBeInstanceOf(DevinLockMissing);
  });
});
