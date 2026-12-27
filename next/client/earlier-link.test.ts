import { expect, it } from "bun:test";
import { arrival, type Known } from "./earlier-link.ts";

const known: Known = { listed: () => false, drafted: () => false, inApp: false };
const shows = (address: string, knows: Partial<Known> = {}): string | null => arrival(new URL(address, "https://pc.example").search, { ...known, ...knows });

it("knows the new screen of every link of today's that one can show", () => {
  expect([
    "/", "/index.html", "/?sidebar=shown", "/?machine=hatch&sidebar=shown",
    // an alert, a link that was copied, a bookmark from before links had a view
    "/?machine=local&ws=w1&pane=w1%3Ap2&view=chat", "/?machine=build%20box&ws=w1-shop&pane=w1%3Ap2&view=terminal", "/?pane=w1%3Ap2",
    "/?pane=w1%3Ap2&view=chat&file=notes%2Fa%20b.md",
    "/?ws=w1-shop", "/?machine=desk&pane=w1%3Ap2", "/?ws=w1-shop&pane=w1%3Ap2&settings=alerts",
  ].map((address) => shows(address))).toEqual([
    "/", "/", "/", "/",
    "/pane/w1%3Ap2?ws=w1", "/pc/build%20box/pane/w1%3Ap2/terminal?ws=w1-shop", "/pane/w1%3Ap2",
    "/pane/w1%3Ap2/file/notes%2Fa%20b.md",
    "/?ws=w1-shop", "/pc/desk/pane/w1%3Ap2?ws=", "/pane/w1%3Ap2?ws=w1-shop&settings=alerts",
  ]);
});

it("opens a PC of the browser's own account or pairings there once their list has it", () => {
  const [nas, desk] = ["0123456789abcdef0123456789abcdef", "f".repeat(32)] as const, to = (id: string) => shows(`/?machine=shell-pc-${id}&ws=w1-shop&pane=w1%3Ap2&view=terminal`, { listed: (server) => server === nas });
  expect([to(nas), to(desk)]).toEqual([`/pc/${nas}/pane/w1%3Ap2/terminal?ws=w1-shop`, null]);
});

it("opens the corresponding settings page, including its old names, and an empty workspace form", () => {
  expect(["menu", "alerts", "integrations", "environments", "devices", "about&section=updates"].map((page) => shows(`/?settings=${page}`))).toEqual([
    "/settings", "/settings/alerts", "/settings/agents", "/settings/devices", "/settings/devices", "/settings/about",
  ]);
  expect(shows("/?new=workspace")).toBe("/new");
  expect(shows("/?new=workspace&machine=home")).toBe("/pc/home/new");
  expect(shows("/?new=workspace", { drafted: (machine) => machine === "local" })).toBeNull();
});

it("leads to the group of the settings that a link names, also where it has another name or page now, and over a pane", () => {
  expect([
    "chat&section=quick-replies", "chat&section=composer-more", "environments&section=remote", "about&section=plan-limits", "usage&section=accounts-claude", "agents&section=agent-claude", "about&section=herdr-update",
  ].map((page) => shows(`/?settings=${page}`))).toEqual([
    "/settings/chat?at=quick-replies", "/settings/chat?at=composer", "/settings/devices?at=devices", "/settings/usage", "/settings/usage?at=accounts", "/settings/models", "/settings/about",
  ]);
  expect(shows("/?pane=w1%3Ap2&settings=chat&section=quick-replies")).toBe("/pane/w1%3Ap2?ws=&settings=chat&at=quick-replies");
  expect(shows("/?settings=appearance&section=alerts", { inApp: true })).toBeNull();
});

it("keeps the app's native alert switch available on a PC's page", () => {
  expect(shows("/?settings=alerts", { inApp: true })).toBeNull();
  expect(shows("/?pane=w1%3Ap1&settings=alerts", { inApp: true })).toBeNull();
  expect(shows("/?settings=terminal", { inApp: true })).toBe("/settings/terminal");
});

it("leaves to today's screens what only those have", () => {
  for (const address of ["/?settings=environments&section=account", "/?settings=remote", "/?settings=about&section=about", "/?settings=about&section=plugins", "/?settings=agents&section=guide", "/?settings=chat&section=constructor", "/?settings=unknown", "/?new=workspace&cwd=%2Fsrv", "/?new=workspace&agent=shell", "/?new=tab&ws=w1", "/?read=%2Fa.md&machine=local", "/?file=%2Fa.md", "/?machine=shell-pc-0123456789abcdef0123456789abcdef&pane=w1%3Ap2"])
    expect([address, shows(address)]).toEqual([address, null]);
});

