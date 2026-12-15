import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { act, useRef } from "react";
import { openPage, type Page } from "../lib/page.fixture.ts";
import { PaneShownContext } from "../lib/paneSubmitContext.ts";
import { replyComments } from "../lib/replyComments.ts";
import { SettingsProvider } from "../lib/settings.ts";
import { ReplyCommentAction, ReplyCommentsChip } from "./ReplyComments.tsx";

const QUOTE = "the quoted words";
const OTHER_QUOTE = "another sentence";
// a pane of its own for each test: words typed into a form outlive the form, and the page with it
let KEY = "";
const draftKey = (quote = QUOTE): string => `ovis:reply-comment-draft:${KEY}\n${quote}`;

/** One split slot showing the pane's chat: its own scroller and its own comment layer. */
function Slot({ name }: { name: string }) {
  const scroller = useRef<HTMLDivElement>(null);
  return <div data-slot={name}>
    <div ref={scroller}><div className="chat-turn-agent"><div className="markdown"><p data-quote="primary">{QUOTE}</p><p data-quote="other">{OTHER_QUOTE}</p></div></div></div>
    <ReplyCommentAction scroller={scroller} storageKey={KEY} paneKey={null} />
  </div>;
}

describe("reply comment drafts in two split slots of one pane", () => {
  let page: Page;
  const saved = new Map<string, PropertyDescriptor | undefined>();
  // the comments another window saved on the pane
  const elsewhere: { id: string; quote: string; comment: string }[] = [];
  beforeEach(() => {
    KEY = `ovis:reply-comments:${crypto.randomUUID()}`;
    elsewhere.length = 0;
    page = openPage("http://ovis.test/");
    for (const key of ["localStorage", "sessionStorage", "HTMLElement", "Element", "Node", "Text", "NodeFilter", "getSelection", "matchMedia", "requestAnimationFrame"] as const) {
      saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
      Object.defineProperty(globalThis, key, { configurable: true, value: (page.window as unknown as Record<string, unknown>)[key] });
    }
  });
  afterEach(async () => {
    // the pane's comment store outlives the page
    replyComments.clear(KEY);
    try {
      await page.close();
    } finally {
      for (const [key, descriptor] of saved) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor);
        else Reflect.deleteProperty(globalThis, key);
      }
    }
  });

  const slot = (name: string): Element => document.querySelector(`[data-slot="${name}"]`)!;
  const field = (name: string): HTMLTextAreaElement | null => slot(name).querySelector<HTMLTextAreaElement>(".reply-comment-field");
  const openForm = async (name: string, which: "primary" | "other" = "primary") => {
    const words = slot(name).querySelector(`.markdown p[data-quote="${which}"]`)!;
    const range = document.createRange();
    range.selectNodeContents(words);
    await act(async () => {
      const selection = getSelection()!;
      selection.removeAllRanges();
      selection.addRange(range);
      document.dispatchEvent(new page.window.Event("selectionchange") as unknown as Event);
    });
    const offer = slot(name).querySelector<HTMLButtonElement>(".reply-comment-offer");
    if (offer === null) throw new Error(`no Comment offer in slot ${name}`);
    await act(async () => { offer.click(); });
    return field(name)!;
  };
  const press = async (name: string, label: string) => {
    const button = [...slot(name).querySelectorAll<HTMLButtonElement>(".reply-comment-actions button")].find((b) => b.textContent === label)!;
    await act(async () => { button.click(); });
  };
  /** What another window's write to localStorage sends this one. */
  const hears = async (key: string, oldValue: string | null, newValue: string | null) => {
    await act(async () => {
      page.window.dispatchEvent(new page.window.StorageEvent("storage", { key, ...(oldValue === null ? {} : { oldValue }), ...(newValue === null ? {} : { newValue }) }));
    });
  };
  /** Another window saved a comment on the pane: this one hears the pane's stored list, this page's comments in it, change. */
  const savedElsewhere = async (comment: string, quote = QUOTE) => {
    const before = [...replyComments.read(KEY), ...elsewhere];
    elsewhere.push({ id: `elsewhere:${comment}`, quote, comment });
    await hears(KEY, before.length === 0 ? null : JSON.stringify(before), JSON.stringify([...before, elsewhere.at(-1)]));
  };
  /**
   * What a tab would hear if a quote's draft were one localStorage key shared by every tab: another tab's form on the
   * quote writing it, or removing it. A draft is its tab's own, so none of it reaches a form here.
   */
  const sharedDraftChanged = async (oldValue: string | null, newValue: string | null) => {
    if (newValue === null) localStorage.removeItem(draftKey());
    else localStorage.setItem(draftKey(), newValue);
    await hears(draftKey(), oldValue, newValue);
  };

  it("closing the older form keeps the edits made in the other slot (#3466 item 1)", async () => {
    await page.render(<SettingsProvider><Slot name="a" /><Slot name="b" /></SettingsProvider>);
    await page.type(await openForm("a"), "first");
    const b = await openForm("b");
    expect(b.value).toBe("first");
    await page.type(b, "first, then more");
    await press("a", "Cancel");
    expect(field("b")?.value).toBe("first, then more");
    expect(sessionStorage.getItem(draftKey())).toBe("first, then more");
    // both forms were open when the second took its words: the quote has two drafts, and saving one leaves the other
    await press("b", "Save");
    expect((await openForm("a")).value).toBe("first");
  });

  it("words put away in one slot are taken up by the other, and go when they are saved (#3466 item 2)", async () => {
    await page.render(<SettingsProvider><Slot name="a" /><Slot name="b" /></SettingsProvider>);
    await page.type(await openForm("a"), "hello");
    await press("a", "Cancel");
    const b = await openForm("b");
    expect(b.value).toBe("hello");
    await page.type(b, "hello world");
    await press("b", "Cancel");
    // the quote has one draft while no two forms are open on it: it goes on wherever its form opens next
    expect((await openForm("a")).value).toBe("hello world");
    await press("a", "Save");
    expect(replyComments.read(KEY).map((c) => c.comment)).toEqual(["hello world"]);
    expect((await openForm("b")).value).toBe("");
    expect(sessionStorage.getItem(draftKey())).toBeNull();
  });

  it("a copy goes on with the words of a form put away since, and they go when it is saved (#3466 item 2)", async () => {
    await page.render(<SettingsProvider><Slot name="a" /><Slot name="b" /></SettingsProvider>);
    await page.type(await openForm("a"), "hello");
    const b = await openForm("b");
    expect(b.value).toBe("hello");
    await press("a", "Cancel");
    await page.type(b, "hello world");
    await press("b", "Save");
    expect(replyComments.read(KEY).map((c) => c.comment)).toEqual(["hello world"]);
    expect((await openForm("a")).value).toBe("");
    expect(sessionStorage.getItem(draftKey())).toBeNull();
  });

  it("a copy that goes on leaves the words its form typed after the copy was taken (#3466 item 2)", async () => {
    await page.render(<SettingsProvider><Slot name="a" /><Slot name="b" /></SettingsProvider>);
    const a = await openForm("a");
    await page.type(a, "hello");
    const b = await openForm("b");
    await page.type(a, "hello, and a second thought");
    await press("a", "Cancel");
    // the other slot still shows "hello", and never showed the second thought
    await page.type(b, "hello!");
    await press("b", "Save");
    expect(replyComments.read(KEY).map((c) => c.comment)).toEqual(["hello!"]);
    expect((await openForm("a")).value).toBe("hello, and a second thought");
  });

  it("words typed in a slot that closes stay the quote's, for the slot that is left (#3466 item 2)", async () => {
    await page.render(<SettingsProvider><Slot key="a" name="a" /><Slot key="b" name="b" /></SettingsProvider>);
    await page.type(await openForm("a"), "kept");
    // the split closes on the half whose form was open
    await page.render(<SettingsProvider><Slot key="b" name="b" /></SettingsProvider>);
    const b = await openForm("b");
    expect(b.value).toBe("kept");
    await page.type(b, "kept, and more");
    await press("b", "Save");
    expect((await openForm("b")).value).toBe("");
  });

  it("saving in one slot closes and clears another still-open split form for the same quote (#3466 item 2)", async () => {
    await page.render(<SettingsProvider><Slot name="a" /><Slot name="b" /></SettingsProvider>);
    await page.type(await openForm("a"), "duplicate comment");
    const b = await openForm("b");
    expect(b.value).toBe("duplicate comment");
    await press("a", "Save");
    expect(replyComments.read(KEY).map((c) => c.comment)).toEqual(["duplicate comment"]);
    expect(sessionStorage.getItem(draftKey())).toBeNull();
    // the other slot's form only showed a copy: left open, it would save the comment a second time
    expect(field("b")).toBeNull();
    expect((await openForm("a")).value).toBe("");
    expect((await openForm("b")).value).toBe("");
  });

  it("saving in one slot closes the other slot's form that still shows an earlier copy (#3466 item 2)", async () => {
    await page.render(<SettingsProvider><Slot name="a" /><Slot name="b" /></SettingsProvider>);
    const a = await openForm("a");
    await page.type(a, "first");
    expect((await openForm("b")).value).toBe("first");
    await page.type(a, "first, improved");
    await press("a", "Save");
    expect(field("b")).toBeNull();
    expect((await openForm("b")).value).toBe("");
  });

  it("saving in a slot that went and came back closes the other slot's copy (#3466 item 2)", async () => {
    await page.render(<SettingsProvider><Slot key="a" name="a" /><Slot key="b" name="b" /></SettingsProvider>);
    await page.type(await openForm("b"), "first");
    expect((await openForm("a")).value).toBe("first");
    // the half that typed the words shows another pane and this one again: a new form, which takes the words up
    await page.render(<SettingsProvider><Slot key="a" name="a" /><Slot key="b again" name="b" /></SettingsProvider>);
    const b = await openForm("b");
    expect(b.value).toBe("first");
    await page.type(b, "first, improved");
    await press("b", "Save");
    expect(field("a")).toBeNull();
  });

  it("saving the other slot's copy saves the comment once (#3466 item 2)", async () => {
    await page.render(<SettingsProvider><Slot name="a" /><Slot name="b" /></SettingsProvider>);
    await page.type(await openForm("a"), "the comment");
    await openForm("b");
    await press("b", "Save");
    expect(replyComments.read(KEY).map((c) => c.comment)).toEqual(["the comment"]);
    expect(field("a")).toBeNull();
    expect((await openForm("a")).value).toBe("");
  });

  it("saving one quote leaves a still-open split form for a different quote untouched (#3466 item 2)", async () => {
    await page.render(<SettingsProvider><Slot name="a" /><Slot name="b" /></SettingsProvider>);
    await page.type(await openForm("a", "primary"), "first comment");
    await page.type(await openForm("b", "other"), "second draft");
    await press("a", "Save");
    expect(sessionStorage.getItem(draftKey())).toBeNull();
    expect(sessionStorage.getItem(draftKey(OTHER_QUOTE))).toBe("second draft");
    expect(field("b")?.value).toBe("second draft");
  });

  it("saving in one slot leaves the other slot's form open when other words were typed in it (#3466 item 2)", async () => {
    await page.render(<SettingsProvider><Slot name="a" /><Slot name="b" /></SettingsProvider>);
    await page.type(await openForm("a"), "the first comment");
    // opens as a copy of the first slot's words, and takes other words over it
    await page.type(await openForm("b"), "another comment on the same words");
    await press("a", "Save");
    expect(replyComments.read(KEY).map((c) => c.comment)).toEqual(["the first comment"]);
    expect(field("b")?.value).toBe("another comment on the same words");
    expect(sessionStorage.getItem(draftKey())).toBe("another comment on the same words");
  });

  it("words put away in one slot outlive more typing and a save in the other (#3466 item 2)", async () => {
    await page.render(<SettingsProvider><Slot name="a" /><Slot name="b" /></SettingsProvider>);
    const a = await openForm("a");
    await page.type(a, "first");
    await page.type(await openForm("b"), "other");
    await press("b", "Cancel");
    await page.type(a, "first!");
    await press("a", "Save");
    expect(replyComments.read(KEY).map((c) => c.comment)).toEqual(["first!"]);
    expect((await openForm("b")).value).toBe("other");
  });

  it("saving in another window closes a form holding the same words and clears the draft (#3466 item 2)", async () => {
    await page.render(<SettingsProvider><Slot name="a" /></SettingsProvider>);
    await page.type(await openForm("a"), "cross-window draft ");
    expect(sessionStorage.getItem(draftKey())).toBe("cross-window draft ");
    // the same words saved on another pane are not this pane's comment
    await hears("ovis:reply-comments:another-pane", null, JSON.stringify([{ id: "there", quote: QUOTE, comment: "cross-window draft" }]));
    expect(field("a")?.value).toBe("cross-window draft ");
    await savedElsewhere("cross-window draft");
    expect(field("a")).toBeNull();
    expect(sessionStorage.getItem(draftKey())).toBeNull();
    expect((await openForm("a")).value).toBe("");
  });

  it("saving in another window closes the form that typed the words and the other slot's earlier copy of them (#3466 item 2)", async () => {
    await page.render(<SettingsProvider><Slot name="a" /><Slot name="b" /></SettingsProvider>);
    const a = await openForm("a");
    await page.type(a, "first");
    expect((await openForm("b")).value).toBe("first");
    await page.type(a, "first, improved");
    await savedElsewhere("first, improved");
    expect(field("a")).toBeNull();
    expect(field("b")).toBeNull();
    expect((await openForm("b")).value).toBe("");
  });

  it("saving in another window clears a copy of the draft put away in this one (#3466 item 2)", async () => {
    await page.render(<SettingsProvider><Slot name="a" /></SettingsProvider>);
    await page.type(await openForm("a"), "closed draft");
    await press("a", "Cancel");
    await savedElsewhere("closed draft");
    expect((await openForm("a")).value).toBe("");
  });

  it("a comment saved in another window leaves other words here, in an open form or put away (#3466 item 2)", async () => {
    await page.render(<SettingsProvider><Slot name="a" /></SettingsProvider>);
    await page.type(await openForm("a"), "words typed in this window");
    await savedElsewhere("the other window's comment");
    expect(field("a")?.value).toBe("words typed in this window");
    await press("a", "Cancel");
    await savedElsewhere("one more from the other window");
    expect((await openForm("a")).value).toBe("words typed in this window");
  });

  it("a copy of a draft that came with a duplicated tab goes when the other tab saves it, and other words stay (#3466 item 2)", async () => {
    // a duplicated tab, like a reloaded one, starts with the drafts the tab kept
    sessionStorage.setItem(draftKey(), "typed before the tab was duplicated");
    sessionStorage.setItem(draftKey(OTHER_QUOTE), "words for another quote");
    await page.render(<SettingsProvider><Slot name="a" /></SettingsProvider>);
    await savedElsewhere("typed before the tab was duplicated");
    await savedElsewhere("some other comment", OTHER_QUOTE);
    expect((await openForm("a")).value).toBe("");
    await press("a", "Cancel");
    expect((await openForm("a", "other")).value).toBe("words for another quote");
  });

  it("another tab's words on the same quote do not replace this tab's (#3466 item 2)", async () => {
    await page.render(<SettingsProvider><Slot name="a" /></SettingsProvider>);
    await page.type(await openForm("a"), "aaa");
    await sharedDraftChanged("aaa", "bbb");
    await press("a", "Cancel");
    expect((await openForm("a")).value).toBe("aaa");
    expect(sessionStorage.getItem(draftKey())).toBe("aaa");
  });

  it("a reload brings back this tab's own words, whatever another tab typed on the quote (#3466 item 2)", async () => {
    sessionStorage.setItem(draftKey(), "aaa");
    localStorage.setItem(draftKey(), "bbb");
    await page.render(<SettingsProvider><Slot name="a" /></SettingsProvider>);
    expect((await openForm("a")).value).toBe("aaa");
  });

  it("this tab writes nothing over a draft another tab is typing (#3466 item 2)", async () => {
    await page.render(<SettingsProvider><Slot name="a" /></SettingsProvider>);
    await page.type(await openForm("a"), "words typed in this tab");
    // the other tab emptied its field and typed "n" before this tab heard of the first
    localStorage.setItem(draftKey(), "n");
    await hears(draftKey(), "words typed in this tab", null);
    expect(localStorage.getItem(draftKey())).toBe("n");
    expect(field("a")?.value).toBe("words typed in this tab");
  });

  it("a reopened form's words are its own: another tab deleting its copy of them leaves them (#3466 item 2)", async () => {
    await page.render(<SettingsProvider><Slot name="a" /></SettingsProvider>);
    await page.type(await openForm("a"), "mine");
    await press("a", "Cancel");
    expect((await openForm("a")).value).toBe("mine");
    await sharedDraftChanged("mine", null);
    expect(field("a")?.value).toBe("mine");
    await press("a", "Cancel");
    expect((await openForm("a")).value).toBe("mine");
  });

  it("a reopened form's words are its own: another comment saved in another window leaves the form open (#3466 item 2)", async () => {
    await page.render(<SettingsProvider><Slot name="a" /></SettingsProvider>);
    await page.type(await openForm("a"), "mine");
    await press("a", "Cancel");
    await openForm("a");
    await savedElsewhere("something else");
    expect(field("a")?.value).toBe("mine");
  });
});

