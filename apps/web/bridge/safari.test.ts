import { afterAll, expect, it } from "bun:test";
import { Window } from "happy-dom";

const page = new Window({ url: "https://home.example/next/" }), kept = Object.fromEntries(["window", "document", "location", "navigator"].map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
afterAll(async () => {
  for (const [name, was] of Object.entries(kept)) if (was) Object.defineProperty(globalThis, name, was); else Reflect.deleteProperty(globalThis, name);
  await page.happyDOM.close();
});

it("hands a link to another site to Safari in the app on an iPhone's home screen, and leaves all else to the page", async () => {
  const navigator = { userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15 Version/26.1 Mobile/15E148", platform: "iPhone", maxTouchPoints: 5, standalone: true };
  for (const [name, value] of Object.entries({ window: page, document: page.document, location: page.location, navigator })) Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  const opened: string[] = [], asked: unknown[] = [];
  page.open = ((...given: unknown[]) => { asked.push(given); return null; }) as never;
  (await import("./safari.ts")).linksToSafari();
  // what a press leads to where nobody keeps the browser from it
  page.addEventListener("click", (event) => { if (!event.defaultPrevented) opened.push((event.target as unknown as HTMLAnchorElement).href); event.preventDefault(); });
  const make = page.document.createElement.bind(page.document);
  page.document.createElement = ((name: string) => { const made = make(name); if (name === "a") (made as unknown as { click: () => void }).click = () => { opened.push((made as unknown as HTMLAnchorElement).href); }; return made; }) as never;
  const press = (html: string, how: object = {}): void => {
    page.document.body.innerHTML = html;
    page.document.body.querySelector("a")!.dispatchEvent(new page.MouseEvent("click", { bubbles: true, cancelable: true, ...how }));
  };
  press('<a href="https://github.com/me/shop/pull/1" target="_blank">1</a>');
  press('<a href="https://github.com/me/shop/pull/2" target="_blank">2</a>', { metaKey: true });
  press('<a href="http://10.0.0.5/" target="_blank">3</a>');
  press('<a href="/next/pane/p">4</a>');
  press('<a href="/v1/files?path=a" target="_blank">5</a>');
  expect(opened).toEqual(["x-safari-https://github.com/me/shop/pull/1", "https://github.com/me/shop/pull/2", "http://10.0.0.5/", "https://home.example/next/pane/p", "https://home.example/v1/files?path=a"]);
  opened.length = 0;
  window.open("https://github.com/login", "_blank", "noopener");
  window.open("/v1/files?path=a", "_blank", "noopener");
  window.open("about:blank", "_blank");
  expect([opened, asked]).toEqual([["x-safari-https://github.com/login"], [["/v1/files?path=a", "_blank", "noopener"], ["about:blank", "_blank"]]]);
});
