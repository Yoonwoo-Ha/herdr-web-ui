import { afterEach, beforeEach, expect, spyOn, test, type Mock } from "bun:test";
import { fc } from "../../../packages/protocol/property.test-helpers.ts";
import * as client from "../herdr/client.ts";
import { AgentController, SessionManager } from "../core/index.ts";
import { handlePaneRequest } from "./pane-routes.ts";

const UINT32_MAX = 4294967295n;
let read: Mock<typeof client.paneRead>;

beforeEach(() => { read = spyOn(client, "paneRead").mockRejectedValue(new Error("no pane read in this test")); });
afterEach(() => { read.mockRestore(); });

const notDigits = fc.string({ maxLength: 12 }).filter((text) => !/^[0-9]+$/.test(text));
const pastUint32 = fc.tuple(fc.nat({ max: 3 }), fc.bigInt({ min: UINT32_MAX + 1n, max: 2n ** 80n }))
  .map(([zeros, value]) => "0".repeat(zeros) + value.toString());

test("refuses every lines value outside herdr's uint32 in decimal digits before any pane read (#1571)", async () => {
  const agents = new AgentController({}, new SessionManager(() => "test"));
  await fc.assert(fc.asyncProperty(fc.oneof(notDigits, pastUint32), fc.constantFrom("w1:p1", "w9999:p9999"), async (lines, pane) => {
    read.mockClear();
    const url = new URL(`http://127.0.0.1/api/pane/read?${new URLSearchParams({ pane_id: pane, lines })}`);
    const response = await handlePaneRequest(new Request(url), url, "/api/pane/read", {}, agents);
    expect(response?.status).toBe(400);
    expect((await response?.json() as { error?: { code?: string } } | undefined)?.error?.code).toBe("invalid_lines");
    expect(read).not.toHaveBeenCalled();
  }));
});
