import { describe, expect, it } from "bun:test";
import { agentAction } from "./browser-control.ts";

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
