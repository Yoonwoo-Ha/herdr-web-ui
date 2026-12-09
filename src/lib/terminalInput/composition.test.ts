// Copyright (c) The xterm.js authors. MIT License.
// Adapted for Ovis.
import { afterEach, beforeEach, describe, expect, it, jest } from "bun:test";
import { CompositionHelper } from "./composition.ts";
import { fixture, dispatch, rect, type EventFields } from "./testDom.test.ts";

let editors: ReturnType<typeof fixture>[];
beforeEach(() => { editors = []; jest.useFakeTimers(); });
afterEach(() => { for (const e of editors) e.term.dispose(); jest.useRealTimers(); });

function editor(useTerminal = false) {
  const e = fixture();
  editors.push(e);
  const { host, term, sent } = e;
  const textarea = useTerminal ? term.textarea : host.screen.ownerDocument.createElement("textarea");
  const view = host.screen.ownerDocument.createElement("div");
  const echo = host.screen.ownerDocument.createElement("div");
  const helper = new CompositionHelper(textarea, view, echo, host, e.platform, (text) => sent.push(text), () => false);
  if (!useTerminal) {
    textarea.addEventListener("compositionstart", () => helper.compositionstart());
    textarea.addEventListener("compositionupdate", (ev) => helper.compositionupdate(ev));
    textarea.addEventListener("compositionend", () => helper.compositionend());
    textarea.addEventListener("keydown", (ev) => { helper.keydown(ev); });
    textarea.addEventListener("beforeinput", (ev: InputEvent) => helper.beforeinput(ev, true));
    textarea.addEventListener("input", (ev: InputEvent) => { helper.input(ev, true); });
  }
  const event = (type: string, fields?: EventFields) => dispatch(textarea, type, fields);
  const value = (text: string) => {
    textarea.value = text;
    textarea.selectionStart = textarea.selectionEnd = text.length;
  };
  const compose = (text: string) => {
    const prefix = textarea.value;
    event("keydown", { keyCode: 229 });
    event("compositionstart");
    let preedit = "";
    for (const character of text) {
      if (preedit) event("keydown", { keyCode: 229 });
      preedit += character;
      event("compositionupdate", { data: preedit });
      event("beforeinput", { inputType: "insertCompositionText", data: preedit, isComposing: true });
      value(prefix + preedit);
      event("input", { inputType: "insertCompositionText", data: preedit, isComposing: true });
      jest.runOnlyPendingTimers();
    }
    event("compositionend", { data: text });
    jest.runAllTimers();
  };
  const edit = (next: string, inputType = "insertText", data: string | null = " ") => {
    event("keydown", { keyCode: 229 });
    event("beforeinput", { inputType, data, isComposing: false });
    value(next);
    event("input", { inputType, data, isComposing: false });
    jest.runAllTimers();
  };
  return { sent, textarea, compose, edit, event, value, helper, term };
}
describe("terminal mobile composition input", () => {
  for (const inputType of ["insertReplacementText", "insertText"]) {
    it(`replaces Gboard's double space without resending the line (${inputType})`, () => {
      const e = editor();
      e.compose("word");
      e.edit("word ");
      e.compose("word");
      e.edit("word word ");
      e.edit("word word. ", inputType, ". ");
      expect(e.sent).toEqual(["word", " ", "word", " ", "\x7f. "]);
      e.compose("next");
      e.edit("word word. next ");
      e.edit("word word. next. ", inputType, ". ");
      expect(e.sent.slice(5)).toEqual(["next", " ", "\x7f. "]);
    });
  }

  it("replaces two already inserted spaces with a period and a space", () => {
    const e = editor();
    e.compose("word word");
    e.edit("word word  ");
    e.edit("word word. ", "insertReplacementText", ". ");
    expect(e.sent).toEqual(["word word", "  ", "\x7f\x7f. "]);
  });

  it("keeps plain appends, unchanged input and a single deletion", () => {
    const e = editor();
    e.compose("word word");
    e.edit("word word ");
    e.edit("word word ");
    e.edit("word word", "deleteContentBackward", null);
    expect(e.sent).toEqual(["word word", " ", "\x7f"]);
  });

  it("replaces a supplementary character without splitting its surrogate pair", () => {
    const e = editor();
    e.compose("word 😀");
    e.edit("word 😁", "insertReplacementText", "😁");
    expect(e.sent).toEqual(["word 😀", "\x7f😁"]);
  });

  it("drains adjacent compositions before an interrupting key", () => {
    const e = editor();
    e.event("compositionstart");
    e.value("니");
    e.event("compositionupdate", { data: "니" });
    jest.runOnlyPendingTimers();
    e.event("compositionend", { data: "니" });
    e.event("compositionstart");
    e.value("니다");
    e.event("compositionupdate", { data: "다" });
    e.event("compositionend", { data: "다" });
    e.event("keydown", { keyCode: 190 });
    jest.runAllTimers();
    expect(e.sent.join("")).toBe("니다");
  });

  it("forwards an edit before the end as an insertion without deleting other text", () => {
    const e = editor();
    e.compose("abcdef");
    e.textarea.selectionStart = e.textarea.selectionEnd = 3;
    e.event("keydown", { keyCode: 229 });
    e.textarea.value = "abcXdef";
    jest.runAllTimers();
    expect(e.sent).toEqual(["abcdef", "X"]);
  });

  for (const [name, clear] of [
    ["Enter", (e: ReturnType<typeof editor>) => e.event("keydown", { keyCode: 13 })],
    ["a paste or blur", (e: ReturnType<typeof editor>) => e.helper.finishReplacement()],
  ] as const) {
    it(`sends a pending edit before ${name} clears the textarea`, () => {
      const e = editor();
      e.compose("long command");
      e.event("keydown", { keyCode: 229 });
      e.value("long command.");
      clear(e);
      e.value("");
      jest.runAllTimers();
      expect(e.sent).toEqual(["long command", "."]);
    });
  }

  it("does not deliver a deferred edit after the terminal resets", () => {
    const e = editor();
    e.compose("word word");
    e.event("keydown", { keyCode: 229 });
    e.value("word word. ");
    e.helper.reset();
    jest.runAllTimers();
    expect(e.sent).toEqual(["word word"]);
  });

  // Gboard rewrites the word it sees before the caret, and the fallback sends that as DELs at the
  // shell cursor. A key that moved the cursor must leave none of the text before it there (#2836).
  const rewriteWord = (e: ReturnType<typeof editor>, word: string) =>
    e.edit(e.textarea.value.replace(/\S*$/, word), "insertReplacementText", word);
  for (const [name, key, sends] of [
    ["ArrowLeft", { key: "ArrowLeft", keyCode: 37 }, "\x1b[D"],
    ["Home", { key: "Home", keyCode: 36 }, "\x1b[H"],
    ["Tab", { key: "Tab", keyCode: 9 }, "\t"],
    ["Escape", { key: "Escape", keyCode: 27 }, "\x1b"],
    ["Ctrl+A", { key: "a", keyCode: 65, ctrlKey: true }, "\x01"],
    ["Alt+B", { key: "b", keyCode: 66, altKey: true }, "\x1bb"],
  ] as const) {
    it(`deletes nothing the user did not edit after ${name} moves the shell cursor`, () => {
      const e = editor(true);
      e.compose("abcdef");
      e.event("keydown", key);
      rewriteWord(e, "X");
      expect(e.sent).toEqual(["abcdef", sends, "X"]);
    });
  }

  it("deletes nothing the user did not edit after the embedder's input moves the shell cursor", () => {
    const e = editor(true);
    const { term } = e;
    e.compose("abcdef");
    term.input("\x1b[D");
    rewriteWord(e, "X");
    expect(e.sent).toEqual(["abcdef", "\x1b[D", "X"]);
  });

  it("leaves a just finished composition to its own send after the embedder's input", () => {
    const e = editor(true);
    const { term } = e;
    e.event("compositionstart");
    e.value("abc");
    e.event("compositionupdate", { data: "abc" });
    e.event("compositionend", { data: "abc" });
    term.input("\x1b[D");
    expect(e.sent).toEqual(["\x1b[D"]);
    jest.runAllTimers();
    expect(e.sent).toEqual(["\x1b[D", "abc"]);
  });
});

