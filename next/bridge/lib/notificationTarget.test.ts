import { describe, expect, it } from "bun:test";
import { notificationTargets, SELECT_PANE_EVENT } from "./notificationTarget.ts";

function messages() {
  let receive!: (event: MessageEvent) => void;
  const subscribe = notificationTargets({ addEventListener: (_type, listener) => { receive = listener; } });
  return { subscribe, send: (data: unknown) => receive({ data } as MessageEvent) };
}

describe("notification pane delivery", () => {
  it("retains only the newest exact PC and pane while the app is starting", () => {
    const source = messages();
    source.send({ type: "select-pane", pane_id: "older", machine_id: "local" });
    source.send({ type: "select-pane", pane_id: "latest pane/?", machine_id: "remote&pc" });
    const selected: unknown[] = [];
    source.subscribe((target) => selected.push(target));
    expect(selected).toEqual([{ machine_id: "remote&pc", pane_id: "latest pane/?" }]);
  });

  it("preserves the requested chat view with a pane target", () => {
    const source = messages();
    const selected: unknown[] = [];
    source.subscribe((target) => selected.push(target));
    source.send({ type: "select-pane", pane_id: "pi-pane", machine_id: "local", view: "chat" });
    expect(selected).toEqual([{ machine_id: "local", pane_id: "pi-pane", view: "chat" }]);
  });

  it("carries the workspace the worker names, and nothing for an empty or malformed one", () => {
    const source = messages();
    const selected: unknown[] = [];
    source.subscribe((target) => selected.push(target));
    source.send({ type: "select-pane", pane_id: "w1:p9", machine_id: "local", view: "chat", workspace_id: "w1" });
    source.send({ type: "select-pane", pane_id: "w1:p9", machine_id: "local", workspace_id: "" });
    source.send({ type: "select-pane", pane_id: "w1:p9", machine_id: "local", workspace_id: 7 });
    expect(selected).toEqual([
      { machine_id: "local", pane_id: "w1:p9", view: "chat", workspace_id: "w1" },
      { machine_id: "local", pane_id: "w1:p9" },
      { machine_id: "local", pane_id: "w1:p9" },
    ]);
  });

  it("delivers directly once the app subscribes", () => {
    const source = messages();
    const selected: unknown[] = [];
    source.subscribe((target) => selected.push(target));
    source.send({ type: "select-pane", pane_id: "pane-a" });
    source.send({ type: "select-pane", pane_id: "pane-b", machine_id: "second/pc" });
    expect(selected).toEqual([{ machine_id: "local", pane_id: "pane-a" }, { machine_id: "second/pc", pane_id: "pane-b" }]);
  });

  it("ignores malformed messages without losing a valid pending selection", () => {
    const source = messages();
    source.send({ type: "select-pane", pane_id: "pane-a", machine_id: 42 });
    for (const data of [null, "select-pane", { type: "other", pane_id: "pane-b" }, { type: "select-pane", pane_id: null }]) source.send(data);
    const selected: unknown[] = [];
    source.subscribe((target) => selected.push(target));
    expect(selected).toEqual([{ machine_id: "local", pane_id: "pane-a" }]);
  });

  it("holds messages after cleanup and does not replay a consumed target on remount", () => {
    const source = messages();
    const selected: unknown[] = [];
    const unsubscribe = source.subscribe((target) => selected.push(target));
    source.send({ type: "select-pane", pane_id: "pane-a" });
    unsubscribe();
    source.send({ type: "select-pane", pane_id: "pane-b" });
    const resumed: unknown[] = [];
    source.subscribe((target) => resumed.push(target))();
    const remounted: unknown[] = [];
    source.subscribe((target) => remounted.push(target));
    expect(selected).toEqual([{ machine_id: "local", pane_id: "pane-a" }]);
    expect(resumed).toEqual([{ machine_id: "local", pane_id: "pane-b" }]);
    expect(remounted).toEqual([]);
  });

  it("takes the Android app's page event as the worker's message, and tells the app it was heard", () => {
    const worker = new EventTarget();
    const page = new EventTarget();
    const subscribe = notificationTargets(worker, page);
    const selected: unknown[] = [];
    subscribe((target) => selected.push(target));
    const data = { type: "select-pane", pane_id: "w1:p9", machine_id: "build box", view: "chat", workspace_id: "w1" };
    worker.dispatchEvent(new MessageEvent("message", { data }));
    expect(page.dispatchEvent(new MessageEvent(SELECT_PANE_EVENT, { data, cancelable: true }))).toBe(false);
    expect(selected).toEqual([
      { machine_id: "build box", pane_id: "w1:p9", view: "chat", workspace_id: "w1" },
      { machine_id: "build box", pane_id: "w1:p9", view: "chat", workspace_id: "w1" },
    ]);
    page.dispatchEvent(new MessageEvent("message", { data }));
    expect(selected).toHaveLength(2);
  });

  it("ignores a malformed page event without losing a valid pending selection", () => {
    const page = new EventTarget();
    const subscribe = notificationTargets(undefined, page);
    page.dispatchEvent(new MessageEvent(SELECT_PANE_EVENT, { data: { type: "select-pane", pane_id: "pane-a" } }));
    for (const data of [null, "select-pane", { type: "other", pane_id: "pane-b" }, { type: "select-pane", pane_id: 7 }]) {
      page.dispatchEvent(new MessageEvent(SELECT_PANE_EVENT, { data }));
    }
    page.dispatchEvent(new Event(SELECT_PANE_EVENT));
    const selected: unknown[] = [];
    subscribe((target) => selected.push(target));
    expect(selected).toEqual([{ machine_id: "local", pane_id: "pane-a" }]);
  });

  it("an old cleanup cannot detach a later app subscriber", () => {
    const source = messages();
    const unsubscribe = source.subscribe(() => {});
    const selected: unknown[] = [];
    source.subscribe((target) => selected.push(target));
    unsubscribe();
    source.send({ type: "select-pane", pane_id: "pane-b", machine_id: "remote" });
    expect(selected).toEqual([{ machine_id: "remote", pane_id: "pane-b" }]);
  });
});
