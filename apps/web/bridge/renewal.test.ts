import { afterEach, expect, it, jest } from "bun:test";
import { hasScreens } from "../../../packages/wire/renew.ts";
import type { Updates } from "../../../packages/wire/updates.ts";
import { Renewal } from "./renewal.ts";

const REVISION = "f".repeat(40);
const offer: Updates = { managed: true, phase: "idle", current_version: "0.5.17", latest_version: "0.6.0", latest_revision: REVISION, available: true, checked_at: null, blocked_reason: null, error: null, revision_bound_install: true };
afterEach(() => { jest.useRealTimers(); });

/** A PC that says `told` of its releases, and answers who asks for one with `taken`. */
function there(told: Partial<Updates> = {}, taken: () => Response = () => Response.json({ accepted: true }, { status: 202 })) {
  const installs: unknown[] = [], states: unknown[] = [], pc = { told: { ...offer, ...told }, at: 1_000_000 };
  const renewal: Renewal = new Renewal(() => { states.push(renewal.state); }, undefined, () => pc.at);
  const ask = async (target: string, init?: RequestInit): Promise<Response> => {
    if (target === "/api/updates") return Response.json(pc.told);
    installs.push([target, JSON.parse(init!.body as string), new Headers(init?.headers).get("x-herdr-update")]);
    return taken();
  };
  return { pc, renewal, ask, installs, states, look: () => renewal.look(ask) };
}

it("knows the releases that are seen in these screens", () => {
  expect(["0.5.17", "0.5.19", "0.5.19-beta.3", "0.5.20", "0.6.0-beta.2", "0.6.0", "1.0.0", "", null, undefined, "new"].map(hasScreens)).toEqual([false, false, false, true, true, true, true, false, false, false, false]);
});

it("asks for the very release that is offered, once, and follows it until it is back", async () => {
  const { pc, renewal, look, installs, states } = there();
  await Promise.all([look(), look()]);
  await look();
  pc.told = { ...offer, phase: "building" };
  await look();
  expect([installs, states]).toEqual([[["/api/updates/install", { expected_revision: REVISION }, "1"]], ["runs"]]);
  renewal.done();
  expect(states).toEqual(["runs", undefined]);
});

it("leaves a PC alone that would not be seen afterwards, or that does not take an update from here", async () => {
  for (const told of [{ latest_version: "0.5.19" }, { managed: false }, { available: false }, { blocked_reason: "Local changes" }, { revision_bound_install: undefined }]) {
    const { look, installs, states } = there(told);
    await look();
    expect([told, installs, states]).toEqual([told, [], []]);
  }
});

it("begins none again that went wrong, before or now, until somebody presses", async () => {
  const before = there({ phase: "error", error: "no space" });
  await before.look();
  expect([before.installs.length, before.renewal.state]).toEqual([0, "failed"]);
  expect([await before.renewal.press(before.ask), before.installs.length, before.renewal.state]).toEqual([true, 1, "runs"]);
  // what it says at first is still the old error
  await before.look();
  expect(before.renewal.state).toBe("runs");
  before.renewal.close();

  const now = there();
  await now.look();
  now.pc.told = { ...offer, phase: "building" };
  await now.look();
  now.pc.told = { ...offer, phase: "error", error: "no space" };
  await now.look();
  await now.look();
  expect([now.installs.length, now.states]).toEqual([1, ["runs", "failed"]]);

  const never = there();
  await never.look();
  never.pc.at += 61_000;
  await never.look();
  expect([never.installs.length, never.renewal.state]).toEqual([1, "failed"]);
});

it("begins none again after the PC has forgotten what went wrong, nor on a page that is loaded anew, but another release", async () => {
  let failed: string | null = null, told: Updates = { ...offer, phase: "error", error: "no space" }, installs = 0;
  const failures = { get: () => failed, set: (revision: string | null) => { failed = revision; } };
  const ask = async (target: string): Promise<Response> => { if (target === "/api/updates") return Response.json(told); installs += 1; return Response.json({}, { status: 202 }); };
  const first = new Renewal(() => {}, failures);
  await first.look(ask);
  told = offer;
  await first.look(ask);
  const second = new Renewal(() => {}, failures);
  await second.look(ask);
  expect([installs, first.state, second.state]).toEqual([0, "failed", "failed"]);
  told = { ...offer, latest_revision: "e".repeat(40) };
  await second.look(ask);
  expect([installs, second.state]).toEqual([1, "runs"]);
  second.done();
  expect(failed).toBeNull();
});

it("asks no second time where no answer came, and still sees that the PC took it on", async () => {
  const lost = there({}, () => { throw new Error("the line broke"); });
  await lost.look();
  await lost.look();
  expect([lost.installs.length, lost.states]).toEqual([1, []]);
  lost.pc.told = { ...offer, phase: "building" };
  await lost.look();
  expect(lost.states).toEqual(["runs"]);
  lost.renewal.close();
  const never = there({}, () => { throw new Error("the line broke"); });
  await never.look();
  never.pc.at += 61_000;
  await never.look();
  expect([never.installs.length, never.states]).toEqual([1, ["failed"]]);
});

it("says nothing of a device that may not have it updated, and joins an update that runs already", async () => {
  const refused = there({}, () => Response.json({ error: { code: "forbidden" } }, { status: 403 }));
  await refused.look();
  await refused.look();
  expect([refused.installs.length, refused.states]).toEqual([1, []]);
  const busy = there({}, () => Response.json({ error: { code: "update_busy" } }, { status: 409 }));
  await busy.look();
  expect(busy.states).toEqual(["runs"]);
  busy.renewal.close();
});

it("does not say for ever that a PC is at it which never comes back", async () => {
  jest.useFakeTimers();
  const { look, states } = there();
  await look();
  jest.advanceTimersByTime(15 * 60_000);
  expect(states).toEqual(["runs", "failed"]);
});
