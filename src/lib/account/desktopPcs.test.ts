import { describe, expect, it } from "bun:test";
import { FakeAccountService, WEB_REDIRECT } from "../../../shared/account-service-fake.ts";
import { readKeyPcs, type KeyPcsDeps } from "./desktopPcs.ts";
import { AccountService } from "./service.ts";
import { beginSignIn, finishSignIn, signInReturn } from "./signin.ts";
import { memoryAccountStore, memoryLock, type AccountStore } from "./store.ts";

const SERVICE = "https://account.example";

/**
 * The fake with the service's key routes: `stale` answers a registration as the service does past ten minutes,
 * `unreachable` drops the first registration's connection, `failing` answers it 500 once, `off` has no device keys (G5).
 */
async function desktopSignedIn(subject: string, answer: "fresh" | "stale" | "unreachable" | "failing" | "off") {
  let dropped = false;
  const fake = new FakeAccountService();
  const registered: string[] = [];
  const fetch = async (input: Request | string | URL, init?: RequestInit): Promise<Response> => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    const refuse = (status: number, code: string): Response => Response.json({ error: { code, message: "no" } }, { status });
    if (url.pathname === "/v1/devices/challenge") return answer === "off" ? refuse(404, "not_found") : Response.json({ challenge_id: "c1", challenge: "challenge-c1", expires_in: 60 });
    if (url.pathname === "/v1/devices" && init?.method === "POST") {
      if (answer === "unreachable" && !dropped) { dropped = true; throw new TypeError("connection lost"); }
      if (answer === "failing" && !dropped) { dropped = true; return refuse(500, "internal"); }
      const body = JSON.parse(String(init.body)) as { key: string; label?: string };
      registered.push(body.label ?? "");
      return answer !== "stale" ? Response.json({ no: 4, key: body.key }) : refuse(403, "session_not_fresh");
    }
    return fake.fetch(input, init);
  };
  const store: AccountStore = memoryAccountStore();
  fake.signInAs("github", subject);
  const start = await beginSignIn("github", { store, service: SERVICE, redirectUri: WEB_REDIRECT });
  await finishSignIn(signInReturn(new URL((await fake.fetch(start)).headers.get("location") ?? "").hash)!, { store, fetch });
  const openable: Parameters<KeyPcsDeps["openable"]>[0][] = [];
  const deps = {
    service: new AccountService({ store, fetch, lock: memoryLock() }), store, devices: async () => [],
    openable: ((pcs) => { openable.push(pcs); return []; }) as KeyPcsDeps["openable"],
  };
  return { deps, store, registered, openable };
}

describe("the desktop app's own key to the account's PCs", () => {
  it("registers this sign-in's key under the app's name, then reads the PCs that key opens", async () => {
    const { deps, registered, openable, store } = await desktopSignedIn("desk-fresh", "fresh");
    expect(await readKeyPcs(deps, "Ovis Desktop (Mac)")).toEqual({ kind: "listed", pcs: [] });
    expect(registered).toEqual(["Ovis Desktop (Mac)"]);
    expect((await store.get("signin_key"))?.no).toBe(4);
    expect(openable).toHaveLength(1);
    // registered once: the next read uses the kept key
    await readKeyPcs(deps, "Ovis Desktop (Mac)");
    expect(registered).toHaveLength(1);
  });

  it("a sign-in the service no longer takes a key for is asked once, then told to sign in again", async () => {
    const { deps, registered, openable } = await desktopSignedIn("desk-stale", "stale");
    const first = await readKeyPcs(deps, "Ovis Desktop (Mac)");
    expect(first.kind).toBe("no-key");
    expect(await readKeyPcs(deps, "Ovis Desktop (Mac)")).toEqual(first);
    expect(registered).toHaveLength(1);
    expect(openable).toEqual([]);
  });

  it.each([["could not be reached", "unreachable"], ["answered 500", "failing"]] as const)("a service that %s is asked again on the next read, and no sign-in again is offered for it", async (_said, answer) => {
    const { deps, registered } = await desktopSignedIn(`desk-${answer}`, answer);
    await expect(readKeyPcs(deps, "Ovis Desktop (Mac)")).rejects.toThrow();
    expect(await readKeyPcs(deps, "Ovis Desktop (Mac)")).toEqual({ kind: "listed", pcs: [] });
    expect(registered.at(-1)).toBe("Ovis Desktop (Mac)");
  });

  it("a service without device keys lists nothing to open and asks for no sign-in again", async () => {
    const { deps } = await desktopSignedIn("desk-off", "off");
    expect(await readKeyPcs(deps, "Ovis Desktop (Mac)")).toEqual({ kind: "listed", pcs: [] });
  });

  it("signed out, nothing is asked", async () => {
    const { deps, registered } = await desktopSignedIn("desk-out", "fresh");
    await deps.store.set("session", undefined);
    expect(await readKeyPcs(deps, "Ovis Desktop (Mac)")).toEqual({ kind: "signed-out" });
    expect(registered).toEqual([]);
  });
});
