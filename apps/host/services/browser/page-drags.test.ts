import { expect, it } from "bun:test";
import { Drags } from "./page-drags.ts";
import type { InputCall } from "./page-input.ts";

const mouse = (type: string, x: number, more: Record<string, unknown> = {}): InputCall => ["Input.dispatchMouseEvent", { type, x, y: 1, buttons: type === "mouseReleased" ? 0 : 1, ...more }];
function made(send: (call: InputCall) => Promise<void> = () => Promise.resolve()) {
  const sent: unknown[] = [];
  const drags = new Drags((call) => { sent.push(call[1]["modifiers"] === undefined ? call[1]["type"] : [call[1]["type"], call[1]["modifiers"]]); return send(call); });
  return { sent, drags };
}

it("tells the page of the keys that are held while something is dragged", async () => {
  const { sent, drags } = made();
  drags.begins({});
  await drags.sends(mouse("mouseMoved", 1, { modifiers: 2 }));
  await drags.sends(mouse("mouseReleased", 1, { modifiers: 2 }));
  expect(sent).toEqual([["dragEnter", 2], ["dragOver", 2], ["dragOver", 2], ["drop", 2], ["mouseReleased", 2]]);
});

it("drops nothing once Escape has ended the drag, or another page has come", async () => {
  const { sent, drags } = made(), escape: InputCall = ["Input.dispatchKeyEvent", { type: "rawKeyDown", key: "Escape" }];
  drags.begins({});
  await drags.sends(mouse("mouseMoved", 1));
  await drags.sends(escape);
  await drags.sends(mouse("mouseReleased", 1));
  // nothing is dragged: it is the page's
  await drags.sends(escape);
  drags.begins({});
  drags.ends();
  await drags.sends(mouse("mouseMoved", 2, { buttons: 0 }));
  expect(sent).toEqual(["dragEnter", "dragOver", "dragCancel", "mouseReleased", "rawKeyDown", "mouseMoved"]);
});

it("lets the mouse go though the page never takes its last move", async () => {
  const { sent, drags } = made(([, { type }]) => type === "mouseMoved" ? new Promise(() => undefined) : Promise.resolve());
  void drags.sends(mouse("mouseMoved", 1));
  await drags.sends(mouse("mouseReleased", 1), 5);
  expect(sent).toEqual(["mouseMoved", "mouseReleased"]);
});
