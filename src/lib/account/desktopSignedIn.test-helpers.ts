import { FakeAccountService, WEB_REDIRECT } from "../../../shared/account-service-fake.ts";
import type { KeyPcsDeps } from "./desktopPcs.ts";
import { AccountService } from "./service.ts";
import { beginSignIn, finishSignIn, signInReturn } from "./signin.ts";
import { memoryAccountStore, memoryLock, type AccountStore } from "./store.ts";

const SERVICE = "https://account.example";

/**
 * A desktop app's sign-in on the fake service with its key routes: `stale` answers a registration as the service does
 * past ten minutes, `unreachable` drops the first registration's connection, `failing` answers it 500 once, `off` has no
 * device keys (G5). `listed`, when given, is the account's PCs as the service lists them at each read, with the
 * service's time (`now`) as `serviceAt` gives it, when given.
 */
export async function desktopSignedIn(subject: string, answer: "fresh" | "stale" | "unreachable" | "failing" | "off", listed?: () => readonly unknown[], serviceAt?: () => number) {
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
    if (listed !== undefined && url.pathname === "/v1/pcs" && (init?.method ?? "GET") === "GET") return Response.json({ pcs: listed(), ...(serviceAt === undefined ? {} : { now: Math.floor(serviceAt() / 1000) }) });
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
