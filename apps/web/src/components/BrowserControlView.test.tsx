import { afterEach, beforeEach, expect, it } from "bun:test";
import { act } from "react";
import type { ControlFrame, ControlState, PageDialog, PersonInput } from "../../../../packages/protocol/browser-control.ts";
import { openPage, type Page } from "../lib/page.fixture.ts";
import { SettingsProvider } from "../lib/settings.ts";
import { BrowserControlView } from "./BrowserControlView.tsx";

let page: Page;
beforeEach(() => { page = openPage("http://127.0.0.1:7317/"); });
afterEach(() => page.close());

const control: ControlState["control"] = {
  panel_id: "bp_1", machine_id: "local", runs_in: "pc", profile: "agent", agent: { tab_id: "w1:t1", pane_id: "w1:p1" }, target_id: "page-1", holder: "agent",
  url: "https://example.com/", title: "Example", last_action: null, started_at: 1,
};

it("says what the agent asks where it handed the page over, and gives it back with the same button as ever", async () => {
  let back = 0;
  const held: ControlState["control"] = { ...control!, holder: "person", last_action: { by: "agent", kind: "hand-over", reason: "Check it, then press Apply", at: 1 } };
  await page.render(<SettingsProvider><BrowserControlView state={{ seq: 1, control: held, frame: null }} onInput={() => undefined} onHandBack={() => { back += 1; }} /></SettingsProvider>);
  expect(page.one(".browser-control-action").textContent).toBe("The agent handed you the page: “Check it, then press Apply”");
  await act(async () => { page.one(".browser-control-back").click(); });
  expect(back).toBe(1);
});

it("draws the page in its own proportions, as a window of the new screens may have given it others, and presses where it is pressed", async () => {
  const inputs: PersonInput[] = [];
  const shown = async (frame: ControlFrame | null): Promise<HTMLElement> => {
    await page.render(<SettingsProvider><BrowserControlView state={{ seq: 1, control, frame }} onInput={(input) => inputs.push(input)} onHandBack={() => undefined} /></SettingsProvider>);
    return page.one(".browser-control-page");
  };
  expect((await shown(null)).style.aspectRatio.replaceAll(" ", "")).toBe("1280/800");
  const box = await shown({ data: "data:image/jpeg;base64,", width: 700, height: 500 });
  expect(box.style.aspectRatio.replaceAll(" ", "")).toBe("700/500");
  box.getBoundingClientRect = () => new DOMRect(0, 0, 350, 250);
  await act(async () => { box.dispatchEvent(new page.window.PointerEvent("pointerdown", { bubbles: true, button: 0, clientX: 175, clientY: 125, pointerType: "touch" }) as unknown as Event); });
  // the middle of it, on a page that has 1280 by 800 for this panel
  expect(inputs).toEqual([{ kind: "click", x: 640, y: 400 }]);
});

it("lets the window in front of the page be closed while there is one, and waits for its picture", async () => {
  const inputs: PersonInput[] = [], shown = (window: boolean) => page.render(<SettingsProvider><BrowserControlView state={{ seq: 1, control: { ...control!, window }, frame: null }} onInput={(input) => inputs.push(input)} onHandBack={() => undefined} /></SettingsProvider>);
  await shown(false);
  expect([page.container.querySelectorAll(".browser-control-window").length, page.one(".browser-control-page").textContent]).toEqual([0, "Starting the agent's browser…"]);
  await shown(true);
  expect(page.one(".browser-control-page").textContent).toBe("Loading…");
  await act(async () => { page.one(".browser-control-window").click(); });
  expect(inputs).toEqual([{ kind: "close-window" }]);
});

it("has whoever types into the page answer its dialog with the keyboard, and type there again after it, and nobody else", async () => {
  const inputs: PersonInput[] = [], shown = (dialog?: PageDialog) => page.render(<SettingsProvider><input id="elsewhere" /><BrowserControlView state={{ seq: 1, control: { ...control!, ...(dialog && { dialog }) }, frame: null }} onInput={(input) => inputs.push(input)} onHandBack={() => undefined} /></SettingsProvider>);
  const focused = (): string => { const { activeElement: at } = page.window.document; return at?.id || at?.textContent || at?.localName || ""; }, asks = { from: "shop.example", says: "Your name?" };
  await shown();
  const field = page.one<HTMLTextAreaElement>(".browser-control-page textarea");
  field.focus();
  await shown({ ...asks, id: "1", kind: "prompt", value: "Kim" });
  expect(focused()).toBe("input");
  await shown({ ...asks, id: "2", kind: "confirm" });
  expect(focused()).toBe("OK");
  // a key that is down since before it came
  const again = new page.window.KeyboardEvent("keydown", { bubbles: true, cancelable: true, key: "Enter", repeat: true });
  await act(async () => { page.window.document.activeElement!.dispatchEvent(again); });
  expect(again.defaultPrevented).toBe(true);
  await shown();
  expect([page.window.document.activeElement === (field as unknown), inputs]).toEqual([true, []]);
  // an input method that has only begun to write there is not cut short, and whoever is somewhere else stays there
  await act(async () => { field.dispatchEvent(new page.window.CompositionEvent("compositionstart", { bubbles: true }) as unknown as Event); });
  await shown({ ...asks, id: "3", kind: "confirm" });
  expect(focused()).toBe("textarea");
  page.one("#elsewhere").focus();
  await shown({ ...asks, id: "4", kind: "confirm" });
  await shown();
  expect(focused()).toBe("elsewhere");
});

