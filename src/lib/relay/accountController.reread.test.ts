import { afterEach, beforeEach, expect, it } from "bun:test";
import { openPage } from "../page.fixture.ts";
import { setup } from "./accountController.methods.test-helpers.ts";

let page: ReturnType<typeof openPage>;
beforeEach(() => { page = openPage(); });
afterEach(async () => { await page.close(); });

// The hosted shell asks the one rule (pcOpenability) about the account's rows only after reread (shell.tsx
// readAccountWithin): those rows must be a read that ended after the ask, never an earlier snapshot that a read already
// under way was about to replace. A failed read may retain the same sign-in's trusted routes.
it("reread waits out a read already under way, then reads again, and holds that read's answer, a failure included", async () => {
  let held: { readonly promise: Promise<void>; readonly resolve: () => void } | null = null;
  let failing = false;
  let reads = 0;
  const { controller } = await setup(Date.now, undefined, async (path, answer) => {
    if (path !== "/v1/pcs") return answer();
    reads++;
    const waiting = held;
    if (waiting !== null) await waiting.promise;
    return failing ? new Response(null, { status: 503 }) : answer();
  });
  const account = controller();
  await account.load(null);
  expect(account.state).toMatchObject({ kind: "signed-in", error: null });

  const gate = Promise.withResolvers<void>();
  held = gate;
  failing = true;
  const before = reads;
  const underWay = account.reread();
  let done = false;
  const again = account.reread().then(() => { done = true; });
  // the read under way cannot end while it is held, so neither can the reread that waits for it
  for (let turn = 0; turn < 50; turn++) await Promise.resolve();
  expect({ done, reads: reads - before }).toEqual({ done: false, reads: 1 });

  gate.resolve();
  held = null;
  await underWay;
  await again;
  expect(reads - before).toBe(2);
  const state = account.state;
  expect(state?.kind === "signed-in" ? state.error : "not signed in").not.toBeNull();
});
