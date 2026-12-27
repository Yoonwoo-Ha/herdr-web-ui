import { expect, it } from "bun:test";
import { Dialogs, WindowDialogs } from "./page-dialogs.ts";

/** A page in which something opens and closes; what Chrome is called for, and what has it done with each script it was given. */
const pageOf = () => {
  const dialogs = new Dialogs(() => undefined), hears = new Map<string, (params: Record<string, unknown>) => void>(), calls: string[] = [], ran: ((is: unknown) => void)[] = [];
  const page = new WindowDialogs(dialogs, "page-1", (method) => { calls.push(method); return new Promise((resolve) => { if (method === "Runtime.evaluate") ran.push(resolve); }); }, (method, listener) => { hears.set(method, listener); return () => undefined; });
  return {
    dialogs, page, calls, ran,
    opens: (type: string): void => hears.get("Page.javascriptDialogOpening")!({ type, message: type, url: "https://example.com/" }),
    closed: (): void => hears.get("Page.javascriptDialogClosed")!({}),
  };
};

it("tells whether a page may be left though it is being left already, and nothing else that it asks then", async () => {
  const { dialogs, page, calls, ran, opens, closed } = pageOf();
  opens("confirm");
  expect(dialogs.first()?.kind).toBe("confirm");
  const one = page.leaves("https://example.com/", "https://shop.example/");
  expect(one).toBeDefined();
  closed();
  opens("alert");
  expect(dialogs.first()).toBeUndefined();
  opens("beforeunload");
  expect(dialogs.first()?.kind).toBe("leave");
  expect(calls).toEqual(["Page.handleJavaScriptDialog", "Runtime.evaluate", "Runtime.terminateExecution", "Page.handleJavaScriptDialog"]);
  // whoever leaves it then once more waits for a script of their own: it is being left until that has run
  const two = page.leaves("https://example.com/", "https://example.com/next");
  closed();
  ran[0]!({});
  await one;
  opens("alert");
  expect([dialogs.first(), ran.length]).toEqual([undefined, 2]);
  ran[1]!({});
  await two;
  opens("alert");
  expect(dialogs.first()?.kind).toBe("alert");
});

it("has a page of another site wait less for the one that is left, and only the last one that is asked for come", async () => {
  const { page, ran, opens, closed } = pageOf();
  opens("alert");
  // by the end of its name a site may be taken for the same: that one comes later, and surely. A number is no name
  const same = page.leaves("https://a.example.com/", "https://b.example.com/")!;
  closed();
  expect([await page.leaves("http://10.0.1.5/", "http://192.168.1.5/"), Bun.peek.status(same)]).toEqual([true, "pending"]);
  ran[0]!({});
  expect(await same).toBe(false);
  expect(page.leaves("https://a.example.com/", "https://b.example.com/")).toBeUndefined();
});
