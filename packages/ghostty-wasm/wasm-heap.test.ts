import { describe, expect, test } from "bun:test";
import { join } from "node:path";

import { GhosttyEngine } from "./engine.ts";
import { GhosttyModule } from "./module.ts";

const wasmPath = join(import.meta.dir, "ghostty-vt.wasm");
const wasm = await WebAssembly.compile(await Bun.file(wasmPath).arrayBuffer());

function makeModule(): GhosttyModule {
  return new GhosttyModule(new WebAssembly.Instance(wasm, { env: { log: () => {} } }));
}

function styledLines(count: number): Uint8Array {
  const parts: string[] = [];
  for (let i = 0; i < count; i++) {
    const r = (i * 37) % 256;
    const g = (i * 73) % 256;
    const b = (i * 109) % 256;
    parts.push(
      `\x1b[38;2;${r};${g};${b};48;2;${b};${r};${g}m` +
      `[${i}] \x1b]8;;https://example.com/${i}\x07row-${i}\x1b]8;;\x07\x1b[0m\r\n`,
    );
  }
  return new TextEncoder().encode(parts.join(""));
}

describe("packages/ghostty-wasm page heap and Kitty bounds", () => {
  test("recycles freed grown pages across pane churn in a shared wasm module", () => {
    const mod = makeModule();
    const heavy = styledLines(4000);
    const plain = new TextEncoder().encode("plain scrollback row with ordinary ascii text\r\n".repeat(6000));

    const panes: GhosttyEngine[] = [];
    for (let i = 0; i < 4; i++) {
      const engine = new GhosttyEngine(mod, 120, 40, { widths: "xterm", images: false, scrollbackBytes: 2 * 1024 * 1024 });
      engine.write(heavy);
      panes.push(engine);
    }
    const afterInitial = mod.exports.memory.buffer.byteLength;

    // Close and replace 2 panes across 3 cycles: freed grown pages must be coalesced and reused
    // for standard pages rather than stranding power-of-two linear memory slots.
    for (let cycle = 0; cycle < 3; cycle++) {
      for (let i = 0; i < 2; i++) panes.shift()!.dispose();
      for (let i = 0; i < 2; i++) {
        const engine = new GhosttyEngine(mod, 120, 40, { widths: "xterm", images: false, scrollbackBytes: 2 * 1024 * 1024 });
        engine.write(cycle % 2 === 0 ? plain : heavy);
        panes.push(engine);
      }
    }
    const afterChurn = mod.exports.memory.buffer.byteLength;
    for (const pane of panes) pane.dispose();

    // Linear memory must stay within 15% of the initial working set across churn cycles.
    expect(afterChurn).toBeLessThanOrEqual(afterInitial * 1.15);
  });

  test("caps Kitty image metadata count on wasm so tiny images cannot grow linear memory unboundedly", () => {
    const mod = makeModule();
    const engine = new GhosttyEngine(mod, 80, 24, { widths: "xterm", images: 64n * 1024n * 1024n, scrollbackBytes: 0 });
    const b64Pixel = Buffer.from([255, 0, 0, 255]).toString("base64");

    const batch = (from: number, to: number): Uint8Array => {
      const parts: string[] = [];
      for (let id = from; id <= to; id++) parts.push(`\x1b_Ga=t,f=32,s=1,v=1,i=${id},q=2;${b64Pixel}\x1b\\`);
      return new TextEncoder().encode(parts.join(""));
    };

    engine.write(batch(1, 4096));
    const afterCap = mod.exports.memory.buffer.byteLength;

    // Additional images beyond the 4096-entry wasm metadata cap must not keep growing linear memory.
    engine.write(batch(4097, 8192));
    const afterOverflow = mod.exports.memory.buffer.byteLength;
    engine.dispose();

    expect(afterOverflow - afterCap).toBeLessThanOrEqual(512 * 1024);
  });
});
