import { expect, it } from "bun:test";
import type { Page } from "playwright-core";
import { recorded } from "./record.ts";

// it is read from /proc
it.skipIf(process.platform !== "linux")("tells of a page that gives no answer whether what draws it goes round without an end or waits", async () => {
  const draws = (code: string) => Bun.spawn([process.execPath, "-e", code, "--type=renderer"], { stdout: "pipe" }), all = [draws("console.log(1); for (;;) {}"), draws("console.log(1); setInterval(() => {}, 1e6);")];
  try {
    for (const one of all) await one.stdout.getReader().read();
    const told = await recorded([{ evaluate: () => new Promise(() => {}) } as unknown as Page]), shares = [...told.matchAll(/(\d+)% \(\d+\.\d s old\)/g)].map(([, share]) => Number(share)).sort((a, b) => a - b);
    expect(told).toMatch(/^page 1:\n  \| it does not answer\n  \| it is \d+\.\d s old\. /);
    expect(shares).toHaveLength(2);
    expect(shares[1]!).toBeGreaterThan(shares[0]! + 5);
  } finally { for (const one of all) one.kill("SIGKILL"); }
});
