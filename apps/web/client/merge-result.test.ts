import { expect, it } from "bun:test";
import { mergeReply, savedMerge, saveMerge } from "./merge-result.ts";

const id = "mr-1798539475904-61-750f78982b38-267996010547225843049792201128119676198";
const answer = (state: string) => ({ state, operation_id: id });

it("tracks an accepted request without resubmitting and requires fresh confirmation to retry", () => {
  for (const state of ["waiting", "submitting", "unknown", "enqueued"]) {
    expect(mergeReply(answer(state), id)).toMatchObject({ pending: true, retry: false, id });
  }
  for (const state of ["blocked", "removed", "failed"]) {
    expect(mergeReply(answer(state), id)).toMatchObject({ pending: false, retry: true });
  }
  expect(mergeReply({ ...answer("unknown"), needs_verification: true }, id)).toMatchObject({ pending: false, retry: false });
  expect(mergeReply(answer("superseded"), id)).toMatchObject({ pending: false, retry: false });
});

it("accepts the old direct response only on submit and rejects mismatched or incomplete status", () => {
  expect(mergeReply({ ok: true })?.state).toBe("merged");
  expect(mergeReply({ state: "merged" })?.state).toBe("merged");
  expect(mergeReply({ ok: true }, id)).toBeNull();
  expect(mergeReply({})).toBeNull();
  expect(mergeReply({ state: "enqueued" })).toBeNull();
  expect(mergeReply(answer("merged"), id)).toBeNull();
  expect(mergeReply(answer("waiting"), id + "1")).toBeNull();
  expect(mergeReply({ ...answer("merged"), merge_commit: "e".repeat(40) }, id)?.state).toBe("merged");
});

it("restores only the matching target's id and forgets it when tracking ends", () => {
  const before = Object.getOwnPropertyDescriptor(globalThis, "sessionStorage");
  const stored = new Map<string, string>();
  Object.defineProperty(globalThis, "sessionStorage", { configurable: true, value: {
    getItem: (key: string) => stored.get(key) ?? null, setItem: (key: string, value: string) => stored.set(key, value), removeItem: (key: string) => stored.delete(key),
  } });
  try {
    saveMerge("first-head", mergeReply(answer("waiting"))!);
    expect(savedMerge("first-head")).toBe(id);
    expect(savedMerge("new-head")).toBeNull();
    saveMerge("first-head", mergeReply(answer("closed"))!);
    expect(savedMerge("first-head")).toBeNull();
  } finally {
    if (before) Object.defineProperty(globalThis, "sessionStorage", before);
    else Reflect.deleteProperty(globalThis, "sessionStorage");
  }
});
