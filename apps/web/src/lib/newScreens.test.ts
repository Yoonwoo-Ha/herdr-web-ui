import { afterEach, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as first from "../../../../next/protocol/first.ts";
import { meant } from "../../../../next/protocol/old-link.ts";
import type { Workspace } from "../../../../next/protocol/v1.ts";
import { linkSearch, readLink, resolveLink } from "../../../../next/bridge/lib/deepLink.ts";
import { endVisit, leadTo, NAMES } from "./newScreens.ts";

it("has the names the new screens have", () => { expect(first).toMatchObject(NAMES); });

it("means the pane that these screens would open, also where a number was given to another one since", () => {
  const long = "A very long name of a workspace, longer than a link has room for", core = "ovis-3f0c-11";
  const workspaces = [["w1", "Shop"], ["w2", "Docs"], ["w9", "Café au lait"], ["w12", long], [core, "Shop two"]] as const;
  const panes = workspaces.flatMap(([id]) => [1, 2].map((pane) => ({ pane_id: `${id}:p${pane}`, workspace_id: id })));
  const today = { workspaces: workspaces.map(([workspace_id, label]) => ({ workspace_id, label })), panes, layouts: [] } as unknown as Parameters<typeof resolveLink>[0];
  const next = workspaces.map(([id, name]): Workspace => ({ kind: "workspace", id, name, panes: [`${id}:p1`, `${id}:p2`], tabs: [], branch: null } as unknown as Workspace));
  for (const [ws, pane] of [["w1-shop", "w1:p2"], ["w1-docs", "w1:p2"], ["w1-docs", "w2:p2"], ["w1-gone", "w1:p2"], ["w7-cafe-au-lait", "w7:p1"], ["w7-gone", "w1:p2"], ["w2", "w2:p7"], ["w1-shop", "w1:p7"], ["w12-a-very-long-name-of-a", "w12:p2"], [`${core}-shop`, `${core}:p2`], [`${core}-docs`, `${core}:p2`]] as const) {
    const search = `?${new URLSearchParams({ ws, pane })}`;
    expect([search, meant(next, pane, ws)]).toEqual([search, resolveLink(today, readLink(search)).pane!]);
  }
  expect(linkSearch({ ...readLink("?pane=w12%3Ap2"), workspace: "w12", workspaceSlug: "a-very-long-name-of-a" })).toContain("ws=w12-a-very-long-name-of-a");
});

it("is one app on a home screen with them: either page names the same manifest, name and icons", () => {
  const app = (page: string): string[] => (readFileSync(join(import.meta.dir, "../../../..", page), "utf8").match(/<(?:link|meta)\b[^>]*(?:rel="(?:manifest|icon|apple-touch-icon)"|name="(?:apple-|mobile-web-app)[^"]*")[^>]*>/g) ?? []).sort();
  expect(app("next/client/index.html")).toEqual(app("apps/web/index.html"));
  expect(app("next/client/index.html")).toHaveLength(7);
});

const were = new Map<string, PropertyDescriptor | undefined>();
const stand = (name: string, value: unknown): void => { if (!were.has(name)) were.set(name, Object.getOwnPropertyDescriptor(globalThis, name)); Object.defineProperty(globalThis, name, { value, configurable: true, writable: true }); };
afterEach(() => { for (const [name, was] of were) if (was) Object.defineProperty(globalThis, name, was); else Reflect.deleteProperty(globalThis, name); were.clear(); });

it("leads whoever came from the new screens for the settings back to them, and to the terminal of a sign-in that was begun there", () => {
  const kept = new Map<string, string>(), store = { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => { kept.set(key, value); }, removeItem: (key: string) => { kept.delete(key); } };
  stand("sessionStorage", store);
  stand("localStorage", { ...store, getItem: () => null });
  stand("location", new URL("https://pc.example/?settings=github"));
  stand("document", { querySelector: (what: string) => what.includes(NAMES.FIRST) ? {} : null, documentElement: { dataset: {} } });
  const ends = (): string | undefined => { let to: string | undefined; endVisit((address) => { to = address; }); return to; };
  // nobody came from there: today's screens show it themselves
  expect(leadTo("local", "w1:p4")).toBe(false);
  kept.set(NAMES.VISIT, "/pane/w1%3Ap2");
  expect(leadTo("local", "w1:p4")).toBe(true);
  expect(ends()).toBe("/?machine=local&pane=w1%3Ap4&view=terminal");
  kept.set(NAMES.VISIT, "/pane/w1%3Ap2");
  expect(leadTo("build box", "w1:p4")).toBe(true);
  expect(ends()).toBe("/?machine=build+box&pane=w1%3Ap4&view=terminal");
  // an address that anybody may have made leads nowhere but to this PC
  stand("location", new URL("https://pc.example/"));
  for (const elsewhere of ["//elsewhere.test/", "/\\elsewhere.test/", "https://elsewhere.test/", "/\t/elsewhere.test/", "/\n\\elsewhere.test/", "//", "/.//elsewhere.test/", "/a/..//elsewhere.test/"]) { kept.set(NAMES.VISIT, elsewhere); expect(ends()).toBe("/"); }
  // what only this page has does not lead back to it
  stand("location", new URL("https://pc.example/?settings=environments&section=account"));
  kept.set(NAMES.VISIT, "1");
  expect(ends()).toBe("/");
});
