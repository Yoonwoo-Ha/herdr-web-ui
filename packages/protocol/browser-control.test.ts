import { describe, expect, it } from "bun:test";
import { agentAction, keysOf, personInput } from "./browser-control.ts";

describe("browser ref actions", () => {
  it("accepts click and type refs with an optional snapshot id", () => {
    expect(agentAction({ kind: "click", ref: "@e1" })).toEqual({ kind: "click", ref: "@e1" });
    expect(agentAction({ kind: "click", ref: "@e12", snapshot_id: "snap-1" })).toEqual({ kind: "click", ref: "@e12", snapshot_id: "snap-1" });
    expect(agentAction({ kind: "type", ref: "@e2", snapshot_id: "snap-1", text: "hello", submit: true })).toEqual({ kind: "type", ref: "@e2", snapshot_id: "snap-1", text: "hello", submit: true });
  });

  it("takes an option of a list by exactly one of its value, label and index", () => {
    for (const option of [{ value: "" }, { value: "kr" }, { label: "\uB300\uD55C\uBBFC\uAD6D" }, { index: 0 }]) {
      expect(agentAction({ kind: "select", selector: "#country", ...option })).toEqual({ kind: "select", selector: "#country", ...option });
      expect(agentAction({ kind: "select", ref: "@e1", snapshot_id: "snap-1", ...option })).toEqual({ kind: "select", ref: "@e1", snapshot_id: "snap-1", ...option });
    }
    for (const option of [{}, { value: "kr", index: 1 }, { value: 1 }, { value: "a".repeat(1_001) }, { label: "" }, { label: "  " }, { index: -1 }, { index: 0.5 }, { index: "0" }, { text: "kr" }]) {
      expect([option, agentAction({ kind: "select", selector: "#country", ...option })]).toEqual([option, null]);
    }
    const option = { index: 1 };
    for (const target of [{}, { ref: "e1" }, { selector: "" }, { selector: "#a", ref: "@e1" }, { selector: "#a", snapshot_id: "s" }, { ref: "@e1", snapshot_id: "" }, { selector: "#a", more: 1 }]) {
      expect([target, agentAction({ kind: "select", ...target, ...option })]).toEqual([target, null]);
    }
  });

  it("takes whether the text replaces what the field has, for each way to name that, and nothing but yes or no", () => {
    for (const field of [{}, { selector: "#name" }, { ref: "@e2" }, { ref: "@e2", snapshot_id: "snap-1" }]) {
      for (const how of [{}, { clear: true }, { clear: false }, { clear: true, submit: true }]) {
        const action = { kind: "type", text: "hello", ...field, ...how };
        expect(agentAction(action)).toEqual(action as never);
      }
      for (const clear of ["true", 1, null]) expect(agentAction({ kind: "type", text: "hello", ...field, clear })).toBeNull();
    }
    expect(agentAction({ kind: "type", text: "", clear: true })).toBeNull();
    expect(agentAction({ kind: "press", key: "a", clear: true })).toBeNull();
    expect(agentAction({ kind: "click", selector: "#name", clear: true })).toBeNull();
  });

  it("rejects malformed refs and mixed selector/coordinate targets", () => {
    expect(agentAction({ kind: "click", ref: "e1" })).toBeNull();
    expect(agentAction({ kind: "click", ref: "@x1" })).toBeNull();
    expect(agentAction({ kind: "click", ref: "@e1", selector: "#go" })).toBeNull();
    expect(agentAction({ kind: "type", ref: "@e1", selector: "#go", text: "hello" })).toBeNull();
    expect(agentAction({ kind: "type", ref: "@e1", snapshot_id: "", text: "hello" })).toBeNull();
  });
});

it("requires one target, a select value and whole-document AX reads", () => {
  for (const action of [{ kind: "select", ref: "@e1", snapshot_id: "abc", value: "" }, { kind: "hover", selector: "#menu" }, { kind: "read", accessibility: true }] as const) {
    expect(agentAction(action)).toEqual(action);
  }
  for (const action of [{ kind: "select", ref: "@e1" }, { kind: "select", selector: "#a", ref: "@e1", value: "one" }, { kind: "hover", snapshot_id: "x", selector: "#menu" }, { kind: "read", selector: "#a", accessibility: true }]) {
    expect(agentAction(action)).toBeNull();
  }
});

it("takes one thing to wait for, for as long as a call may last, and what a list repeats by the parts of it", () => {
  for (const action of [{ kind: "wait", for: { text: "Paid" } }, { kind: "wait", for: { selector: "#done" }, gone: true, ms: 0 }, { kind: "wait", for: { url: "/done" }, ms: 25_000 }, { kind: "collect", items: "article" }, { kind: "collect", items: "li", fields: { title: "h2", url: "a@href", id: "@id", all: "" }, limit: 1_000, scrolls: 0 }, { kind: "read", visible: true, selector: "main" }]) {
    expect(agentAction(action)).toEqual(action as never);
  }
  for (const action of [
    { kind: "wait" }, { kind: "wait", for: {} }, { kind: "wait", for: { text: "a", url: "b" } }, { kind: "wait", for: { text: "" } }, { kind: "wait", for: { js: "alert(1)" } }, { kind: "wait", for: "a" }, { kind: "wait", for: { text: "a" }, ms: 25_001 }, { kind: "wait", for: { text: "a" }, ms: 0.5 }, { kind: "wait", for: { text: "a" }, gone: 1 },
    { kind: "collect" }, { kind: "collect", items: "" }, { kind: "collect", items: "li", fields: ["h2"] }, { kind: "collect", items: "li", fields: { title: 1 } }, { kind: "collect", items: "li", fields: { "": "h2" } }, { kind: "collect", items: "li", limit: 0 }, { kind: "collect", items: "li", limit: 1_001 }, { kind: "collect", items: "li", scrolls: 101 }, { kind: "collect", items: "li", more: 1 },
    { kind: "read", visible: "yes" }, { kind: "read", accessibility: true, visible: true },
  ]) expect([action, agentAction(action)]).toEqual([action, null]);
});

it("takes a key with others held, by the names that people have for them, and a person's window sends one alone", () => {
  for (const [given, key, ...held] of [["Enter", "Enter"], ["Shift+Tab", "Tab", "Shift"], ["Ctrl+Shift+z", "z", "Control", "Shift"], ["ControlOrMeta+a", "a", "ControlOrMeta"], ["Cmd+Enter", "Enter", "Meta"], ["+", "+"], ["Control++", "+", "Control"]] as const) {
    expect([given, keysOf(given)]).toEqual([given, { key, held } as never]);
    expect(agentAction({ kind: "press", key: given })).toEqual({ kind: "press", key: given });
  }
  for (const given of ["", "ab", "Foo+a", "Shift+", "Shift+Shift+a", "Control+Enter+a", 1]) expect([given, keysOf(given), agentAction({ kind: "press", key: given })]).toEqual([given, null, null]);
  expect([personInput({ kind: "press", key: "Enter" }), personInput({ kind: "press", key: "Control+a" })]).toEqual([{ kind: "press", key: "Enter" }, null]);
});
