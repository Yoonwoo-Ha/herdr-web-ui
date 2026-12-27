import { expect, test } from "bun:test";
import { fc } from "../../../packages/protocol/property.test-helpers.ts";
import { linkSearch, readLink } from "./deepLink.ts";

const name = fc.string({ unit: fc.constantFrom("a", "Z", "7", "한", "字", "é", "+", "&", "#", "%"), minLength: 1, maxLength: 12 });

test("an absolute file link round-trips its PC and path without a pane (#823)", () => {
  fc.assert(fc.property(name, name, fc.constantFrom("/docs/", "D:/docs/", "D:\\docs\\"), (machine, basename, root) => {
    const link = { machine: `pc-${encodeURIComponent(machine)}`, workspace: null, pane: null, view: null, settings: null, file: `${root}${basename} notes.md` };
    expect(readLink(linkSearch(link))).toMatchObject(link);
  }));
});

test("a new workspace link retains a local WSL folder across URL encoding (#3671)", () => {
  fc.assert(fc.property(name, fc.constantFrom("//wsl$/", "\\\\wsl.localhost\\", "//WSL.LOCALHOST/"), (child, root) => {
    const separator = root.endsWith("/") ? "/" : "\\";
    const cwd = `${root}Ubuntu${separator}${child} project`;
    const query = new URLSearchParams({ new: "workspace", cwd });
    expect(readLink(query.toString()).create?.cwd).toBe(cwd);
  }));
});
