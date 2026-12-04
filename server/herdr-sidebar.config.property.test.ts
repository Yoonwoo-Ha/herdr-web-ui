import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { paneTokenValues } from "../shared/pane-tokens.ts";
import { fc } from "../shared/property.test-helpers.ts";
import { agentRowTokens, HerdrSidebarConfig } from "./herdr-sidebar.ts";

test("line-start BOMs on TOML config lines do not change custom sidebar rows (#1722)", () => {
  const root = process.env["TMPDIR"];
  if (!root) throw new Error("Set TMPDIR for the isolated config fixture");
  const dir = mkdtempSync(join(root, "ovis-property-sidebar-"));
  try {
    const path = join(dir, "config.toml");
    const names = fc.uniqueArray(fc.nat(99), { minLength: 1, maxLength: 6 });
    fc.assert(fc.property(names, fc.constantFrom("\n", "\r\n"), fc.boolean(), (ids, newline, markHeader) => {
      const row = ids.map((id) => `$item${id}`);
      writeFileSync(path, [`# custom rows`, `${markHeader ? "\uFEFF" : ""}[ui.sidebar.agents]`, `\uFEFFrows = [${JSON.stringify(row)}]`].join(newline));
      expect(new HerdrSidebarConfig(path).get()?.rows?.map(({ name }) => name)).toEqual(ids.map((id) => `item${id}`));
    }));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a token is placed at its first visible occurrence, not its first hidden slot (#1402)", () => {
  const repeats = fc.array(fc.boolean(), { minLength: 1, maxLength: 8 });
  fc.assert(fc.property(repeats, fc.nat(), (before, payload) => {
    const value = `value-${payload}`;
    const hidden = { token: "$target", rules: [{ equals: value, hide: true }] };
    const row = [...before.map((visible, index) => visible ? `$marker${index}` : hidden), hidden, "$target", "$target"];
    const layout = agentRowTokens({ ui: { sidebar: { agents: { rows: [row] } } } });
    const markers = before.flatMap((visible, index) => visible ? [[`marker${index}`, `Marker ${index}`]] : []);
    expect(paneTokenValues(layout, null, Object.fromEntries([...markers, ["target", value]]))).toEqual([
      ...before.flatMap((visible, index) => visible ? [`Marker ${index}`] : []), value,
    ]);
  }));
});
