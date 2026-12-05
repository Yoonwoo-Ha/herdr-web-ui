import { expect, test } from "bun:test";
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fc } from "../shared/property.test-helpers.ts";
import { capturePiDeliveryAnchor, matchPiDeliveries, piRecordText } from "./pi-delivery.ts";

const stamp = Date.UTC(2026, 9, 24);
const session = "0b8e6f0e-8d3f-4c1a-9a53-6c2b7a1d9e42";
const entry = (id: string, parentId: string | null, role: string, text: string, timestamp = stamp + 1) => JSON.stringify({
  type: "message", id, parentId, timestamp: new Date(timestamp).toISOString(),
  message: { role, content: [{ type: "text", text }], timestamp },
}) + "\n";

function withBranch(run: (path: string, anchor: NonNullable<ReturnType<typeof capturePiDeliveryAnchor>>) => void): void {
  const root = mkdtempSync(join(tmpdir(), "ovis-pi-parser-property-"));
  try {
    const path = join(root, "session.jsonl");
    writeFileSync(path, JSON.stringify({ type: "session", version: 3, id: session, timestamp: new Date(stamp).toISOString(), cwd: root }) + "\n"
      + entry("base", null, "assistant", "Working"));
    const captured = capturePiDeliveryAnchor(path);
    if (captured === null) throw new Error("Expected a readable Pi branch");
    run(path, { ...captured, at: stamp });
  } finally { rmSync(root, { recursive: true, force: true }); }
}

test("a Pi receipt ignores identical text stamped before the capture even if it was appended after it (#2323)", () => {
  fc.assert(fc.property(fc.integer({ min: 1, max: 59_000 }), (delta) => {
    withBranch((path, anchor) => {
      const candidate = { id: "receipt", text: "repeat", anchor };
      appendFileSync(path, entry("earlier", "base", "user", "repeat", stamp - delta));
      expect(matchPiDeliveries(path, [candidate]).consumed).toEqual([]);
      appendFileSync(path, entry("own", "earlier", "user", "repeat", stamp + delta));
      expect(matchPiDeliveries(path, [candidate]).consumed).toEqual(["receipt"]);
    });
  }));
});

test("Pi confirms expanded skill requests without blocking the later receipt (#2659)", () => {
  fc.assert(fc.property(fc.integer(), (value) => {
    withBranch((path, anchor) => {
      const request = `check file ${value}`;
      const skill = `<skill name="review" location="/s/review/SKILL.md">\nReferences are relative to /s/review.\n\nReview.\n</skill>\n\n${request}`;
      appendFileSync(path, entry("skill", "base", "user", skill) + entry("own", "skill", "user", "continue"));
      expect(matchPiDeliveries(path, [
        { id: "first", text: `/skill:review ${request}`, anchor },
        { id: "second", text: "continue", anchor },
      ]).consumed).toEqual(["first", "second"]);
    });
  }));
});

test("Pi confirms multiline pastes independent of terminal line endings (#2686)", () => {
  fc.assert(fc.property(fc.array(fc.integer(), { minLength: 2, maxLength: 6 }), fc.constantFrom("\r", "\r\n"), (values, end) => {
    withBranch((path, anchor) => {
      const lines = values.map((value) => `file ${value}`);
      appendFileSync(path, entry("own", "base", "user", lines.join("\n")));
      expect(matchPiDeliveries(path, [{ id: "own", text: piRecordText(lines.join(end)), anchor }]).consumed).toEqual(["own"]);
    });
  }));
});
