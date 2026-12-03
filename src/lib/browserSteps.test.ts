import { afterEach, beforeEach, expect, test } from "bun:test";
import { createElement } from "react";
import { useBrowserSteps } from "./browserSteps.ts";
import { openPage, type Page } from "./page.fixture.ts";
import { getTransport, setTransport } from "./transport.ts";

let page: Page;
let savedTransport: ReturnType<typeof getTransport>;

beforeEach(() => {
  page = openPage();
  savedTransport = getTransport();
});

afterEach(async () => {
  setTransport(savedTransport);
  await page.close();
});

function Steps() {
  return createElement("output", null, String(useBrowserSteps("p620").size));
}

test("a refused steps read lets go of its body", async () => {
  const { promise: cancelled, resolve } = Promise.withResolvers<void>();
  setTransport({
    ...savedTransport,
    fetch: async () => new Response(new ReadableStream<Uint8Array>({ cancel: () => resolve() }), { status: 404 }),
  });

  await page.render(createElement(Steps));
  await cancelled;
  expect(page.one("output").textContent).toBe("0");
});
