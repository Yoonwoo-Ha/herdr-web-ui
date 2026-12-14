import { describe, expect, it } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { serialBrowserScripts } from "./ci-browser-parallel.ts";
import { partUnits, scriptPart, type PartRun } from "./script-parts.ts";

const part = (value: string) => ({ OVIS_SCRIPT_PART: value });
const run = (): PartRun => ({ asked: 0, taken: 0 });

describe("a script's parts", () => {
  it("run a whole script when no part is named", () => {
    expect(scriptPart({})).toBeNull();
    expect(scriptPart({ OVIS_SCRIPT_PART: "" })).toBeNull();
    const units = partUnits({}, run());
    expect(units.own(["a", "b", "c"])).toEqual(["a", "b", "c"]);
    expect([units.next(), units.next()]).toEqual([true, true]);
  });

  it("refuse a part that is not k/n of two or more", () => {
    for (const value of ["1", "0/3", "4/3", "1/1", "a/b", "1/3 ", "-1/3", "1.5/3"]) expect(() => scriptPart(part(value)), value).toThrow("OVIS_SCRIPT_PART");
    expect(scriptPart(part("2/3"))).toEqual({ index: 1, total: 3 });
  });

  it("give every unit to exactly one part, by a list or one at a time, in the same way", () => {
    const units = Array.from({ length: 11 }, (_, index) => `unit ${index}`);
    for (let total = 2; total <= 6; total++) {
      const listed = Array.from({ length: total }, (_, index) => partUnits(part(`${index + 1}/${total}`), run()).own(units));
      expect(listed.flat().sort()).toEqual([...units].sort());
      for (const share of listed) expect(share.length).toBeGreaterThan(0);
      const asked = Array.from({ length: total }, (_, index) => {
        const mine = partUnits(part(`${index + 1}/${total}`), run());
        return units.filter(() => mine.next());
      });
      expect(asked).toEqual(listed);
    }
  });

  it("split in one place per run, and count what the run took", () => {
    const whole = run();
    partUnits({}, whole).next();
    partUnits({}, whole).next();
    expect(whole).toEqual({ asked: 0, taken: 2 });
    const second = run();
    const units = partUnits(part("2/2"), second);
    expect([units.next(), units.next(), units.next()]).toEqual([false, true, false]);
    expect(second).toEqual({ asked: 1, taken: 1 });
    expect(() => partUnits(part("2/2"), second)).toThrow("in one place");
  });
});

describe("the lane's part entries", () => {
  const scripts = join(import.meta.dir);
  const entries = readdirSync(scripts).filter((file) => file.endsWith(".ts") && !file.endsWith(".test.ts")).flatMap((file) => {
    const match = /^await (?:runOnOwnHerdr\("[^"]+", \(\) => )?runScriptPart\((\d+), (\d+), \(\) => import\("\.\/([\w.-]+\.ts)"\)\)\)?;$/m.exec(readFileSync(join(scripts, file), "utf8"));
    return match ? [{ file: `scripts/${file}`, part: Number(match[1]), total: Number(match[2]), script: `scripts/${match[3]}` }] : [];
  });
  const listed = serialBrowserScripts();

  it("are all there for each script, each in the lane, and the script itself is not", () => {
    expect(entries.length).toBeGreaterThan(0);
    const byScript = Map.groupBy(entries, (entry) => entry.script);
    for (const [script, parts] of byScript) {
      const total = parts[0]!.total;
      expect(parts.map((entry) => entry.total), script).toEqual(parts.map(() => total));
      expect(parts.map((entry) => entry.part).sort((a, b) => a - b), script).toEqual(Array.from({ length: total }, (_, index) => index + 1));
      for (const entry of parts) expect(listed, entry.file).toContain(entry.file);
      expect(listed, `${script} runs as its parts`).not.toContain(script);
      // the stem and the kind of the script it runs, so the lane's rules by name (a demo script, a surface) hold for a part
      const [, stem, kind] = /^scripts\/(.+?)-((?:demo-)?regression|browser-qa)\.ts$/.exec(script)!;
      for (const entry of parts) expect(entry.file).toBe(`scripts/${stem}-part${entry.part}-${kind}.ts`);
    }
  });

  it("run a script that asks for its units", () => {
    for (const script of new Set(entries.map((entry) => entry.script))) {
      expect(asksForUnits(script), `${script} or a file it imports calls partUnits()`).toBe(true);
    }
  });
});

/** Whether `script` or a script file it imports, through any chain of relative imports, calls partUnits(). */
function asksForUnits(script: string, seen = new Set<string>()): boolean {
  if (seen.has(script)) return false;
  seen.add(script);
  const text = readFileSync(join(import.meta.dir, "..", script), "utf8");
  if (/\bpartUnits\(\)/.test(text)) return true;
  return [...text.matchAll(/from "\.\/([\w.-]+\.ts)"|import\("\.\/([\w.-]+\.ts)"\)/g)].some((match) => asksForUnits(`scripts/${match[1] ?? match[2]}`, seen));
}
