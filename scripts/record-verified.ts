import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { refuseHeavyHere } from "./no-heavy-here.ts";
import { repo } from "./source-scan.ts";

type Suite = "pending-lease" | "attach-join" | "relay-mux" | "status-collector" | "turn-gate";
type PinFile = `.claude/skills/verify-${Suite}/pins.json`;

/** Each exploration gets its own heap and globals. A failed negative control also returns nonzero. */
export function recordVerified(path: PinFile, compute: () => Record<string, string>, cwd = repo): void {
  refuseHeavyHere(`record ${path}`);
  const pins = () => JSON.stringify(compute(), null, 2) + "\n";
  const before = pins();
  const run = (args: string[], capture = false) => {
    const proc = Bun.spawnSync([process.execPath, ...args], { cwd, stdout: capture ? "pipe" : "inherit", stderr: "inherit" });
    if (!proc.success) throw new Error(`Verification failed at ${args.join(" ")}`);
    return proc.stdout?.toString().trim() ?? "";
  };
  if (path === ".claude/skills/verify-pending-lease/pins.json") {
    run(["scripts/verify-tla.ts", "pending"]);
  } else {
    const check = join(dirname(path), "check.ts");
    const cases = run([check, "--list"], true).split(/\r?\n/);
    if (cases.some(name => !/^[\w][\w-]*$/.test(name)) || !cases.some(name => name.startsWith("broken-"))
      || !cases.some(name => !name.startsWith("broken-")) || new Set(cases).size !== cases.length) {
      throw new Error(`Missing or invalid verification cases in ${check}`);
    }
    for (const name of cases) run([check, name]);
  }
  if (pins() !== before) throw new Error(`Covered source changed while verifying ${path}`);
  writeFileSync(join(cwd, path), before);
}
