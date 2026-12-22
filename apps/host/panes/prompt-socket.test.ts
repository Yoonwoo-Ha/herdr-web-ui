import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { withPane } from "./prompt.answers.fixture.ts";
import { listenAsHerdr } from "./prompt-socket.fixture.ts";

// a test's own failure must stay the one reported: a call left open would hang the next test, a HERDR_SOCKET left
// behind would send it to a herdr that is gone
test.each([undefined, "/elsewhere/herdr.sock"])("a test that throws while herdr holds a call leaves nothing behind (HERDR_SOCKET before it: %p)", async (before) => {
  const outside = process.env["HERDR_SOCKET"];
  if (before === undefined) delete process.env["HERDR_SOCKET"];
  else process.env["HERDR_SOCKET"] = before;
  const ended = Promise.withResolvers<string>();
  let path = "";
  try {
    await expect(withPane("codex", "blocked", "", async (pane) => {
      path = process.env["HERDR_SOCKET"]!;
      const held = Promise.withResolvers<void>();
      pane.holdRead = new Promise(() => undefined);
      pane.onReadHeld = held.resolve;
      let told = "";
      const call = connect(path, () => call.write(`${JSON.stringify({ id: "held", method: "pane.read", params: {} })}\n`));
      call.on("data", (chunk) => { told += chunk.toString(); });
      call.on("close", () => ended.resolve(told));
      await held.promise;
      throw new Error("the test's own failure");
    })).rejects.toThrow("the test's own failure");
    expect(await ended.promise).toBe("");
    expect(process.env["HERDR_SOCKET"]).toBe(before);
    expect(existsSync(dirname(path))).toBe(false);
  } finally {
    if (outside === undefined) delete process.env["HERDR_SOCKET"];
    else process.env["HERDR_SOCKET"] = outside;
  }
}, 4_000);

test("a stopped herdr takes no further call, with its folder still there", async () => {
  const root = mkdtempSync(join(tmpdir(), "herdr-prompt-socket-"));
  let stopHerdr: (() => void) | undefined;
  try {
    const path = join(root, "herdr.sock");
    const connects = () => new Promise<boolean>((resolve) => {
      const call = connect(path, () => { call.destroy(); resolve(true); });
      call.on("error", () => resolve(false));
    });
    stopHerdr = await listenAsHerdr(path, () => undefined);
    expect(await connects()).toBe(true);
    stopHerdr();
    expect(await connects()).toBe(false);
  } finally {
    stopHerdr?.();
    rmSync(root, { recursive: true, force: true });
  }
});
