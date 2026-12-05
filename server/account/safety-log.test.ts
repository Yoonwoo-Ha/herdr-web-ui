import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SafetyLog } from "./safety-log.ts";

test("cached state() projection and arrays are frozen against caller mutation", () => {
    const dir = mkdtempSync(join(tmpdir(), "legacy-log-"));
    const log = SafetyLog.open(dir);
    try {
    const state = log.state();
    expect(log.state()).toBe(state);
    expect(() => { (state.blocks as unknown[]).push({}); }).toThrow(TypeError);
    expect(() => { (state as { locked: boolean }).locked = true; }).toThrow(TypeError);
    expect(log.state().blocks).toHaveLength(0);
    expect(log.state().locked).toBe(false);
    } finally { log.close(); rmSync(dir, { recursive: true, force: true }); }
  });
