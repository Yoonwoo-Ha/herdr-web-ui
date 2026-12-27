import { afterEach, beforeEach, expect, test } from "bun:test";
import { act, createElement } from "react";
import { openPage, type Page } from "../lib/page.fixture.ts";

import { FileViewer } from "./FileViewer.tsx";
import type { FileInfo } from "../../../../packages/protocol/files.ts";
import { keepScripts } from "../lib/pageScripts.ts";
import { SettingsProvider } from "../lib/settings.ts";
import { nativeTransport, setTransport, type Transport } from "../../../../next/bridge/lib/transport.ts";

let page: Page;

beforeEach(() => {
  page = openPage("http://localhost/s/shell/");
  Object.defineProperty(page.window.navigator, "languages", { configurable: true, value: ["en"] });
});

afterEach(async () => {
  await page.close();
  setTransport(nativeTransport);
});

const file = (name: string): FileInfo => ({ path: `/w/${name}`, name, size: 64, modified: "2026-11-11T00:00:00Z", mime: "text/html", kind: "text" });
const HTML = "<!doctype html><body><h1>report</h1><script>document.title = 'ran'</script></body>";

function pc(kind: Transport["kind"]): Transport {
  return {
    ...nativeTransport,
    kind,
    fetch: async (input) => {
      const url = new URL(String(input), "https://ovis.test");
      if (url.pathname.endsWith("/fs/stat")) return Response.json(file(String(url.searchParams.get("path")).split("/").pop()!));
      return new Response(HTML, { headers: { "content-type": "text/html" } });
    },
  };
}

/** the whole page: the popup is drawn outside the container */
const drawn = () => page.container.ownerDocument.body;
const frames = () => [...drawn().querySelectorAll<HTMLIFrameElement>("iframe")];
const button = (label: string) => [...drawn().querySelectorAll("button")].filter((node) => node.textContent === label);
const press = async (label: string): Promise<void> => {
  const [item] = button(label);
  if (!item) throw new Error(`Missing ${label} button`);
  await act(async () => item.click());
};
const shown = () => drawn().textContent;
async function until(done: () => boolean): Promise<void> {
  await act(async () => {});
  expect(done()).toBe(true);
}
async function view(transport: Transport, path: string, place: { page?: boolean; pane?: boolean; revision?: number } = { page: true }): Promise<void> {
  setTransport(transport);
  await page.render(createElement(SettingsProvider, { children: createElement(FileViewer, { path, paneId: null, onClose() {}, ...place }) }));
  await until(() => frames().length === 1);
}

test("an HTML page is framed without its scripts until Run scripts, in a frame of its own for each; the same file keeps them through Source and back", async () => {
  await view(pc("native"), "/w/report.html");
  const still = frames()[0]!;
  expect([still.getAttribute("sandbox"), still.getAttribute("data-page-scripts")]).toEqual(["", "off"]);
  expect(String(still.getAttribute("src"))).toContain("render=1");
  expect(shown()).toContain("Scripts in this page are off.");
  expect(button("Run scripts")).toHaveLength(1);

  await press("Run scripts");
  await until(() => frames()[0]?.getAttribute("data-page-scripts") === "on");
  expect(frames()[0]!.getAttribute("sandbox")).toBe("allow-scripts");
  expect(frames()[0]).not.toBe(still);
  expect(shown()).not.toContain("Scripts in this page are off.");

  await press("Source");
  await until(() => frames().length === 0);
  await press("Page");
  await until(() => frames().length === 1);
  // Then it still runs: the choice is the file's for as long as this viewer is open
  expect(frames()[0]!.getAttribute("sandbox")).toBe("allow-scripts");
});

test("another file, and the same file in a viewer opened anew, start without their scripts", async () => {
  await view(pc("native"), "/w/report.html");
  await press("Run scripts");
  await until(() => frames()[0]?.getAttribute("data-page-scripts") === "on");
  await page.render(null);
  await view(pc("native"), "/w/report.html");
  expect([frames()[0]!.getAttribute("sandbox"), button("Run scripts").length]).toEqual(["", 1]);
  await page.render(null);
  await view(pc("native"), "/w/other.html");
  expect([frames()[0]!.getAttribute("sandbox"), button("Run scripts").length]).toEqual(["", 1]);
});