it("keeps the text typed before a Firefox preedit from scrolling the helper textarea", () => {
  const e = fixture({ platform: { platform: "Win32", userAgent: "Firefox/159.0" }, cursor: { x: 12, y: 3 }, cell: { width: 9, height: 17 } });
  editors.push(e);
  const { textarea } = e.term;
  Object.defineProperties(textarea, {
    clientWidth: { get: () => Math.round(parseFloat(textarea.style.width || "0")) },
    scrollWidth: { get: () => Math.max(textarea.clientWidth, textarea.value.length * 8) },
  });
  e.view.getBoundingClientRect = () => rect((e.view.textContent?.length ?? 0) * 9, 17);
  textarea.value = "ni hao shi ";
  dispatch(textarea, "compositionstart");
  dispatch(textarea, "compositionupdate", { data: "jie" });
  textarea.value += "jie";
  jest.runOnlyPendingTimers();
  expect(textarea.scrollWidth).toBe(textarea.clientWidth);
  expect(parseFloat(textarea.style.left) + parseFloat(textarea.style.width)).toBe(12 * 9 + 3 * 9);
  expect(textarea.style.top).toBe(3 * 17 + "px");
});

function appleEditor(platform: string, userAgent: string) {
  const e = fixture({ platform: { platform, userAgent } });
  editors.push(e);
  const { textarea } = e.term;
  const edit = (inputType: string, data: string | null, value: string) => {
    dispatch(textarea, "beforeinput", { inputType, data, isComposing: false });
    textarea.value = value;
    textarea.selectionStart = textarea.selectionEnd = value.length;
    dispatch(textarea, "input", { inputType, data, isComposing: false });
  };
  return { ...e, textarea, edit };
}

it("iPad WKWebView commits the corrected Hangul preedit before Enter, not the individual jamo", () => {
  const { textarea, sent, edit } = appleEditor("iPad", "Mozilla/5.0 AppleWebKit/605.1.15");
  dispatch(textarea, "keydown", { key: "ㅎ", keyCode: 12622 });
  dispatch(textarea, "keypress", { key: "ㅎ", charCode: 12622 });
  edit("insertText", "ㅎ", "ㅎ");
  dispatch(textarea, "keyup", { key: "ㅎ", keyCode: 12622 });
  dispatch(textarea, "keydown", { key: "ㅏ", keyCode: 12623 });
  edit("deleteContentBackward", null, "");
  edit("insertText", "하", "하");
  expect(sent).toEqual([]);
  dispatch(textarea, "keydown", { key: "Enter", keyCode: 13 });
  expect(sent).toEqual(["하", "\r"]);
});

it("Safari consumes the late Backspace for an already applied deletion from a Hangul preedit", () => {
  const { textarea, sent, edit } = appleEditor("MacIntel", "AppleWebKit/605.1.15 Version/26.0 Safari/605.1.15");
  edit("insertText", "한", "한");
  dispatch(textarea, "keydown", { keyCode: 229 });
  dispatch(textarea, "keyup", { keyCode: 229 });
  edit("deleteContentBackward", null, "하");
  const event = dispatch(textarea, "keydown", { key: "Backspace", keyCode: 8 });
  expect(event.defaultPrevented).toBe(true);
  dispatch(textarea, "keydown", { key: "Enter", keyCode: 13 });
  expect(sent).toEqual(["하", "\r"]);
});