describe("ReplyCommentsChip UiPopover lifecycle", () => {
  let page: Page;
  const saved = new Map<string, PropertyDescriptor | undefined>();
  let key = "";

  beforeEach(() => {
    key = `ovis:reply-comments:${crypto.randomUUID()}`;
    page = openPage("http://ovis.test/");
    for (const prop of ["localStorage", "ResizeObserver", "MutationObserver"] as const) {
      saved.set(prop, Object.getOwnPropertyDescriptor(globalThis, prop));
      Object.defineProperty(globalThis, prop, { configurable: true, value: (page.window as unknown as Record<string, unknown>)[prop] });
    }
  });

  afterEach(async () => {
    replyComments.clear(key);
    try {
      await page.close();
    } finally {
      for (const [prop, descriptor] of saved) {
        if (descriptor) Object.defineProperty(globalThis, prop, descriptor);
        else Reflect.deleteProperty(globalThis, prop);
      }
      saved.clear();
    }
  });

  it("opens the portaled comments popover, closes on Escape, and closes when its pane becomes hidden", async () => {
    const items = [{ id: "c1", quote: "quoted line", comment: "tighten this" }];
    await page.render(
      <SettingsProvider>
        <PaneShownContext.Provider value={true}>
          <ReplyCommentsChip comments={items} storageKey={key} waiting={false} />
        </PaneShownContext.Provider>
      </SettingsProvider>,
    );

    const trigger = page.one<HTMLButtonElement>(".reply-comments-open");
    expect(document.body.querySelector(".reply-comments-list")).toBeNull();

    await act(async () => { trigger.click(); });
    const list = document.body.querySelector<HTMLElement>(".reply-comments-list");
    expect(list).not.toBeNull();
    expect(list!.getAttribute("role")).toBe("dialog");
    expect(list!.textContent).toContain("tighten this");

    // Escape closes the popover.
    await act(async () => {
      document.dispatchEvent(new page.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }) as unknown as Event);
    });
    expect(document.body.querySelector(".reply-comments-list")).toBeNull();

    // Reopen and hide the pane: the portaled popover must close automatically.
    await act(async () => { trigger.click(); });
    expect(document.body.querySelector(".reply-comments-list")).not.toBeNull();

    await page.render(
      <SettingsProvider>
        <PaneShownContext.Provider value={false}>
          <ReplyCommentsChip comments={items} storageKey={key} waiting={false} />
        </PaneShownContext.Provider>
      </SettingsProvider>,
    );
    expect(document.body.querySelector(".reply-comments-list")).toBeNull();
  });
});
