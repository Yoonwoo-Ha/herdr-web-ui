import { expect, it, onTestFinished } from "bun:test";
import { HcReplyError } from "../server/herdr-core/connection.ts";
import { FakeHcCore } from "../server/herdr-core/core.fake.ts";
import { place } from "./testing/fixtures/fixture.ts";
import { Run } from "./testing/run.ts";

async function screenWithListFailures(failures: number) {
  const core = new FakeHcCore();
  const labels = { space: "w", spaceName: "Work", tab: "t", tabName: "Terminals" };
  const first = place(core, labels, "first\r\n");
  const run = await Run.start({ core });
  onTestFinished(async () => { await run.close(); });
  await run.live();
  const call = run.loop.link.call.bind(run.loop.link);
  const started = run.clock.now();
  const reads: number[] = [];
  run.loop.link.call = async (method, params, timeout) => {
    if (method === "terminal.list" && "all" in params && params.all === true) {
      reads.push(run.clock.now() - started);
      if (reads.length <= failures) {
        throw new HcReplyError("internal", "terminal list temporarily unavailable");
      }
    }
    return call(method, params, timeout);
  };
  const added = place(core, labels, "added terminal\r\n");
  const shown = () => run.loop.model().world.workspaces.flatMap((space) => space.tabs.flatMap((tab) => tab.panes.map((pane) => pane.id)));
  await run.settle();
  return { run, core, labels, reads, first, added, shown };
}

it("refreshes the displayed terminal list after an Online read fails, without another event", async () => {
  const { run, reads, first, added, shown } = await screenWithListFailures(1);
  expect({ reads, link: run.loop.link.state.kind, panes: shown() }).toEqual({ reads: [0], link: "Online", panes: [first] });
  await run.advance(250);
  expect(shown()).toEqual([first, added]);
  await run.live();
  expect(run.grid().join("\n")).toContain("added terminal");
});

it("backs off and stops retrying a persistently failing list until a new change, whose failed read is retried again", async () => {
  const { run, core, labels, reads, first, added, shown } = await screenWithListFailures(5);
  await run.advance(4_000);
  expect({ reads, link: run.loop.link.state.kind, panes: shown() }).toEqual({ reads: [0, 250, 750, 1_750], link: "Online", panes: [first] });
  const newer = place(core, labels, "newer\r\n");
  await run.settle();
  expect(shown()).toEqual([first]);
  await run.advance(250);
  expect({ reads, panes: shown() }).toEqual({ reads: [0, 250, 750, 1_750, 4_000, 4_250], panes: [first, added, newer] });
});

it("a newer list read supersedes the scheduled retry", async () => {
  const { run, core, labels, reads, first, added, shown } = await screenWithListFailures(1);
  await run.advance(100);
  const newer = place(core, labels, "newer\r\n");
  await run.settle();
  expect(shown()).toEqual([first, added, newer]);
  await run.advance(1_000);
  expect(reads).toEqual([0, 100]);
});

it("drops a scheduled list retry when the link leaves Online", async () => {
  const { run, reads, first, added, shown } = await screenWithListFailures(1);
  await run.advance(100);
  await run.cutLine();
  await run.settle();
  expect(run.loop.link.state.kind).toBe("Offline");
  // past the retry's 250 ms, before the link's own reconnect
  await run.advance(200);
  expect(reads).toEqual([0]);
  await run.listen();
  run.loop.link.connect();
  await run.advance(1_000);
  expect({ reads, link: run.loop.link.state.kind, panes: shown() }).toEqual({ reads: [0], link: "Online", panes: [first, added] });
});
