import { afterAll, expect, it, jest, spyOn } from "bun:test";
import type { Handed, Way } from "../client/way.ts";

const STUDIO = "a".repeat(32), GONE = "b".repeat(32), given = globalThis as unknown as { ovisWay?: Handed; document?: unknown; localStorage?: unknown; location?: unknown };
const before = { document: given.document, localStorage: given.localStorage, location: given.location };
afterAll(() => { jest.useRealTimers(); Object.assign(globalThis, before); delete given.ovisWay; });

it("sends what is of the page's PC, and of those it passes on to, the browser's own way, and only the rest another one", async () => {
  // one PC from last time, on a page that nobody looks at yet: the way to it is not loaded
  Object.assign(globalThis, {
    location: { pathname: "/" },
    document: { hidden: true, addEventListener: () => {} },
    localStorage: { getItem: (key: string) => key === "ovis:next-pcs" ? JSON.stringify([{ server_id: STUDIO, name: "Studio" }]) : null, setItem: () => {} },
  });
  // what it looks for by itself later is not looked for here
  jest.useFakeTimers();
  await import("./served.ts");
  const near: string[] = [], opened: string[] = [];
  const way = (given.ovisWay as (browsers: Way) => Way)({
    home: "/next", served: true, page: null, drawsIn: "/v1/page", openAlone: (url) => { opened.push(url); }, openSocket: () => { throw new Error("no socket"); },
    fetch: async (url) => { near.push(url); return new Response(); }, today: (pc = "", pane) => `${pc} ${pane}`,
  });
  expect(way.pcs!.list()).toMatchObject([{ address: "", id: null, name: "" }, { address: `/pc/${STUDIO}`, id: `shell-pc-${STUDIO}`, name: "Studio", server: STUDIO }]);
  // the page's own is tried again every few seconds anyway
  expect(way.pcs!.list().map(({ again }) => again !== undefined)).toEqual([false, true]);
  await way.fetch("/v1/events");
  await way.fetch("/pc/attic/v1/load");
  // also one that is not in the list any more, whose message still waits here: it is told that none has heard of it
  const far = await Promise.all([STUDIO, GONE].map((pc) => way.fetch(`/pc/${pc}/v1/panes/p/message`, { method: "POST" })));
  expect(far.map(({ status }) => status)).toEqual([503, 503]);
  way.openAlone!("/v1/files?path=a");
  // a terminal there is told that it is closed, and opened again
  expect(await new Promise((resolve) => { way.openSocket(`/pc/${STUDIO}/v1/panes/p/terminal`).onclose = () => { resolve("closed"); }; })).toBe("closed");
  expect([near, opened]).toEqual([["/v1/events", "/pc/attic/v1/load"], ["/v1/files?path=a"]]);
  expect(await way.address!("/v1/files?path=a", new AbortController().signal)).toBe("/v1/files?path=a");
  expect([way.today("", "p"), way.today("/pc/attic", "p"), way.today(`/pc/${STUDIO}`, "p")]).toEqual([" p", "/pc/attic p", `/pc/shell-pc-${STUDIO} p`]);
});

it("leads to every PC of this browser though the page's PC accepts the question and never answers, or stops in its answer", async () => {
  const made = given.ovisWay as (browsers: Way) => Way, late = new AbortController(), timeout = spyOn(AbortSignal, "timeout").mockReturnValue(late.signal);
  const page = (answer: () => Promise<Response>): Promise<string> => made({ home: "/next", served: true, page: null, fetch: answer } as unknown as Way).allPcs!();
  try {
    expect(await page(async () => Response.json({ app: "https://ovis.example/" }))).toBe("https://ovis.example/#pcs");
    const stuck = [page(() => new Promise(() => {})), page(async () => new Response(new ReadableStream()))];
    late.abort(new DOMException("late", "TimeoutError"));
    expect(await Promise.all(stuck)).toEqual(["https://app.ovis.sh/#pcs", "https://app.ovis.sh/#pcs"]);
  } finally { timeout.mockRestore(); }
});
