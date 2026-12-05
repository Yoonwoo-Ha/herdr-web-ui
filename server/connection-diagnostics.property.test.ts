import { expect, test } from "bun:test";
import { fc } from "../shared/property.test-helpers.ts";
import { ConnectionDiagnostics } from "./connection-diagnostics.ts";

test("after capacity pressure, only peers with the most recent failures still report recovery (#1838)", () => {
  fc.assert(fc.property(
    fc.array(fc.nat({ max: 127 }), { maxLength: 32 }),
    fc.integer({ min: 1, max: 16 }),
    (repeated, extra) => {
      const recovered: string[] = [];
      const diagnostics = new ConnectionDiagnostics("machine.local", (line) => {
        const record: unknown = JSON.parse(line);
        if (record && typeof record === "object" && "event" in record && record.event === "machine.local.recovered"
          && "operation" in record && typeof record.operation === "string") recovered.push(record.operation);
      }, () => 0, () => 0);
      const keys = Array.from({ length: 128 + extra }, (_, index) => `peer.${index}`);
      const failures = [...keys.slice(0, 128), "peer.0", ...repeated.map((index) => `peer.${index}`), ...keys.slice(128)];
      for (const key of failures) diagnostics.failed(key, "timeout", { operation: key });
      for (const key of keys) diagnostics.recovered(key, { operation: key });
      const recent = new Set([...new Set([...failures].reverse())].slice(0, 128));
      expect(recovered).toEqual(keys.filter((key) => recent.has(key)));
    },
  ));
});
