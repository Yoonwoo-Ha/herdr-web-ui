import { deepEqual } from "node:assert/strict";
import type { Page } from "playwright-core";
import { askedIn } from "../../../packages/wire/plain.ts";
import type { Question } from "../../../packages/wire/v1.ts";
import { see, until, type Ways } from "./ways.ts";

/** Runs in a page before its own scripts: the alerts that its worker has shown, which outlive the page. No engine lets a walk allow alerts and send a push. */
function shows(): void {
  interface Shown { title: string; tag: string; data: object }
  const read = (): Shown[] => JSON.parse(sessionStorage.getItem("tray") ?? "[]") as Shown[], write = (all: Shown[]): void => { sessionStorage.setItem("tray", JSON.stringify(all)); };
  const show = (title: string, { tag, data }: Omit<Shown, "title">): Promise<void> => { write([...read().filter((one) => one.tag !== tag), { title, tag, data }]); return Promise.resolve(); };
  Object.assign(globalThis, { show, tray: () => read().map(({ title }) => title), Notification: class { static permission = "granted"; static requestPermission = () => Promise.resolve("granted"); }, PushManager: class {} });
  const address = { endpoint: "https://push.example/1", options: { applicationServerKey: null }, toJSON: () => ({ endpoint: "https://push.example/1", keys: { p256dh: "", auth: "" } }), unsubscribe: () => Promise.resolve(true) };
  const one = {
    scope: "", active: { postMessage() {} }, update: () => Promise.resolve(), pushManager: { getSubscription: () => Promise.resolve(address), subscribe: () => Promise.resolve(address) }, showNotification: show,
    getNotifications: ({ tag }: { tag?: string } = {}) => Promise.resolve(read().filter((up) => tag === undefined || up.tag === tag).map((up) => ({ ...up, close: () => { write(read().filter((other) => other.tag !== up.tag)); } }))),
  };
  for (const name of ["getRegistration", "register"]) Object.defineProperty(navigator.serviceWorker, name, { value: () => Promise.resolve(one) });
}
const tray = (page: Page): Promise<string[]> => page.evaluate<string[]>("tray()");
/** The worker shows what the PC has sent (`Alert` in packages/wire/v1.ts). */
const came = (page: Page, title: string, data: { tag: string; mark: string; pane?: string; pc?: string; question?: string }): Promise<void> =>
  page.evaluate(([title, data]) => (globalThis as unknown as { show(title: string, given: object): Promise<void> }).show(title, { tag: data.tag, data: { kind: "call", language: "en", ...data, shown: crypto.randomUUID() } }), [title, data] as const);
const markOf = (question: Question): string => new Bun.CryptoHasher("sha256").update(askedIn(question)).digest("base64url").slice(0, 16);

export const ALERTS_WAYS: Ways = {
  "an alert stands on the device while its question waits and its work is finished, and goes once that is over, while Ovis is open and as it opens": { async walk({ page, pc, pcs, open }) {
    const mini = pcs.get("mini")!, asks = pc.entities.get("question:q1") as Question;
    await page.addInitScript(shows);
    pc.change("export", { status: "done", since: Date.now() });
    mini.change("flag", { status: "done", failed: true, since: Date.now() });
    await open("/pane/count");
    await see(page.getByRole("heading", { name: "재고 세기" }));
    const both = async (): Promise<void> => {
      await came(page, "Pay", { tag: "pay", mark: markOf(asks), pane: "pay", question: asks.id });
      await came(page, "Export", { tag: "export", mark: "finished", pane: "export" });
      await came(page, "Flag", { tag: "mini flag", mark: "failed", pc: "mini", pane: "flag" });
      await came(page, "Refund", { tag: "refund", mark: "ended", pane: "no more" });
    };
    await both();
    await came(page, "Of a page that is gone", { tag: "alone |gone", mark: "gone" });
    // each of these has the page look at them all
    for (const title of ["Once", "Twice"]) { pc.change("count", { title, asks: title === "Once" ? 1 : undefined, status: title === "Once" ? "working" : "idle" }); await see(page.getByRole("heading", { name: title, exact: true })); await Bun.sleep(1_500); }
    deepEqual(await tray(page), ["Pay", "Export", "Flag", "Refund", "Of a page that is gone"]);
    // answered on another device, and given more to do there
    pc.gone("question:q1");
    pc.change("pay", { status: "working", since: Date.now() });
    pc.change("export", { status: "working", since: Date.now() });
    await until(async () => (await tray(page)).join() === "Flag,Refund,Of a page that is gone");
    mini.change("flag", { status: "working", failed: undefined, since: Date.now() });
    await until(async () => (await tray(page)).join() === "Refund,Of a page that is gone");
    // what is over by the time that somebody opens it
    await both();
    await page.reload();
    await until(async () => (await tray(page)).join() === "Refund");
  } },
};
