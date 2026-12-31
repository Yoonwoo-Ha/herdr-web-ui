import { expect, it } from "bun:test";
import { Composing } from "./page-composing.ts";
import type { InputCall } from "./page-input.ts";

const step = (text: string): InputCall => ["Input.imeSetComposition", { text, selectionStart: text.length, selectionEnd: text.length }], whole = (text: string): InputCall => ["Input.insertText", { text }];
function made(marks: (text: string) => Promise<void> = () => Promise.resolve()) {
  const did: string[] = [];
  return { did, writes: new Composing((call) => { did.push(String(call[1]["text"] ?? call[1]["type"])); return Promise.resolve(); }, (text) => { did.push(`over ${text}`); return marks(text); }) };
}

it("writes each step over the one before from when the page opens a window until the word is whole, and as it is before and after that", async () => {
  const { did, writes } = made();
  for (const call of [step("ㅎ"), step("하")]) await writes.sends(call);
  writes.disturbs();
  for (const call of [step("한"), whole("한"), step("ㄱ")]) await writes.sends(call);
  expect(did).toEqual(["ㅎ", "하", "over 하", "한", "over 한", "한", "ㄱ"]);
});

it("leaves alone what was written before they press elsewhere", async () => {
  const { did, writes } = made();
  await writes.sends(step("하"));
  writes.disturbs();
  await writes.sends(["Input.dispatchMouseEvent", { type: "mousePressed" }]);
  await writes.sends(step("한"));
  expect(did).toEqual(["하", "mousePressed", "한"]);
});

it("keeps what they write in its order while a step waits for the page", async () => {
  const { promise, resolve } = Promise.withResolvers<void>(), { did, writes } = made(() => promise);
  await writes.sends(step("하"));
  writes.disturbs();
  const all = [step("한"), whole("한"), step("ㄱ")].map((call) => writes.sends(call));
  resolve();
  await Promise.all(all);
  expect(did).toEqual(["하", "over 하", "한", "over 한", "한", "ㄱ"]);
});
