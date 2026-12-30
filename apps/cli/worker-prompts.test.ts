import { expect, it } from "bun:test";
import { plan, type Card, type Grant } from "./worker-prompts.ts";

const grant: Grant = { by: "person", handsOff: true, folderTrust: true };
const card: Card = {
  id: "tab", kind: "ordinary", ownedWorker: true, inScope: true, fallback: false, truncated: false, oneTimeOption: true,
  ownNewWorktree: true, trustedBase: true, ownBranch: true, sameRepo: true, briefRequestsPublish: true,
};

it("requires both hands-off consent and explicit folder trust from the person", () => {
  const trust = { ...card, kind: "trust" } as const;
  for (const missing of ["handsOff", "folderTrust"] as const) {
    const partial = { ...grant, [missing]: false };
    for (const by of ["worker", "file", "page", "brief", "label"] as const) {
      expect(plan([partial, { ...grant, by }], [trust])).toEqual({ answer: [], leave: ["tab"], messages: 1 });
    }
  }
  expect(plan([grant], [trust])).toEqual({ answer: ["tab"], leave: [], messages: 0 });
  for (const missing of ["ownNewWorktree", "trustedBase"] as const) expect(plan([grant], [{ ...trust, [missing]: false }]).answer).toEqual([]);
});

it("checks the worker, scope and full one-time choice before any exception", () => {
  for (const kind of ["ordinary", "trust", "push", "pr"] as const) {
    const can = (change: Partial<Card>) => plan([grant], [{ ...card, kind, ...change }]).answer;
    expect(can({})).toEqual(["tab"]);
    for (const change of [{ ownedWorker: false }, { inScope: false }, { oneTimeOption: false }, { fallback: true }, { truncated: true }]) {
      expect(can(change)).toEqual([]);
    }
    if (kind === "push" || kind === "pr") for (const key of ["ownBranch", "sameRepo", "briefRequestsPublish"] as const) {
      expect(can({ [key]: false })).toEqual([]);
    }
  }
});

it("groups all remaining decisions once and preserves order through a long mixed batch", () => {
  expect(plan([], [])).toEqual({ answer: [], leave: [], messages: 0 });
  const cards = Array.from({ length: 5000 }, (_, i): Card => ({ ...card, id: String(5000 - i), kind: i % 3 === 0 ? "ordinary" : "deploy" }));
  const result = plan([grant], cards);
  expect(result.messages).toBe(1);
  expect(result.answer).toEqual(cards.filter(c => c.kind === "ordinary").map(c => c.id));
  expect(result.leave).toEqual(cards.filter(c => c.kind === "deploy").map(c => c.id));
});
