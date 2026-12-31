import { afterAll, expect, it, spyOn } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fc } from "../protocol/property.test-helpers.ts";
import type { TerminalWord } from "../wire/v1.ts";
import { herdr } from "./herdr.ts";
import { HerdrLives } from "./herdr-lives.fixture.ts";
import { AGAIN, Terminals } from "./terminals.ts";
import { Turns } from "./turns.ts";

const folder = mkdtempSync(join(tmpdir(), "programs-"));
afterAll(() => { rmSync(folder, { recursive: true, force: true }); });
const file = (name: string, text: string, mode = 0o755): string => { const path = join(folder, name); writeFileSync(path, text, { mode }); return path; };

/** What stands where herdr's program is looked for, and what is told of it; on Windows, where it is asked in another way, nobody hears its last words. */
const MISSING = /^herdr could not be started\. Set OVIS_HERDR_BIN to its full path: (.+) is not there, or cannot be run$/, SILENT = /^herdr ended without showing this terminal$/;
const PROGRAMS: Readonly<Record<string, { path: string; says: RegExp; onWindows?: RegExp }>> = {
  "nothing": { path: join(folder, "none"), says: MISSING }, "nothing on the PATH": { path: "a-herdr-that-nobody-has", says: MISSING }, "a path of a shell": { path: "~/bin/herdr", says: MISSING },
  "a folder": { path: folder, says: MISSING }, "a file that may not be run": { path: file("closed", "#!/bin/sh\n", 0o644), says: MISSING }, "a text": { path: file("text", "herdr\n"), says: MISSING }, "a script that nothing runs": { path: file("lost", "#!/nowhere/sh\n"), says: MISSING },
  "another program": { path: file("other", "#!/bin/sh\n"), says: SILENT },
  "a herdr that does not fit": { path: file("old", "#!/bin/sh\nprintf '\\033[?1000lError: client protocol 16\\r\\nis older than server protocol 17\\n' >&2\nexit 1\n"), says: /^herdr ended without showing this terminal: Error: client protocol 16 is older than server protocol 17$/, onWindows: SILENT },
};

/** Somebody who opens the terminal, until they are told that it is over. */
interface Visitor { fit: "always" | "alone" | undefined; take: boolean; behind: boolean; may: boolean }
const visitor: fc.Arbitrary<Visitor> = fc.record({ fit: fc.constantFrom("always" as const, "alone" as const, undefined), take: fc.boolean(), behind: fc.boolean(), may: fc.boolean() });
const opens = (terminals: Terminals, viewer: string, { fit, take, behind, may }: Visitor): Promise<{ code: number | undefined; words: TerminalWord[] }> => new Promise((resolve) => {
  const words: TerminalWord[] = [], wired = terminals.connect("w1:p1", new URLSearchParams({ viewer, columns: "90", rows: "30", ...fit && { fit }, ...take && { take: "1" }, ...behind && { behind: "1" } }), may)!;
  wired.bind({ send: (said) => { if (typeof said === "string") words.push(JSON.parse(said) as TerminalWord); }, close: (code) => { wired.close(code); resolve({ code, words }); } });
});

it.skipIf(process.platform === "win32")("tells everybody who opens a terminal why herdr's program cannot show it, each time they come back, and writes that down once (#1012)", async () => {
  using lives = new HerdrLives();
  lives.open("/home/me/shop");
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  try {
    await fc.assert(fc.asyncProperty(fc.constantFrom(...Object.keys(PROGRAMS)), fc.boolean(), fc.array(fc.array(visitor, { minLength: 1, maxLength: 3 }), { minLength: 1, maxLength: 2 }), async (is, windows, visits) => {
      const { path, says, onWindows = says } = PROGRAMS[is]!, terminals = new Terminals(herdr(lives.socket, [path], windows), new Turns());
      warn.mockClear();
      try {
        for (const visit of visits) for (const { code, words } of await Promise.all(visit.map((one, n) => opens(terminals, `viewer ${n}`, one)))) {
          // it is tried again: herdr may be there by then
          expect([code, words.at(-1)]).toEqual([AGAIN, { type: "problem", why: expect.stringMatching(windows ? onWindows : says) }]);
          if (says === MISSING) expect((words.at(-1) as { why: string }).why).toContain(path);
        }
        expect(warn.mock.calls).toHaveLength(1);
      } finally { terminals.stop(); }
    }), { numRuns: 30, examples: [["nothing", false, [[{ fit: "always", take: false, behind: false, may: true }]]], ["nothing on the PATH", true, [[{ fit: "always", take: false, behind: false, may: true }]]]] });
  } finally { warn.mockRestore(); }
});
