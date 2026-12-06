import { expect, it, mock, spyOn } from "bun:test";
import { WEB_REDIRECT } from "../../../shared/account-service-fake.ts";
import { openPage } from "../page.fixture.ts";
import { SERVICE, setup } from "./accountController.methods.test-helpers.ts";

it("signs in on a PC's page of the desktop app through the app, and registers that sign-in's own key", async () => {
  const browser = openPage(WEB_REDIRECT);
  const { fake, store, controller, callback } = await setup();
  const opened: string[] = [];
  Object.defineProperty(globalThis.window, "ovisAccount", { configurable: true, value: {
    service: SERVICE, start: async () => WEB_REDIRECT, open: async (url: string) => { opened.push(url); return callback(url); },
  } });
  spyOn(globalThis, "fetch").mockImplementation(Object.assign(fake.fetch, { preconnect: globalThis.fetch.preconnect }));
  const left: string[] = [];
  // the view is drawn again as each step lands: the one that carries the new sign-in's key ends the wait
  const keyed = Promise.withResolvers<void>();
  const page = controller((url) => left.push(url), async () => { if (page.openKey !== null) keyed.resolve(); });
  try {
    const before = await store.get("session");
    page.signIn("github");
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([keyed.promise, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("no key was registered")), 5_000); })]);
    } finally {
      clearTimeout(timer);
    }
    const session = await store.get("session");
    expect(session?.sign_in_id).not.toBe(before?.sign_in_id);
    expect(opened).toHaveLength(1);
    expect(left).toEqual([]);
    expect(page.openKey).toMatchObject({ account: session?.account, sign_in_id: session?.sign_in_id });
  } finally {
    Reflect.deleteProperty(globalThis.window, "ovisAccount");
    mock.restore();
    page.dispose();
    await browser.close();
  }
});
