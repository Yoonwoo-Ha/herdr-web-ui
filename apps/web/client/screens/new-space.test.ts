import { expect, test } from "bun:test";
import type { Entity } from "../../../../packages/wire/v1.ts";
import type { PcView } from "../pc.ts";
import { folderFor } from "./new-space-parts.ts";

function makePc(address: string, entities: readonly [string, Entity][]): PcView {
  return {
    id: address ? "remote" : null,
    name: address ? "Remote" : "Local",
    address,
    connection: "live",
    watch: false,
    brief: false,
    seen: 1,
    entities: new Map(entities),
  };
}

test("inherits the focused pane folder on the same PC, and falls back to home otherwise", () => {
  const local = makePc("", [
    ["pane:p1", { kind: "pane", id: "p1", title: "Shell", agent: null, folder: "/home/me/shop", status: "idle" }],
    ["pane:p2", { kind: "pane", id: "p2", title: "No folder", agent: null, folder: "", status: "idle" }],
  ]);
  const mini = makePc("/pc/mini", [
    ["pane:m1", { kind: "pane", id: "m1", title: "Mini", agent: null, folder: "/Users/me/work", status: "idle" }],
  ]);

  expect(folderFor(local, "|p1")).toBe("/home/me/shop");
  expect(folderFor(local, "|p2")).toBe("~");
  expect(folderFor(local, "/pc/mini|m1")).toBe("~");
  expect(folderFor(local, undefined)).toBe("~");
  expect(folderFor(mini, "/pc/mini|m1")).toBe("/Users/me/work");
  expect(folderFor(mini, "|p1")).toBe("~");
});
