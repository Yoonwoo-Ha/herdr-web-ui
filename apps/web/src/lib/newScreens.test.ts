import { afterEach, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as first from "../../../../next/protocol/first.ts";
import { meant } from "../../../../next/protocol/old-link.ts";
import type { Workspace } from "../../../../next/protocol/v1.ts";
import { linkSearch, readLink, resolveLink } from "../../../../next/bridge/lib/deepLink.ts";
import { endVisit, leadTo, NAMES, newAddress, openNew, spoken } from "./newScreens.ts";

const shows = (address: string): string | null => newAddress(new URL(address, "https://pc.example"));

it("has the names the new screens have", () => { expect(first).toMatchObject(NAMES); });

it("knows the new screen of every link of today's that one can show", () => {
  expect([
    "/", "/index.html", "/?sidebar=shown", "/?machine=hatch&sidebar=shown",
    // an alert, a link that was copied, a bookmark from before links had a view
    "/?machine=local&ws=w1&pane=w1%3Ap2&view=chat", "/?machine=build%20box&ws=w1-shop&pane=w1%3Ap2&view=terminal", "/?pane=w1%3Ap2",
    "/?pane=w1%3Ap2&view=chat&file=notes%2Fa%20b.md",
    "/?ws=w1-shop", "/?machine=desk&pane=w1%3Ap2", "/?ws=w1-shop&pane=w1%3Ap2&settings=alerts",
  ].map(shows)).toEqual([
    "/next/", "/next/", "/next/", "/next/",
    "/next/pane/w1%3Ap2?ws=w1", "/next/pc/build%20box/pane/w1%3Ap2/terminal?ws=w1-shop", "/next/pane/w1%3Ap2",
    "/next/pane/w1%3Ap2/file/notes%2Fa%20b.md",
    "/next/?ws=w1-shop", "/next/pc/desk/pane/w1%3Ap2?ws=", "/next/pane/w1%3Ap2?ws=w1-shop&settings=alerts",
  ]);
});

it("opens a PC of the browser's own account or pairings there once their list has it", () => {
  const [nas, desk] = ["0123456789abcdef0123456789abcdef", "f".repeat(32)] as const, to = (id: string) => newAddress(new URL(`/?machine=shell-pc-${id}&ws=w1-shop&pane=w1%3Ap2&view=terminal`, "https://pc.example"), (server) => server === nas);
  expect([to(nas), to(desk)]).toEqual([`/next/pc/${nas}/pane/w1%3Ap2/terminal?ws=w1-shop`, null]);
});

it("opens the new screens first only for a language that they have", () => {
  const first = (language: string | undefined, ...browser: string[]): boolean => spoken(language === undefined ? null : JSON.stringify({ language }), browser);
  expect([first(undefined, "ko-KR", "en"), first(undefined, "fr-FR"), first("en", "ja-JP"), first("system", "en-US", "ja")]).toEqual([true, true, true, true]);
  expect([first(undefined, "ja-JP", "en"), first("zh", "en-US"), first("system", "fr", "zh-TW"), spoken("{", ["ja"])]).toEqual([true, true, true, true]);
});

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

it("opens the corresponding settings page, including its old names, and an empty workspace form", () => {
  expect(["menu", "alerts", "integrations", "environments", "devices", "about&section=updates"].map((page) => shows(`/?settings=${page}`))).toEqual([
    "/next/settings", "/next/settings/alerts", "/next/settings/agents", "/next/settings/devices", "/next/settings/devices", "/next/settings/about",
  ]);
  expect(shows("/?new=workspace")).toBe("/next/new");
  expect(shows("/?new=workspace&machine=home")).toBe("/next/pc/home/new");
  stand("sessionStorage", { getItem: (key: string) => key === "ovis:new-session-draft:\nlocal\nworkspace" ? "draft" : null });
  expect(shows("/?new=workspace")).toBeNull();
});

it("keeps the app's native alert switch available on a PC's page", () => {
  stand("Capacitor", { isNativePlatform: () => true });
  expect(shows("/?settings=alerts")).toBeNull();
  expect(shows("/?pane=w1%3Ap1&settings=alerts")).toBeNull();
  expect(shows("/?settings=terminal")).toBe("/next/settings/terminal");
});

it("leaves to today's screens what only those have", () => {
  for (const address of ["/?settings=environments&section=account", "/?settings=remote", "/?settings=about&section=about", "/?settings=unknown", "/?pane=w1%3Ap2&settings=usage&section=plan-limits", "/?new=workspace&cwd=%2Fsrv", "/?new=workspace&agent=shell", "/?new=tab&ws=w1", "/?read=%2Fa.md&machine=local", "/?pair=123456", "/?file=%2Fa.md", "/#auth=secret", "/?pane=w1%3Ap2#auth=secret", "/#offer=x", "/callback?code=1&state=2", "/?machine=shell-pc-0123456789abcdef0123456789abcdef&pane=w1%3Ap2", "/s/0123456789abcdef0123456789abcdef/"])
    expect([address, shows(address)]).toEqual([address, null]);
});

it("is one app on a home screen with them: either page names the same manifest, name and icons", () => {
  const app = (page: string): string[] => (readFileSync(join(import.meta.dir, "../../../..", page), "utf8").match(/<(?:link|meta)\b[^>]*(?:rel="(?:manifest|icon|apple-touch-icon)"|name="(?:apple-|mobile-web-app)[^"]*")[^>]*>/g) ?? []).sort();
  expect(app("next/client/index.html")).toEqual(app("apps/web/index.html"));
  expect(app("next/client/index.html")).toHaveLength(7);
});

const were = new Map<string, PropertyDescriptor | undefined>();
const stand = (name: string, value: unknown): void => { if (!were.has(name)) were.set(name, Object.getOwnPropertyDescriptor(globalThis, name)); Object.defineProperty(globalThis, name, { value, configurable: true, writable: true }); };
afterEach(() => { for (const [name, was] of were) if (was) Object.defineProperty(globalThis, name, was); else Reflect.deleteProperty(globalThis, name); were.clear(); });

it("keeps a useful Back entry when the earlier address would stay open", () => {
  const went: string[] = [];
  stand("navigator", { languages: ["en"] });
  stand("document", { querySelector: (what: string) => what.includes(NAMES.FIRST) ? {} : null, documentElement: { dataset: {} } });
  stand("location", Object.assign(new URL("https://pc.example/?settings=environments&section=account"), { assign: (url: string) => went.push(url) }));
  openNew(() => { throw new Error("The account page would not forward"); });
  expect(went).toEqual(["/next/"]);
});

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
  expect(ends()).toBe("/next/pane/w1%3Ap4/terminal");
  kept.set(NAMES.VISIT, "/pane/w1%3Ap2");
  expect(leadTo("build box", "w1:p4")).toBe(true);
  expect(ends()).toBe("/next/pc/build%20box/pane/w1%3Ap4/terminal?ws=");
});
