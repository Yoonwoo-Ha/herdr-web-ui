import { expect, it } from "bun:test";
import { arrival, groupNow } from "./earlier-link.ts";

const shows = (address: string): string => arrival(new URL(address, "https://pc.example").search);

it("knows the new screen of every link of today's that one can show", () => {
  expect([
    "/", "/index.html", "/?sidebar=shown", "/?machine=hatch&sidebar=shown",
    // an alert, a link that was copied, a bookmark from before links had a view
    "/?machine=local&ws=w1&pane=w1%3Ap2&view=chat", "/?machine=build%20box&ws=w1-shop&pane=w1%3Ap2&view=terminal", "/?pane=w1%3Ap2",
    "/?pane=w1%3Ap2&view=chat&file=notes%2Fa%20b.md",
    "/?ws=w1-shop", "/?machine=desk&pane=w1%3Ap2", "/?ws=w1-shop&pane=w1%3Ap2&settings=alerts",
  ].map((address) => shows(address))).toEqual([
    "/", "/", "/", "/pc/hatch/",
    "/pane/w1%3Ap2?ws=w1", "/pc/build%20box/pane/w1%3Ap2/terminal?ws=w1-shop", "/pane/w1%3Ap2",
    "/pane/w1%3Ap2/file/notes%2Fa%20b.md",
    "/?ws=w1-shop", "/pc/desk/pane/w1%3Ap2?ws=", "/pane/w1%3Ap2?ws=w1-shop&settings=alerts",
  ]);
});

it("leads to the PC of the browser's own account or pairings that a link names, whether the list has it or not", () => {
  const nas = "0123456789abcdef0123456789abcdef";
  expect(["&ws=w1-shop&pane=w1%3Ap2&view=terminal", "&pane=w1%3Ap2", "&new=workspace&cwd=%2Fsrv"].map((rest) => shows(`/?machine=shell-pc-${nas}${rest}`))).toEqual([`/pc/${nas}/pane/w1%3Ap2/terminal?ws=w1-shop`, `/pc/${nas}/pane/w1%3Ap2?ws=`, `/pc/${nas}/new?cwd=%2Fsrv`]);
});

it("opens the corresponding settings page, including its old names, and an empty workspace form", () => {
  expect(["menu", "alerts", "integrations", "environments", "devices", "about&section=updates"].map((page) => shows(`/?settings=${page}`))).toEqual([
    "/settings", "/settings/alerts", "/settings/agents", "/settings/devices", "/settings/devices", "/settings/about",
  ]);
  expect(shows("/?new=workspace")).toBe("/new");
  expect(shows("/?new=workspace&machine=home")).toBe("/pc/home/new");
  // what a link says goes with it, also one that the earlier form wrote while a pane stood under it
  expect(shows("/?new=workspace&cwd=%2Fsrv%2Fa+b&name=Fix&agent=codex&first=Go&machine=home")).toBe("/pc/home/new?cwd=%2Fsrv%2Fa+b&name=Fix&agent=codex&first=Go");
  expect(["/?ws=w2-shop&pane=w2%3Ap1&new=tab&agent=shell", "/?pane=w2%3Ap1&new=tab", "/?ws=&pane=w2%3Ap1&new=tab", "/?new=tab", "/?new=workspace&name=a&name=b"].map((address) => shows(address))).toEqual(["/new/w2-shop?agent=shell", "/new/w2", "/new/w2", "/new", "/new?name=a&name=b"]);
});

it("leads to the group of the settings that a link names, also where it has another name or page now, and over a pane", () => {
  expect([
    "chat&section=quick-replies", "chat&section=composer-more", "environments&section=remote", "about&section=plan-limits", "usage&section=accounts-claude", "agents&section=agent-claude", "about&section=herdr-update", "chat&section=file-viewer-more", "terminal&section=terminal-more",
  ].map((page) => shows(`/?settings=${page}`))).toEqual([
    "/settings/chat?at=composer", "/settings/chat?at=composer", "/settings/devices?at=devices", "/settings/usage", "/settings/usage?at=accounts", "/settings/models", "/settings/about", "/settings/chat?at=file-viewer", "/settings/terminal?at=terminal-more",
  ]);
  expect(shows("/?pane=w1%3Ap2&settings=chat&section=quick-replies")).toBe("/pane/w1%3Ap2?ws=&settings=chat&at=composer");
  expect(shows("/?settings=appearance&section=typography-more")).toBe("/settings/chat?at=file-viewer");
  expect(["quick-replies", "sidebar", "typography-more", "typography", "alert-pcs", "usage", "no-such"].map(groupNow)).toEqual(["composer", "sidebar-more", "file-viewer", "typography", "alert-pcs", "usage", "no-such"]);
  expect(shows("/?settings=appearance&section=alerts")).toBe("/settings/alerts");
});

it("opens a file in a page of its own, at its line and on its PC", () => {
  expect(["/?read=%2Fsrv%2Fa%20b.md&machine=local", "/?read=~%2Fa.ts%23L12&machine=hatch", `/?read=%2Fa.md&machine=shell-pc-${"f".repeat(32)}`, "/?read=+&machine=local", /* a name may end so */ "/?read=%2Fa.md+"].map((address) => shows(address))).toEqual(["/file/%2Fsrv%2Fa%20b.md", "/pc/hatch/file/~%2Fa.ts%23L12", `/pc/${"f".repeat(32)}/file/%2Fa.md`, "/", "/file/%2Fa.md%20"]);
});

it("opens a file that a link names by its whole path, also without a pane", () => {
  expect(["/?file=%2Fsrv%2Fa%20b.md", "/?machine=hatch&file=%2Fa.md&ws=w1", "/?file=C%3A%5Ca.md"].map((address) => shows(address))).toEqual(["/file/%2Fsrv%2Fa%20b.md", "/pc/hatch/file/%2Fa.md", "/file/C%3A%5Ca.md"]);
});

it("leads to the nearest screen where what a link names is gone", () => {
  expect(["/?settings=remote", "/?settings=about&section=about", "/?settings=about&section=plugins", "/?settings=agents&section=guide", "/?settings=chat&section=constructor", "/?settings=unknown", "/?new=window&cwd=%2Fsrv", "/?new=workspace&settings=usage", "/?new=workspace&file=%2Fa.md", "/?file=a.md", "/?file=%2Fa.md&settings=chat"].map((address) => shows(address))).toEqual([
    "/settings/devices", "/settings/about", "/settings/about", "/settings/agents", "/settings/chat", "/settings", "/", "/new", "/new", "/", "/settings/chat",
  ]);
});

it("leads to the page of the account, also over a pane", () => {
  expect(shows("/?settings=environments&section=account")).toBe("/settings/account");
  expect(shows("/?pane=w1%3Ap1&settings=environments&section=account")).toBe("/pane/w1%3Ap1?ws=&settings=account");
});