it("Safari sends only the corrected dictation hypothesis before pasting", () => {
  const { term, sent, edit } = appleEditor("iPhone", "AppleWebKit/605.1.15 Safari/605.1.15");
  edit("insertReplacementText", "thi", "thi");
  edit("insertReplacementText", "this is", "this is");
  expect(sent).toEqual([]);
  term.paste(" pasted");
  expect(sent).toEqual(["this is", " pasted"]);
});

for (const matchingInsertion of [true, false]) {
  it(`holds an iOS whole-string key until a matching insertion or keyup (insertion: ${matchingInsertion})`, () => {
    const { term, textarea, sent, edit } = appleEditor("iPhone", "AppleWebKit/605.1.15 Safari/605.1.15");
    const text = "😀 translated phrase";
    const keys: string[] = [];
    term.onKey(({ key }) => keys.push(key));
    dispatch(textarea, "keydown", { key: text });
    dispatch(textarea, "keypress", { key: text, charCode: 0x1f600 });
    expect(sent).toEqual([]);
    if (matchingInsertion) edit("insertText", text, text);
    dispatch(textarea, "keyup", { key: text });
    const expected = [matchingInsertion ? text : "😀"];
    expect(sent).toEqual(expected);
    expect(keys).toEqual(expected);
  });
}

it("Linux defers a candidate digit and sends input once, with or without keypress", () => {
  const e = fixture({ platform: { platform: "Linux x86_64", userAgent: "Chrome/130.0" } });
  editors.push(e);
  const { textarea } = e.term;
  dispatch(textarea, "keydown", { key: "1", keyCode: 49 });
  expect(e.sent).toEqual([]);
  dispatch(textarea, "input", { inputType: "insertText", data: "你" });
  dispatch(textarea, "keyup", { key: "1", keyCode: 49 });
  dispatch(textarea, "keydown", { key: "2", keyCode: 50 });
  dispatch(textarea, "keypress", { key: "好", charCode: 22909 });
  dispatch(textarea, "input", { inputType: "insertText", data: "好" });
  expect(e.sent).toEqual(["你", "好"]);
});

