import { expect, test } from "bun:test";
import { fc } from "../../shared/property.test-helpers.ts";
import { passingFolder } from "./recent-directories.ts";

test("a linked checkout excludes itself and descendants but not a sibling that shares its path prefix (#844)", () => {
  fc.assert(fc.property(fc.nat(), fc.nat(), fc.boolean(), fc.boolean(), (repo, child, windows, backslashes) => {
    const root = `${windows ? "C:/work" : "/work"}/repo-${repo}`;
    const render = (path: string) => windows && backslashes ? path.replaceAll("/", "\\") : path;
    expect(passingFolder(render(`${root}/`), [root])).toBe(true);
    expect(passingFolder(`${root}/child-${child}`, [render(`${root}/`)])).toBe(true);
    expect(passingFolder(render(`${root}-sibling/child-${child}`), [root])).toBe(false);
  }));
});