it("shows the dialog of the page as the page's words, whoever has it, and answers that one by a press of a person", async () => {
  const inputs: PersonInput[] = [], shown = async (dialog: PageDialog | undefined): Promise<(string | null)[]> => {
    await page.render(<SettingsProvider><BrowserControlView state={{ seq: 1, control: { ...control!, ...(dialog && { dialog }) }, frame: null }} onInput={(input) => inputs.push(input)} onHandBack={() => undefined} /></SettingsProvider>);
    return [...page.container.querySelectorAll(".browser-control-dialog :is(p, button)")].map((part) => part.textContent);
  };
  const press = (name: string): Promise<void> => act(async () => { [...page.container.querySelectorAll<HTMLButtonElement>(".browser-control-dialog button")].find((button) => button.textContent === name)!.click(); });
  const asks = { id: "1", from: "shop.example", says: "Pay 30?" };
  expect(await shown(undefined)).toEqual([]);
  expect(await shown({ ...asks, kind: "confirm" })).toEqual(["shop.example says", "Pay 30?", "Cancel", "OK"]);
  await press("Cancel");
  await press("OK");
  expect(await shown({ ...asks, id: "2", kind: "alert", from: "" })).toEqual(["This page says", "Pay 30?", "OK"]);
  expect(await shown({ ...asks, id: "3", kind: "leave", says: "" })).toEqual(["shop.example says", "Leave this page? What you wrote there may be lost.", "Stay on the page", "Leave the page"]);
  await press("Leave the page");
  await shown({ ...asks, id: "4", kind: "prompt", value: "Kim" });
  expect(page.one<HTMLInputElement>(".browser-control-dialog input").value).toBe("Kim");
  await press("OK");
  expect(inputs).toEqual([
    { kind: "answer-dialog", dialog: "1", accept: false }, { kind: "answer-dialog", dialog: "1", accept: true }, { kind: "answer-dialog", dialog: "3", accept: true }, { kind: "answer-dialog", dialog: "4", accept: true, text: "Kim" },
  ]);
});

/** What a frame is that is drawn, and one that is not yet. */
const FRAMES = { drawn: "data:image/jpeg;base64,", late: "blob:still-read" };

/** What somebody does in the panel, each with what they had before them, as the PC is told it. */
function person() {
  const told: string[] = [], field = (): HTMLTextAreaElement => page.one("textarea");
  const fire = (target: Element, event: object): Promise<void> => act(async () => { target.dispatchEvent(event as Event); });
  const composes = (what: "start" | "end") => fire(field(), new page.window.CompositionEvent(`composition${what}`, { bubbles: true }));
  return {
    told: (): string[] => told.splice(0),
    /** The PC says that this stands in front, and has such a picture of it, or none. */
    sees: async (front: string, picture: keyof typeof FRAMES | null = "drawn"): Promise<void> => {
      await page.render(<SettingsProvider><BrowserControlView
        state={{ seq: 1, control: { ...control!, target_id: front, window: front !== "page-1" }, frame: picture && { data: FRAMES[picture], width: 1280, height: 800 } }} onHandBack={() => undefined}
        onInput={(input, seen) => told.push(`${seen}: ${input.kind === "text" ? input.text : input.kind === "press" ? input.key : input.kind}`)} /></SettingsProvider>);
      // the page of these tests says it while React renders, which then does not hear of it
      if (picture === "drawn") await fire(page.one("img"), new page.window.Event("load"));
    },
    does: async (): Promise<void> => {
      await fire(page.one(".browser-control-page"), new page.window.PointerEvent("pointerdown", { bubbles: true, button: 0, pointerType: "mouse" }));
      await fire(page.one(".browser-control-page"), new page.window.WheelEvent("wheel", { bubbles: true, deltaY: 1 }));
      await fire(field(), new page.window.KeyboardEvent("keydown", { bubbles: true, key: "Enter" }));
      await page.type(field(), "Kim");
    },
    begins: () => composes("start"),
    /** The field has the word before the browser says that it has ended, and nothing once it was sent. */
    ends: async (word: string): Promise<void> => {
      field().value = word;
      await composes("end");
      for (const deadline = Date.now() + 5_000; field().value !== "";) {
        if (Date.now() > deadline) throw new Error(`${word} was not sent`);
        await act(() => Bun.sleep(1));
      }
    },
  };
}

it("says with all that somebody does whose picture they had before them, and does nothing where another one's is not drawn yet", async () => {
  const { told, sees, does } = person(), all = ["click", "scroll", "Enter", "Kim"];
  // one that shows nothing yet can be taken over all the same
  await sees("page-1", null);
  await does();
  await sees("page-1");
  await does();
  expect(told()).toEqual([...all, ...all].map((what) => `page-1: ${what}`));
  // what came is not to be seen before it is drawn; nor is the one behind it any more
  for (const picture of [null, "late"] as const) { await sees("login", picture); await does(); }
  expect(told()).toEqual([]);
  await sees("login");
  await does();
  expect(told()).toEqual(all.map((what) => `login: ${what}`));
  // it closed, and a password that is pasted now was meant for it
  for (const picture of [null, "late"] as const) { await sees("page-1", picture); await does(); }
  expect(told()).toEqual([]);
  await sees("page-1");
  await does();
  expect(told()).toEqual(all.map((what) => `page-1: ${what}`));
});

it("has a word that an input method writes be meant for what they saw as they began it, whatever came in front meanwhile", async () => {
  const { told, sees, begins, ends } = person();
  await sees("page-1");
  await begins();
  await sees("login");
  await ends("한");
  expect(told()).toEqual(["page-1: 한"]);
  await begins();
  await ends("글");
  // where nothing was to be seen as they began it, it was meant for nothing
  await sees("another", "late");
  await begins();
  await sees("another");
  await ends("비밀");
  await begins();
  await ends("값");
  expect(told()).toEqual(["login: 글", "another: 값"]);
});