// Recorded on macOS 27, Chrome 158, Pinyin - Simplified (#5122): the second " of “” keeps the key's own
// character in keydown, and only its keypress and insertion carry the input method's. A plain layout's comma
// has the same shape with its own character throughout.
for (const [key, keyCode, text] of [['"', 222, "”"], [",", 188, ","]] as const) {
  it(`sends the character a macOS input method put in for a key once: ${key} as ${text}`, () => {
    const e = fixture({ platform: { platform: "MacIntel", userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36" } });
    editors.push(e);
    const { textarea } = e.term;
    const shiftKey = key === '"';
    // a browser gives a canceled keydown no keypress, and a canceled keypress no insertion
    if (!dispatch(textarea, "keydown", { key, keyCode, shiftKey }).defaultPrevented
      && !dispatch(textarea, "keypress", { key, charCode: text.charCodeAt(0), shiftKey }).defaultPrevented) {
      dispatch(textarea, "beforeinput", { inputType: "insertText", data: text });
      textarea.value = text;
      textarea.selectionStart = textarea.selectionEnd = text.length;
      dispatch(textarea, "input", { inputType: "insertText", data: text });
    }
    dispatch(textarea, "keyup", { key, keyCode, shiftKey });
    jest.runAllTimers();
    expect(e.sent).toEqual([text]);
    // as when keydown sent the key: the textarea holds none of what the pty already has
    expect(textarea.value).toBe("");
  });
}

// Recorded on macOS 27, Chrome 158 (#5122): an input method that pairs symbols commits （） for ( and puts the caret between
// them with no key of its own (Chrome's second keydown carries the move, only selectionchange shows it). Then Pinyin
// composes 你好 in the pair and its comma goes out from its keypress. Main sent （）好），.
function pairedEditor(applicationCursorKeys = false) {
  const e = fixture({ platform: { platform: "MacIntel", userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36" } });
  editors.push(e);
  e.modes.applicationCursorKeys = applicationCursorKeys;
  const { textarea } = e.term;
  const value = (text: string, caret = text.length) => {
    textarea.value = text;
    textarea.selectionStart = textarea.selectionEnd = caret;
  };
  const pair = () => {
    const head = textarea.value.substring(0, textarea.selectionStart);
    const paired = head + "（）" + textarea.value.substring(textarea.selectionEnd);
    dispatch(textarea, "keydown", { key: "Shift", keyCode: 16, shiftKey: true });
    dispatch(textarea, "keydown", { key: "(", keyCode: 229, shiftKey: true });
    dispatch(textarea, "beforeinput", { inputType: "insertText", data: "（）" });
    value(paired, head.length + 2);
    dispatch(textarea, "input", { inputType: "insertText", data: "（）" });
    dispatch(textarea, "keyup", { key: "(", keyCode: 57, shiftKey: true });
    if (!dispatch(textarea, "keydown", { key: "(", keyCode: 57, shiftKey: true }).defaultPrevented) value(paired, head.length + 1);
    dispatch(textarea, "selectionchange");
    dispatch(textarea, "keyup", { key: "(", keyCode: 57, shiftKey: true });
    dispatch(textarea, "keyup", { key: "Shift", keyCode: 16 });
    jest.runAllTimers();
  };
  const compose = (keys: string, text: string) => {
    const head = textarea.value.substring(0, textarea.selectionStart);
    const tail = textarea.value.substring(textarea.selectionEnd);
    dispatch(textarea, "keydown", { key: keys[0], keyCode: 229 });
    dispatch(textarea, "compositionstart");
    for (const preedit of [...[...keys].map((_, i) => keys.slice(0, i + 1)), text]) {
      dispatch(textarea, "compositionupdate", { data: preedit });
      dispatch(textarea, "beforeinput", { inputType: "insertCompositionText", data: preedit, isComposing: true });
      value(head + preedit + tail, head.length + preedit.length);
      dispatch(textarea, "input", { inputType: "insertCompositionText", data: preedit, isComposing: true });
      dispatch(textarea, "selectionchange");
      jest.runOnlyPendingTimers();
    }
    dispatch(textarea, "compositionend", { data: text });
    dispatch(textarea, "selectionchange");
    jest.runAllTimers();
  };
  const comma = () => {
    if (!dispatch(textarea, "keydown", { key: "，", keyCode: 188 }).defaultPrevented
      && !dispatch(textarea, "keypress", { key: "，", charCode: 0xff0c }).defaultPrevented) {
      value(textarea.value.substring(0, textarea.selectionStart) + "，" + textarea.value.substring(textarea.selectionEnd), textarea.selectionStart + 1);
      dispatch(textarea, "input", { inputType: "insertText", data: "，" });
    }
    dispatch(textarea, "keyup", { key: "，", keyCode: 188 });
    jest.runAllTimers();
  };
  return { ...e, textarea, value, pair, compose, comma };
}

it("moves the pty cursor into a pair an input method put the caret in, and types there", () => {
  const e = pairedEditor();
  e.pair();
  e.compose("nihao", "你好");
  e.comma();
  expect(e.sent).toEqual(["（）", "\x1b[D", "你好", "，"]);
  // the next pair inside the first: its own caret move, in application cursor mode too
  const app = pairedEditor(true);
  app.pair();
  app.pair();
  expect(app.sent).toEqual(["（）", "\x1bOD", "（）", "\x1bOD"]);
});

it("sends a caret moved forward over the closing symbol as a right arrow, and a longer move one arrow at a time", () => {
  const e = pairedEditor();
  e.pair();
  e.value("（）", 2);
  dispatch(e.textarea, "selectionchange");
  e.value("（）", 0);
  dispatch(e.textarea, "selectionchange");
  expect(e.sent).toEqual(["（）", "\x1b[D", "\x1b[C", "\x1b[D", "\x1b[D"]);
});

it("moves the pty cursor for a pair committed with the caret already between, before a composition that begins there", () => {
  const e = pairedEditor();
  dispatch(e.textarea, "keydown", { key: "(", keyCode: 229 });
  dispatch(e.textarea, "beforeinput", { inputType: "insertText", data: "（）" });
  e.value("（）", 1);
  dispatch(e.textarea, "input", { inputType: "insertText", data: "（）" });
  dispatch(e.textarea, "keyup", { key: "(", keyCode: 57 });
  jest.runAllTimers();
  // its selectionchange still queued when the next composition begins
  e.compose("nihao", "你好");
  expect(e.sent).toEqual(["（）", "\x1b[D", "你好"]);
});

it("sends no move for a caret a shortcut moves over composed text (Cmd+Left)", () => {
  const e = pairedEditor();
  e.compose("nihao", "你好");
  if (!dispatch(e.textarea, "keydown", { key: "ArrowLeft", keyCode: 37, metaKey: true }).defaultPrevented) e.value("你好", 0);
  dispatch(e.textarea, "selectionchange");
  expect(e.sent).toEqual(["你好"]);
});

it("Safari measures a key's still open 229 edit from the caret the input method moved", () => {
  const e = fixture({ platform: { platform: "MacIntel", userAgent: "AppleWebKit/605.1.15 Version/26.0 Safari/605.1.15" } });
  editors.push(e);
  const { textarea } = e.term;
  const insert = (data: string, value: string, caret: number) => {
    dispatch(textarea, "beforeinput", { inputType: "insertText", data });
    textarea.value = value;
    textarea.selectionStart = textarea.selectionEnd = caret;
    dispatch(textarea, "input", { inputType: "insertText", data });
  };
  dispatch(textarea, "keydown", { keyCode: 229 });
  insert("（）", "（）", 2);
  textarea.selectionStart = textarea.selectionEnd = 1;
  dispatch(textarea, "selectionchange");
  insert("x", "（x）", 2);
  dispatch(textarea, "keyup", { keyCode: 229 });
  jest.runAllTimers();
  expect(e.sent).toEqual(["（）", "\x1b[D", "x"]);
});

it("sends no move for a caret over text no edit put in the textarea", () => {
  const e = pairedEditor();
  // iOS's held-Backspace space, a copy's selection: put there without an edit, never sent
  e.value(" ", 1);
  dispatch(e.textarea, "selectionchange");
  e.value(" ", 0);
  dispatch(e.textarea, "selectionchange");
  // a key typed after that space: only it reached the pty, so a move over the space too is no input method's
  dispatch(e.textarea, "beforeinput", { inputType: "insertText", data: "x" });
  e.value(" x", 2);
  dispatch(e.textarea, "input", { inputType: "insertText", data: "x" });
  e.value(" x", 0);
  dispatch(e.textarea, "selectionchange");
  expect(e.sent).toEqual(["x"]);
  e.sent.length = 0;
  e.value("");
  e.pair();
  e.textarea.value = "copied";
  dispatch(e.textarea, "selectionchange");
  e.value("copied", 0);
  dispatch(e.textarea, "selectionchange");
  expect(e.sent).toEqual(["（）", "\x1b[D"]);
});

it("Linux sends a multi-character candidate picked before the keyup of a punctuation key", () => {
  const e = fixture({ platform: { platform: "Linux x86_64", userAgent: "Chrome/130.0" } });
  editors.push(e);
  const { textarea } = e.term;
  dispatch(textarea, "keydown", { key: ".", keyCode: 190 });
  dispatch(textarea, "keypress", { key: ".", charCode: 46 });
  dispatch(textarea, "keydown", { key: "3", keyCode: 51 });
  dispatch(textarea, "input", { inputType: "insertText", data: "的地" });
  dispatch(textarea, "keyup", { key: ".", keyCode: 190 });
  dispatch(textarea, "keyup", { key: "3", keyCode: 51 });
  expect(e.sent).toEqual([".", "的地"]);
});

it("clamps the textarea to the visible screen and aligns the clipped preedit to its end", () => {
  const e = fixture({ cursor: { x: 12, y: 4 } });
  editors.push(e);
  e.view.getBoundingClientRect = () => rect(300, 14);
  const bounds = { left: 20, top: 0, right: 90, bottom: 42 };
  e.term.setTextAreaViewportBounds(bounds);
  const { textarea } = e.term;
  expect([textarea.style.left, textarea.style.top, textarea.style.width]).toEqual(["80px", "28px", "10px"]);
  dispatch(textarea, "compositionstart");
  dispatch(textarea, "compositionupdate", { data: "a long provisional phrase" });
  expect([e.view.style.left, e.view.style.top, e.view.style.maxWidth, e.view.style.display, e.view.style.justifyContent])
    .toEqual(["20px", "28px", "70px", "flex", "flex-end"]);
});

it("disposal discards a commit deferred by compositionend", () => {
  const e = fixture();
  editors.push(e);
  const { textarea } = e.term;
  dispatch(textarea, "compositionstart");
  dispatch(textarea, "compositionupdate", { data: "abc" });
  textarea.value = "abc";
  dispatch(textarea, "compositionend", { data: "abc" });
  e.term.dispose();
  jest.runAllTimers();
  expect(e.sent).toEqual([]);
});

describe("iOS third-party keyboard IPC-delayed keyCode 229 input", () => {
  it("delivers insertText that arrives in a later IPC turn after keydown(229) and setTimeout(0)", () => {
    const { textarea, sent, edit } = appleEditor("iPhone", "AppleWebKit/605.1.15 Safari/605.1.15");
    dispatch(textarea, "keydown", { key: "你好", keyCode: 229 });
    // The 0ms fallback fires before the keyboard extension delivers beforeinput/input across IPC.
    jest.runAllTimers();
    expect(sent).toEqual([]);
    edit("insertText", "你好", "你好");
    dispatch(textarea, "keyup", { key: "你好", keyCode: 229 });
    jest.runAllTimers();
    expect(sent).toEqual(["你好"]);

    // Subsequent ASCII / TUI trigger characters arriving the same way send once each without clearing textarea.
    dispatch(textarea, "keydown", { key: "/", keyCode: 229 });
    jest.runAllTimers();
    edit("insertText", "/", "你好/");
    dispatch(textarea, "keyup", { key: "/", keyCode: 229 });
    expect(sent).toEqual(["你好", "/"]);
    expect(textarea.value).toBe("你好/");
  });

  it("delivers delayed suffix replacement edits with code-point DEL diffs instead of hijacking them as dictation", () => {
    const { textarea, sent, edit } = appleEditor("iPhone", "AppleWebKit/605.1.15 Safari/605.1.15");
    dispatch(textarea, "keydown", { key: "hi ", keyCode: 229 });
    jest.runAllTimers();
    edit("insertText", "hi ", "hi ");
    dispatch(textarea, "keyup", { key: "hi ", keyCode: 229 });

    // Suffix replacement (collapsed caret at end, matching dictation's caret check, but armed by keydown 229)
    dispatch(textarea, "keydown", { key: ". ", keyCode: 229 });
    jest.runAllTimers();
    edit("insertReplacementText", ". ", "hi. ");
    dispatch(textarea, "keyup", { key: ". ", keyCode: 229 });
    expect(sent).toEqual(["hi ", "\x7f. "]);
  });

  it("forwards every edit of one keydown(229): a delete then an insertion", () => {
    const { textarea, sent, edit } = appleEditor("iPhone", "AppleWebKit/605.1.15 Safari/605.1.15");
    dispatch(textarea, "keydown", { key: "hi ", keyCode: 229 });
    jest.runAllTimers();
    edit("insertText", "hi ", "hi ");
    dispatch(textarea, "keyup", { key: "hi ", keyCode: 229 });

    // A double-space period: the keyboard deletes the space, then inserts ". ".
    dispatch(textarea, "keydown", { key: " ", keyCode: 229 });
    jest.runAllTimers();
    edit("deleteContentBackward", null, "hi");
    edit("insertText", ". ", "hi. ");
    dispatch(textarea, "keyup", { key: " ", keyCode: 229 });
    jest.runAllTimers();
    expect(sent).toEqual(["hi ", "\x7f", ". "]);
  });

  it("delivers overlapping rapid keydown(229) bursts without dropping or duplicating trailing chunks", () => {
    const { textarea, sent, edit } = appleEditor("iPhone", "AppleWebKit/605.1.15 Safari/605.1.15");
    dispatch(textarea, "keydown", { key: "今天", keyCode: 229 });
    dispatch(textarea, "keydown", { key: "天气", keyCode: 229 });
    jest.runAllTimers();
    edit("insertText", "今天", "今天");
    dispatch(textarea, "keyup", { key: "今天", keyCode: 229 });
    edit("insertText", "天气", "今天天气");
    dispatch(textarea, "keyup", { key: "天气", keyCode: 229 });
    jest.runAllTimers();
    expect(sent).toEqual(["今天", "天气"]);
  });

  it("sends CR and clears textarea on delayed insertLineBreak after keydown(229)", () => {
    const { textarea, sent, edit } = appleEditor("iPhone", "AppleWebKit/605.1.15 Safari/605.1.15");
    dispatch(textarea, "keydown", { key: "ls", keyCode: 229 });
    jest.runAllTimers();
    edit("insertText", "ls", "ls");
    dispatch(textarea, "keyup", { key: "ls", keyCode: 229 });

    dispatch(textarea, "keydown", { key: "Enter", keyCode: 229 });
    jest.runAllTimers();
    edit("insertLineBreak", null, "ls\n");
    dispatch(textarea, "keyup", { key: "Enter", keyCode: 229 });
    expect(sent).toEqual(["ls", "\r"]);
    expect(textarea.value).toBe("");
  });

  it("clears an unused keydown(229) on keyup so later Apple dictation still buffers normally", () => {
    const { term, textarea, sent, edit } = appleEditor("iPhone", "AppleWebKit/605.1.15 Safari/605.1.15");
    dispatch(textarea, "keydown", { key: "Process", keyCode: 229 });
    jest.runAllTimers();
    dispatch(textarea, "keyup", { key: "Process", keyCode: 229 });

    // Apple native dictation has no keydown of its own; it must still buffer until commit.
    edit("insertReplacementText", "thi", "thi");
    edit("insertReplacementText", "this is", "this is");
    expect(sent).toEqual([]);
    term.paste("!");
    expect(sent).toEqual(["this is", "!"]);
  });

  for (const delayed of [true, false]) {
    it(`sends a whole-string keypress after keydown(229) once (delayed: ${delayed})`, () => {
      const { textarea, sent, edit } = appleEditor("iPhone", "AppleWebKit/605.1.15 Safari/605.1.15");
      dispatch(textarea, "keydown", { key: "你好", keyCode: 229 });
      if (delayed) jest.runAllTimers();
      dispatch(textarea, "keypress", { key: "你好", charCode: 20320 });
      edit("insertText", "你好", "你好");
      dispatch(textarea, "keyup", { key: "你好", keyCode: 229 });
      jest.runAllTimers();
      expect(sent).toEqual(["你好"]);
    });
  }

  for (const delayed of [true, false]) {
    it(`sends a one-character keypress after keydown(229) once (delayed: ${delayed})`, () => {
      const { textarea, sent, edit } = appleEditor("iPhone", "AppleWebKit/605.1.15 Safari/605.1.15");
      dispatch(textarea, "keydown", { key: "/", keyCode: 229 });
      if (delayed) jest.runAllTimers();
      dispatch(textarea, "keypress", { key: "/", charCode: 47 });
      edit("insertText", "/", "/");
      dispatch(textarea, "keyup", { key: "/", keyCode: 229 });
      jest.runAllTimers();
      expect(sent).toEqual(["/"]);
    });
  }

  for (const keyups of [0, 1]) {
    it(`buffers Apple dictation after keydown(229)s whose keyups were lost (keyups: ${keyups} of 3)`, () => {
      const { term, textarea, sent, edit } = appleEditor("iPhone", "AppleWebKit/605.1.15 Safari/605.1.15");
      for (let i = 0; i < 3; i++) dispatch(textarea, "keydown", { key: "x", keyCode: 229 });
      jest.runAllTimers();
      edit("insertText", "x", "x");
      for (let i = 0; i < keyups; i++) dispatch(textarea, "keyup", { key: "x", keyCode: 229 });
      jest.runAllTimers();
      expect(sent).toEqual(["x"]);

      // The user starts dictating a few seconds later.
      jest.advanceTimersByTime(3000);
      edit("insertReplacementText", "thi", "xthi");
      edit("insertReplacementText", "this", "xthis");
      expect(sent).toEqual(["x"]);
      term.paste("!");
      expect(sent).toEqual(["x", "this", "!"]);
    });
  }

  it("does not double-send when input arrives synchronously before setTimeout(0)", () => {
    const { textarea, sent, edit } = appleEditor("iPhone", "AppleWebKit/605.1.15 Safari/605.1.15");
    dispatch(textarea, "keydown", { key: "ok", keyCode: 229 });
    edit("insertText", "ok", "ok");
    dispatch(textarea, "keyup", { key: "ok", keyCode: 229 });
    jest.runAllTimers();
    expect(sent).toEqual(["ok"]);
  });
});

describe("a key-bar key over a composition (commitNow, flushCommits, markCompositionSent)", () => {
  // a preedit under way: the updates arrive, the input method has not ended it
  function preedit(e: ReturnType<typeof editor>, text: string) {
    const prefix = e.textarea.value;
    e.event("keydown", { keyCode: 229 });
    e.event("compositionstart");
    e.event("compositionupdate", { data: text });
    e.value(prefix + text);
    e.event("input", { inputType: "insertCompositionText", data: text, isComposing: true });
  }

  it("sends the whole preedit once, before the key, even before the update's timer ran, and not again at its end", () => {
    const e = editor();
    preedit(e, "가나");
    e.helper.commitNow();
    e.sent.push("<key>");
    e.event("compositionend", { data: "가나" });
    jest.runAllTimers();
    expect(e.sent).toEqual(["가나", "<key>"]);
  });

  it("sends a commit the input method ended but whose deferred send has not run yet, before the key", () => {
    const e = editor();
    preedit(e, "가");
    e.event("compositionend", { data: "가" });
    e.helper.commitNow();
    e.sent.push("<key>");
    jest.runAllTimers();
    expect(e.sent).toEqual(["가", "<key>"]);
  });

  it("counts a composed letter as sent, keeps the commit before it, and sends what is composed after it", () => {
    const e = editor();
    preedit(e, "가");
    e.event("compositionend", { data: "가" });
    preedit(e, "c");
    expect(e.helper.unsentComposition()).toBe("c");
    e.helper.flushCommits();
    e.sent.push("<chord>");
    e.helper.markCompositionSent();
    e.event("compositionupdate", { data: "cd" });
    e.value("가cd");
    e.event("compositionend", { data: "cd" });
    jest.runAllTimers();
    expect(e.sent).toEqual(["가", "<chord>", "d"]);
    expect(e.helper.unsentComposition()).toBe("");
  });
});

// Samsung Keyboard types each Latin letter as keydown(229) and insertText (its on-device trace in stablyai/orca#50460)
// and composes the word before the caret again, on space or for a suggestion. Android's setComposingRegion reaches
// Blink as a compositionstart with no data and an update naming the word (SetCompositionFromExistingText); a
// composition over a selected range (Chrome 133 on Android 16, Input.imeSetComposition) starts with it selected.
// Chrome selects the composition's range before each edit of it.
describe("a composition an Android keyboard starts on the word it already let out", () => {
  function samsung() {
    const e = fixture({ platform: { platform: "Linux armv8l", userAgent: "Mozilla/5.0 (Linux; Android 16) Chrome/133.0.0.0 Mobile Safari/537.36" } });
    editors.push(e);
    const { textarea } = e.term;
    const set = (value: string, start = value.length, end = start) => {
      textarea.value = value;
      textarea.selectionStart = start;
      textarea.selectionEnd = end;
    };
    const letter = (data: string) => {
      dispatch(textarea, "keydown", { key: "Unidentified", keyCode: 229 });
      dispatch(textarea, "beforeinput", { inputType: "insertText", data });
      set(textarea.value + data);
      dispatch(textarea, "input", { inputType: "insertText", data });
      dispatch(textarea, "keyup", { key: "Unidentified", keyCode: 229 });
      jest.runAllTimers();
    };
    // the keyboard composes the word before the caret again, then edits it; what the composition view drew after each step
    const recompose = (word: string, edits: string[], shape: "region" | "selected", end = true) => {
      const head = textarea.value.slice(0, textarea.value.length - word.length);
      const drawn: string[] = [];
      if (shape === "selected") {
        set(textarea.value, head.length, textarea.value.length);
        dispatch(textarea, "compositionstart", { data: word });
      } else {
        dispatch(textarea, "compositionstart", { data: "" });
        if (word) {
          dispatch(textarea, "compositionupdate", { data: word });
          drawn.push(e.view.textContent ?? "");
        }
      }
      for (const data of edits) {
        set(textarea.value, head.length, textarea.value.length);
        dispatch(textarea, "compositionupdate", { data });
        dispatch(textarea, "beforeinput", { inputType: "insertCompositionText", data, isComposing: true });
        set(head + data);
        dispatch(textarea, "input", { inputType: "insertCompositionText", data, isComposing: true });
        drawn.push(e.view.textContent ?? "");
        jest.runOnlyPendingTimers();
      }
      if (end) dispatch(textarea, "compositionend", { data: edits.at(-1) ?? word });
      return drawn;
    };
    return { e, textarea, letter, recompose };
  }

  for (const shape of ["region", "selected"] as const) {
    it(`draws and sends only what follows the word, when Korean goes on from an English word (${shape})`, () => {
      const { e, letter, recompose } = samsung();
      for (const data of "hello") letter(data);
      const drawn = recompose("hello", ["hello\u314e", "hello\ud558", "hello\ud55c"], shape);
      letter(" ");
      expect(drawn.filter(Boolean)).toEqual(["\u314e", "\ud558", "\ud55c"]);
      expect(e.sent.join("")).toBe("hello\ud55c ");
    });
  }

  it("draws and sends nothing for the word checked again on space, nor DELs for a suggestion that changed it", () => {
    const { e, letter, recompose } = samsung();
    for (const data of "helo") letter(data);
    expect(recompose("helo", [], "region")).toEqual([""]);
    jest.runAllTimers();
    expect(recompose("helo", ["hello"], "region")).toEqual(["", ""]);
    letter(" ");
    expect(e.sent.join("")).toBe("helo ");
  });

  it("sends what follows the word once when a key-bar key commits it before the keyboard does", () => {
    const { e, letter, recompose } = samsung();
    for (const data of "hello") letter(data);
    recompose("hello", ["hello\ud55c"], "region", false);
    e.term.commitComposition();
    expect(e.sent.join("")).toBe("hello\ud55c");
    dispatch(e.term.textarea, "compositionend", { data: "hello\ud55c" });
    jest.runAllTimers();
    expect(e.sent.join("")).toBe("hello\ud55c");
  });

  it("takes nothing over from a right-click's selection, which the pty never got", () => {
    const { e, textarea } = samsung();
    Object.assign(e.host, { selectionText: () => "status" });
    dispatch(e.host.element, "contextmenu", { button: 2 });
    // what textarea.select() does in a browser
    textarea.selectionStart = 0;
    textarea.selectionEnd = textarea.value.length;
    dispatch(textarea, "compositionstart", { data: "status" });
    dispatch(textarea, "compositionupdate", { data: "status!" });
    dispatch(textarea, "beforeinput", { inputType: "insertCompositionText", data: "status!", isComposing: true });
    expect(e.view.textContent).toBe("status!");
  });

  it("sends a word whose commit is still deferred before a composition takes it over", () => {
    const { e, recompose } = samsung();
    recompose("", ["\ud55c", "\ud55c\uae00"], "region");
    recompose("\ud55c\uae00", ["\ud55c\uae00\u314e"], "region");
    jest.runAllTimers();
    expect(e.sent.join("")).toBe("\ud55c\uae00\u314e");
  });

  it("leaves a composition begun where an emptied one began to its own commit", () => {
    const { e, recompose } = samsung();
    recompose("", ["\u314e", ""], "region");
    recompose("", ["x", "y"], "region");
    jest.runAllTimers();
    expect(e.sent).toEqual(["y"]);
  });
});

// A committed syllable reaches the screen only when the pty echoes it. Until a drawn frame shows it, it stays drawn
// where it was composed and the next syllable is composed after it: at an 80 ms round trip each one vanished for
// a frame or more, and the next jamo sat in its cell.
describe("a commit waiting for its echo", () => {
  function korean() {
    const start = { x: 4, y: 2 };
    const e = fixture({ cursor: start, cell: { width: 10, height: 14 } });
    editors.push(e);
    let cursor = start;
    e.host.cursor = () => cursor;
    // the cells the program has drawn on the row typed into
    const shown: string[] = [];
    e.host.cellText = (x, y) => y === start.y ? shown[x] ?? "" : "";
    const { textarea } = e.term;
    const compose = (preedit: string) => {
      const prefix = textarea.value;
      dispatch(textarea, "compositionstart");
      textarea.value = prefix + preedit;
      textarea.selectionStart = textarea.selectionEnd = textarea.value.length;
      dispatch(textarea, "compositionupdate", { data: preedit });
    };
    const commit = (syllable: string) => {
      dispatch(textarea, "compositionend", { data: syllable });
      jest.advanceTimersByTime(1);
    };
    // the program's echo of what was sent, up to column x, parsed (the cursor moved), then drawn
    const parsed = (x: number) => { cursor = { x, y: start.y }; e.term.cursorMoved(); };
    const drawn = (x: number) => {
      let column = start.x;
      for (const character of e.sent.join("")) {
        if (column >= x) break;
        shown[column] = character;
        column += /[\uac00-\ud7a3]/.test(character) ? 2 : 1;
      }
      parsed(x);
      e.term.drawn();
    };
    const held = () => e.echo.style.display === "none" ? "" : e.echo.textContent;
    return { e, compose, commit, parsed, drawn, held };
  }

  it("keeps the syllable drawn and composes the next jamo after it until a drawn frame shows the echo", () => {
    const { e, compose, commit, parsed, drawn, held } = korean();
    compose("\uc548");
    commit("\uc548");
    compose("\u3134");
    expect(e.sent).toEqual(["\uc548"]);
    expect(held()).toBe("\uc548");
    expect([e.echo.style.left, e.echo.style.top]).toEqual(["40px", "28px"]);
    expect(e.view.style.left).toBe("60px");
    // parsed but not drawn yet: nothing moves
    parsed(6);
    expect([held(), e.view.style.left]).toEqual(["\uc548", "60px"]);
    drawn(6);
    expect([held(), e.view.style.left]).toEqual(["", "60px"]);
  });

  it("draws the syllable from compositionend on, and then what its commit read from the textarea", () => {
    const { e, compose, held } = korean();
    compose("\uc548");
    dispatch(e.term.textarea, "compositionend", { data: "\uc548" });
    expect([e.sent, held()]).toEqual([[], "\uc548"]);
    // the final consonant moved on to the next syllable before the commit was read
    e.term.textarea.value = "\uc544";
    jest.advanceTimersByTime(1);
    expect([e.sent, held()]).toEqual([["\uc544"], "\uc544"]);
  });

  it("keeps what the echo has not reached yet when syllables commit faster than it comes", () => {
    const { e, compose, commit, drawn, held } = korean();
    compose("\uc548");
    commit("\uc548");
    compose("\ub155");
    commit("\ub155");
    expect(held()).toBe("\uc548\ub155");
    drawn(6);
    expect([held(), e.echo.style.left]).toEqual(["\ub155", "60px"]);
    drawn(8);
    expect(held()).toBe("");
  });

  it("stops drawing a commit whose echo has not come in 400 ms", () => {
    const { compose, commit, held } = korean();
    compose("\uc548");
    commit("\uc548");
    jest.advanceTimersByTime(390);
    expect(held()).toBe("\uc548");
    jest.advanceTimersByTime(20);
    expect(held()).toBe("");
  });

  it("gives a syllable committed while one waits its own 400 ms, not what is left of the first one's", () => {
    const { compose, commit, held } = korean();
    compose("\uc548");
    commit("\uc548");
    jest.advanceTimersByTime(300);
    compose("\ub155");
    commit("\ub155");
    expect(held()).toBe("\uc548\ub155");
    // 410 ms after the first commit, 110 ms after the second: the second's echo can still come
    jest.advanceTimersByTime(110);
    expect(held()).toBe("\uc548\ub155");
    jest.advanceTimersByTime(300);
    expect(held()).toBe("");
  });

  it("draws nothing it sent at a masked prompt", () => {
    const { e, compose, commit, held } = korean();
    e.host.secretUp = () => true;
    compose("\ube44");
    commit("\ube44");
    expect(e.sent).toEqual(["\ube44"]);
    expect([held(), e.echo.textContent]).toEqual(["", ""]);
  });

  it("draws a space typed after it, and drops it for other typed text, which no composition showed", () => {
    const { e, compose, commit, held } = korean();
    const type = (key: string, keyCode: number) => {
      if (!dispatch(e.term.textarea, "keydown", { key, keyCode }).defaultPrevented) dispatch(e.term.textarea, "keypress", { key, charCode: key.charCodeAt(0) });
    };
    compose("\uc548");
    commit("\uc548");
    type(" ", 32);
    expect([e.sent, held()]).toEqual([["\uc548", " "], "\uc548 "]);
    type("a", 65);
    expect([e.sent, held()]).toEqual([["\uc548", " ", "a"], ""]);
  });

  it("keeps it until a drawn frame shows it, wherever the cursor is, as herdr's redraw of a pane in parts leaves it", () => {
    const { e, compose, commit, parsed, drawn, held } = korean();
    compose("\uc548");
    commit("\uc548");
    // the cursor past the syllable, its row not drawn yet
    parsed(6);
    e.term.drawn();
    expect(held()).toBe("\uc548");
    drawn(6);
    expect(held()).toBe("");
  });

  it("keeps it when the input viewport is set again, as the mount does after every drawn frame", () => {
    const { e, compose, commit, held } = korean();
    compose("\uc548");
    commit("\uc548");
    e.term.setTextAreaViewportBounds({ left: 0, top: 0, right: 800, bottom: 336 });
    expect([held(), e.echo.style.left]).toEqual(["\uc548", "40px"]);
  });

  it("drops it once the view is scrolled back off the cursor", () => {
    const { e, compose, commit, held } = korean();
    compose("\uc548");
    commit("\uc548");
    e.host.cursor = () => null;
    e.term.drawn();
    expect(held()).toBe("");
  });

  it("drops it for a key that moves the cursor elsewhere, and on a reset", () => {
    const { e, compose, commit, held } = korean();
    compose("\uc548");
    commit("\uc548");
    dispatch(e.term.textarea, "keydown", { key: "Backspace", keyCode: 8 });
    expect(e.sent).toEqual(["\uc548", "\x7f"]);
    expect(held()).toBe("");
    compose("\ub155");
    commit("\ub155");
    expect(held()).toBe("\ub155");
    e.term.reset();
    expect(held()).toBe("");
  });
});
