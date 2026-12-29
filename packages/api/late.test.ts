import { expect, it, spyOn } from "bun:test";
import { createNext } from "./index.ts";
import type { Runtime } from "./runtime.ts";

it("writes into its log what a page went on without, for a device that may do something here", async () => {
  const said = spyOn(console, "warn").mockImplementation(() => {});
  try {
    const next = createNext({ kind: "herdr", read: async () => ({ version: "1", workspaces: [], tabs: [], panes: [], marks: new Map() }) } as unknown as Runtime);
    const tell = async (body: unknown, types = true): Promise<number> => (await next.fetch(new Request("http://pc/v1/late", { method: "POST", body: JSON.stringify(body), headers: { "user-agent": "a phone" } }), undefined, null, types))!.status;
    expect([await tell({ what: "store", ms: 3_000 }), await tell({ what: "line\nof a log", ms: 1 }), await tell({ what: "store", ms: 3_000 }, false)]).toEqual([204, 400, 403]);
    expect(said.mock.calls).toEqual([['late: a page went on without "store" after 3000 ms (a phone)']]);
    await next.stop();
  } finally { said.mockRestore(); }
});
