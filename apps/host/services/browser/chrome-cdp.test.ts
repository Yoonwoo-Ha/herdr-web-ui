import { expect, it } from "bun:test";
import { PassThrough } from "node:stream";
import { overPipe } from "./chrome-cdp.ts";

it("hears Chrome on its pipe however its messages are cut, and leaves out one that is none", async () => {
  const output = new PassThrough().setEncoding("utf8"), input = new PassThrough(), cdp = overPipe(output, input), heard: unknown[] = [];
  cdp.on("Page.loadEventFired", (params) => heard.push(params), "one");
  const version = cdp.call("Browser.getVersion"), asked = cdp.call("Page.enable", {}, "one");
  expect(output.read()).toBe(`${JSON.stringify({ id: 1, method: "Browser.getVersion", params: {} })}\0${JSON.stringify({ id: 2, method: "Page.enable", params: {}, sessionId: "one" })}\0`);
  const all = Buffer.from([
    `{"id":1,"result":{"product":"크롬"}}`, "no message", `{"method":"Page.loadEventFired","params":{"n":1},"sessionId":"one"}`, `{"method":"Page.loadEventFired","params":{"n":2},"sessionId":"other"}`,
    `{"method":"Page.loadEventFired","params":{"n":3},"sessionId":"one"}`, `{"id":2,"error":{"message":"not there"},"sessionId":"one"}`,
  ].map((message) => `${message}\0`).join(""));
  // within a letter, within a message, and several at once
  const cuts = [0, all.indexOf("크") + 1, 60, all.length];
  for (const [i, from] of cuts.slice(0, -1).entries()) input.write(all.subarray(from, cuts[i + 1]));
  expect(await version).toEqual({ product: "크롬" });
  await expect(asked).rejects.toThrow("not there");
  expect(heard).toEqual([{ n: 1 }, { n: 3 }]);
});
