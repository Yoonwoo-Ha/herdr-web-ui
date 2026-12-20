import { afterAll, describe, expect, it } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { flatModelWindows, modelCatalogFingerprint, readModelCatalogText } from "./model-catalog.ts";
import { cmdContextWindow } from "../cmd/cmd.ts";
import { piContextWindow } from "../pi/pi-models.ts";

const root = mkdtempSync(join(tmpdir(), "herdr-model-catalog-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe("shared model catalog primitives", () => {
  it("projects only valid positive flat-list windows and keeps the last valid duplicate", () => {
    expect(flatModelWindows([
      { id: "kept", contextWindow: 32_000 },
      null,
      "bad entry",
      [],
      { id: "missing-window" },
      { id: "zero", contextWindow: 0 },
      { id: "negative", contextWindow: -1 },
      { id: "infinite", contextWindow: Number.POSITIVE_INFINITY },
      { id: "text", contextWindow: "64000" },
      { id: "kept", contextWindow: 64_000 },
      { id: "kept", contextWindow: NaN },
      { id: 1, contextWindow: 128_000 },
    ])).toEqual(new Map([["kept", 64_000]]));
    expect(flatModelWindows({ models: [{ id: "nested", contextWindow: 1 }] })).toEqual(new Map());
  });

  it("accepts text at the byte limit, rejects a larger or non-regular file, and preserves BOM/JSONC bytes", () => {
    const exact = join(root, "exact.json");
    writeFileSync(exact, "\uFEFF{ // comment\n \"models\": [], }\n");
    const content = readModelCatalogText(exact, Buffer.byteLength("\uFEFF{ // comment\n \"models\": [], }\n"));
    expect(content).toBe("\uFEFF{ // comment\n \"models\": [], }\n");
    expect(readModelCatalogText(exact, Buffer.byteLength(content ?? "") - 1)).toBeNull();

    const dir = join(root, "catalog-dir");
    mkdirSync(dir);
    expect(readModelCatalogText(dir, 1024)).toBeNull();
  });

  it("uses the same mtime/ctime/size fingerprint for a given stat", () => {
    const path = join(root, "fingerprint.json");
    writeFileSync(path, "{}");
    const first = modelCatalogFingerprint(statSync(path));
    expect(first).toBe(`${statSync(path).mtimeMs}:${statSync(path).ctimeMs}:${statSync(path).size}`);
    writeFileSync(path, "{\"models\":[]}");
    expect(modelCatalogFingerprint(statSync(path))).not.toBe(first);
  });

  it("keeps Command Code JSON and pi JSONC parsing and the commandcode provider distinct", () => {
    const commandPath = join(root, "command-models.json");
    writeFileSync(commandPath, "\uFEFF{\"models\":[{\"id\":\"cmd-model\",\"contextWindow\":32000}]}\n");
    expect(cmdContextWindow("cmd-model", commandPath)).toBe(32_000);

    const jsoncPath = join(root, "command-models-jsonc.json");
    writeFileSync(jsoncPath, `\uFEFF{ // pi's provider cache accepts JSONC\n  "models": [{ "id": "pi-model", "contextWindow": 64000, },],\n}\n`);
    expect(cmdContextWindow("pi-model", jsoncPath)).toBeNull();

    const agentDir = join(root, "pi-agent");
    mkdirSync(agentDir);
    writeFileSync(join(agentDir, "commandcode-models.json"), `\uFEFF{\n  // commandcode cache's flat model list\n  "models": [{ "id": "pi-model", "contextWindow": 64000, },],\n}\n`);
    expect(piContextWindow("pi-model", "commandcode", agentDir)).toBe(64_000);
    expect(piContextWindow("pi-model", "other-provider", agentDir)).toBeNull();
  });
});