test("over a relay the render host is told whether the page's scripts were asked for, and gets the page anew when they are", async () => {
  await view(pc("relay"), "/w/report.html");
  const sent = async (frame: HTMLIFrameElement): Promise<unknown[]> => {
    const messages: unknown[] = [];
    Object.defineProperty(frame, "contentWindow", { configurable: true, value: { postMessage: (message: unknown) => { messages.push(message); } } });
    await act(async () => { frame.dispatchEvent(new page.window.Event("load") as unknown as Event); });
    return messages;
  };
  // Then the render host's frame is the relay's (it needs its own few lines to run), and is told to draw the page without scripts
  const still = frames()[0]!;
  expect([still.getAttribute("src"), still.getAttribute("sandbox"), still.getAttribute("data-page-scripts")]).toEqual(["/s/shell/~render", "allow-scripts", "off"]);
  expect(await sent(still)).toEqual([{ type: "ovis-render", html: HTML, scripts: false }]);
  expect(button("Run scripts")).toHaveLength(1);

  await press("Run scripts");
  await until(() => frames()[0]?.getAttribute("data-page-scripts") === "on");
  expect(frames()[0]).not.toBe(still);
  expect(await sent(frames()[0]!)).toEqual([{ type: "ovis-render", html: HTML, scripts: true }]);
  expect(button("Run scripts")).toHaveLength(0);
});

const PANE = { pane: true };
const running = () => frames()[0]?.getAttribute("data-page-scripts");
const stop = () => drawn().querySelector<HTMLButtonElement>('button[aria-label="Stop scripts"]');

test("a tab of a pane's panel remembers the file whose scripts were asked for, until Stop scripts", async () => {
  await view(pc("native"), "/w/report.html", PANE);
  expect([running(), stop()]).toEqual(["off", null]);
  await press("Run scripts");
  await until(() => running() === "on");

  await page.render(null);
  await view(pc("native"), "/w/report.html", PANE);
  expect([running(), button("Run scripts").length]).toEqual(["on", 0]);
  // Then nobody pressed anything in this viewer: the page gets no press, and no focus, before the person gives it one
  expect(drawn().querySelector("[data-page-shield]")).not.toBeNull();
  await page.render(null);
  await view(pc("native"), "/w/other.html", PANE);
  expect(running()).toBe("off");

  await page.render(null);
  await view(pc("native"), "/w/report.html", PANE);
  await act(async () => stop()!.click());
  await until(() => running() === "off");
  expect([button("Run scripts").length, stop()]).toEqual([1, null]);
  await page.render(null);
  await view(pc("native"), "/w/report.html", PANE);
  expect(running()).toBe("off");
});

test.each([["the reader", { page: true }], ["the popup", {}]] as const)("%s neither reads what a tab of a pane remembers nor adds to it", async (_what, place) => {
  await view(pc("native"), "/w/report.html", PANE);
  await press("Run scripts");
  await page.render(null);
  await view(pc("native"), "/w/report.html", place);
  expect([running(), stop()]).toEqual(["off", null]);
  await page.render(null);
  await view(pc("native"), "/w/other.html", place);
  await press("Run scripts");
  await page.render(null);
  await view(pc("native"), "/w/other.html", PANE);
  expect(running()).toBe("off");
});

test("a page that takes the keyboard by itself loses its scripts, and is no longer remembered", async () => {
  await view(pc("native"), "/w/report.html", PANE);
  await press("Run scripts");
  await page.render(null);
  await view(pc("native"), "/w/report.html", PANE);
  await act(async () => {
    frames()[0]!.focus();
    page.window.dispatchEvent(new page.window.Event("blur"));
  });
  expect(running()).toBe("off");
  expect(shown()).toContain("This page took the keyboard, so its scripts are off again.");
  await page.render(null);
  await view(pc("native"), "/w/report.html", PANE);
  expect(running()).toBe("off");
});

test("a reload starts the page as a remembered one, never as one just asked for, and without its scripts where another window stopped them", async () => {
  await view(pc("native"), "/w/report.html", PANE);
  await press("Run scripts");
  await until(() => running() === "on");
  expect(drawn().querySelector("[data-page-shield]")).toBeNull();
  await view(pc("native"), "/w/report.html", { ...PANE, revision: 1 });
  expect(running()).toBe("on");
  expect(drawn().querySelector("[data-page-shield]")).not.toBeNull();

  keepScripts("local", "/w/report.html", false);
  await view(pc("native"), "/w/report.html", { ...PANE, revision: 2 });
  expect(running()).toBe("off");
});
