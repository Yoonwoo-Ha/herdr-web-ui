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
  const helper = new CompositionHelper(textarea, view, host, e.platform, (text) => sent.push(text), () => false);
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

function appleEditor(platform: string, userAgent: string, maxTouchPoints = 0) {
  const e = fixture({ platform: { platform, userAgent, maxTouchPoints } });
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

for (const [stroke, completed] of [["ㆍ", "러"], ["ᆢ", "려"]] as const) {
  it(`keeps a Cheonjiin consonant editable when ${stroke} follows it without a composition event`, () => {
    const { textarea, sent, edit, view } = appleEditor("iPhone", "AppleWebKit/605.1.15");
    edit("insertText", "ㄹ", "ㄹ");
    edit("insertText", stroke, "ㄹ" + stroke);
    expect(sent).toEqual([]);
    expect(view.textContent).toBe("ㄹ" + stroke);
    edit("deleteContentBackward", null, "ㄹ");
    edit("deleteContentBackward", null, "");
    edit("insertText", completed, completed);
    dispatch(textarea, "keydown", { key: "Enter", keyCode: 13 });
    expect(sent).toEqual([completed, "\r"]);
  });
}

it("erasing a Cheonjiin vowel stroke and consonant sends neither ahead of a paste", () => {
  const { term, sent, edit } = appleEditor("iPhone", "AppleWebKit/605.1.15 Safari/605.1.15");
  edit("insertText", "글", "글");
  edit("insertText", "ㄴ", "글ㄴ");
  edit("insertText", "ㆍ", "글ㄴㆍ");
  edit("deleteContentBackward", null, "글ㄴ");
  edit("deleteContentBackward", null, "글");
  term.paste("!");
  expect(sent).toEqual(["글", "!"]);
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

const SAFARI = "AppleWebKit/605.1.15 Version/26.0 Safari/605.1.15";
/** Of a second space soon after the first macOS makes a full stop: Safari tells of it as a change of the last character. */
function madeOf(textarea: HTMLTextAreaElement, value: string, data = ". ", inputType = "insertReplacementText") {
  textarea.value = value;
  [textarea.selectionStart, textarea.selectionEnd] = [value.length - 1, value.length];
  return dispatch(textarea, "beforeinput", { inputType, data, isComposing: false });
}

for (const before of ["", "한"]) {
  it(`Safari on a Mac types the second of two quick spaces, and the syllable after it (behind "${before}")`, () => {
    const { textarea, sent, host, modes } = appleEditor("MacIntel", SAFARI);
    const put = (inputType: string, data: string) => {
      dispatch(textarea, "beforeinput", { inputType, data, isComposing: false });
      const { value, selectionStart: from, selectionEnd: to } = textarea;
      textarea.value = value.slice(0, from) + data + value.slice(to);
      textarea.selectionStart = textarea.selectionEnd = from + data.length;
      dispatch(textarea, "input", { inputType, data, isComposing: false });
    };
    dispatch(textarea, "keydown", { key: " ", keyCode: 32 });
    dispatch(textarea, "keypress", { key: " ", charCode: 32 });
    dispatch(textarea, "keyup", { key: " ", keyCode: 32 });
    // a program that hears of the mouse is told of it in between
    Object.assign(modes, { mouseProtocol: "any", mouseEncoding: "sgr" });
    dispatch(host.element, "mousemove", { clientX: 25, clientY: 30 });
    // a typed space stands in the field as one that does not break
    expect(madeOf(textarea, `${before}\u00a0`).defaultPrevented).toBe(true);
    // the key comes after what was made of it
    dispatch(textarea, "keydown", { key: " ", keyCode: 229 });
    dispatch(textarea, "keyup", { key: " ", keyCode: 32 });
    jest.runAllTimers();
    put("insertText", "ㅎ");
    textarea.selectionStart -= 1;
    put("insertReplacementText", "하");
    dispatch(textarea, "keydown", { key: "Enter", keyCode: 13 });
    expect(sent).toEqual([" ", "\x1b[<35;3;3M", " ", "하", "\r"]);
  });
}

for (const [what, platform, touchPoints, value, data, inputType] of [
  ["a word dictated in the place of a space", "MacIntel", 0, "a ", "the"],
  ["a full stop in the place of a letter", "MacIntel", 0, "ab", ". "],
  ["a full stop and a space that somebody put there", "MacIntel", 0, "a ", ". ", "insertText"],
  ["the full stop an iPad makes, which calls itself a Mac", "MacIntel", 5, "a ", ". "],
  ["the full stop an iPhone makes", "iPhone", 0, "a ", ". "],
] as const) {
  it(`Safari puts in ${what}`, () => {
    const { textarea } = appleEditor(platform, SAFARI, touchPoints);
    expect(madeOf(textarea, value, data, inputType).defaultPrevented).toBe(false);
  });
}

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

// Recorded on macOS, Firefox 161 (Zen), 2-Set Korean: a period typed on 녕 goes down as keydown(229) while 녕 is
// composed, the input method ends 녕, and the period goes in in a later task, after the commit's deferred send has
// read the textarea, with no keypress. Main sent 안녕 and dropped the period. When the period goes in before the
// commit is read (lateInsert false), that commit sends it.
for (const lateInsert of [true, false]) {
  it(`sends a period that ends a Hangul syllable once, after it (Firefox; inserted after the commit read: ${lateInsert})`, () => {
    const e = fixture({ platform: { platform: "MacIntel", userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:161.0) Gecko/20100101 Firefox/161.0" } });
    editors.push(e);
    const { textarea } = e.term;
    const value = (text: string) => {
      textarea.value = text;
      textarea.selectionStart = textarea.selectionEnd = text.length;
    };
    const syllable = (head: string, preedits: string[], code: string) => {
      dispatch(textarea, "keydown", { key: "Process", code, keyCode: 229, isComposing: textarea.value !== head });
      if (textarea.value === head) dispatch(textarea, "compositionstart");
      for (const preedit of preedits) {
        dispatch(textarea, "compositionupdate", { data: preedit });
        dispatch(textarea, "beforeinput", { inputType: "insertCompositionText", data: preedit, isComposing: true });
        value(head + preedit);
        dispatch(textarea, "input", { inputType: "insertCompositionText", data: preedit, isComposing: true });
      }
      jest.runOnlyPendingTimers();
    };
    syllable("", ["\u3147"], "KeyD");
    syllable("", ["\uc544"], "KeyK");
    syllable("", ["\uc548"], "KeyS");
    dispatch(textarea, "keydown", { key: "Process", code: "KeyS", keyCode: 229, isComposing: true });
    dispatch(textarea, "compositionend", { data: "\uc548" });
    dispatch(textarea, "compositionstart");
    dispatch(textarea, "compositionupdate", { data: "\u3134" });
    value("\uc548\u3134");
    dispatch(textarea, "input", { inputType: "insertCompositionText", data: "\u3134", isComposing: true });
    jest.runOnlyPendingTimers();
    syllable("\uc548", ["\ub140"], "KeyU");
    syllable("\uc548", ["\ub155"], "KeyD");
    expect(e.sent).toEqual(["\uc548"]);

    dispatch(textarea, "keydown", { key: "Process", code: "Period", keyCode: 229, isComposing: true });
    jest.runOnlyPendingTimers();
    dispatch(textarea, "compositionend", { data: "\ub155" });
    dispatch(textarea, "input", { inputType: "insertCompositionText", data: "\ub155", isComposing: false });
    if (lateInsert) jest.runOnlyPendingTimers();
    dispatch(textarea, "beforeinput", { inputType: "insertText", data: "." });
    value("\uc548\ub155.");
    dispatch(textarea, "input", { inputType: "insertText", data: "." });
    jest.runAllTimers();
    dispatch(textarea, "keyup", { key: ".", code: "Period", keyCode: 190 });
    jest.runAllTimers();
    expect(e.sent.join("")).toBe("\uc548\ub155.");
  });
}

for (const [when, late] of [["in the same moment", false], ["a moment later", true]] as const) it(`text put in without a key behind a syllable goes out behind it, and once (${when})`, () => {
  const e = fixture();
  editors.push(e);
  const { textarea } = e.term;
  const value = (text: string) => {
    textarea.value = text;
    textarea.selectionStart = textarea.selectionEnd = text.length;
  };
  const put = (text: string) => {
    dispatch(textarea, "beforeinput", { inputType: "insertText", data: text });
    value(textarea.value + text);
    dispatch(textarea, "input", { inputType: "insertText", data: text });
  };
  const syllable = (text: string) => {
    const head = textarea.value;
    dispatch(textarea, "keydown", { key: "Process", keyCode: 229 });
    dispatch(textarea, "compositionstart");
    dispatch(textarea, "compositionupdate", { data: text });
    dispatch(textarea, "beforeinput", { inputType: "insertCompositionText", data: text, isComposing: true });
    value(head + text);
    dispatch(textarea, "input", { inputType: "insertCompositionText", data: text, isComposing: true });
    dispatch(textarea, "keyup", { key: "Process", keyCode: 229 });
    jest.runOnlyPendingTimers();
    dispatch(textarea, "compositionend", { data: text });
  };
  syllable("\ud55c");
  if (late) jest.runAllTimers();
  put("')");
  put("\u{1f600}");
  jest.runAllTimers();
  expect(e.sent.join("")).toBe("\ud55c')\u{1f600}");
  syllable("\uae00");
  jest.runAllTimers();
  put("!");
  jest.runAllTimers();
  expect(e.sent.join("")).toBe("\ud55c')\u{1f600}\uae00!");
});

for (const [how, after] of [["the field is left", ""], ["something is pasted", "pasted"]] as const) it(`a syllable that has just ended, and text put in behind it, is not lost as ${how}`, () => {
  const e = fixture();
  editors.push(e);
  const { textarea } = e.term;
  const value = (text: string) => {
    textarea.value = text;
    textarea.selectionStart = textarea.selectionEnd = text.length;
  };
  dispatch(textarea, "keydown", { key: "Process", keyCode: 229 });
  dispatch(textarea, "compositionstart");
  dispatch(textarea, "compositionupdate", { data: "\ud55c" });
  value("\ud55c");
  dispatch(textarea, "input", { inputType: "insertCompositionText", data: "\ud55c", isComposing: true });
  dispatch(textarea, "keyup", { key: "Process", keyCode: 229 });
  jest.runOnlyPendingTimers();
  dispatch(textarea, "compositionend", { data: "\ud55c" });
  dispatch(textarea, "beforeinput", { inputType: "insertText", data: "!" });
  value("\ud55c!");
  dispatch(textarea, "input", { inputType: "insertText", data: "!" });
  if (after) e.term.paste(after); else dispatch(textarea, "blur");
  jest.runAllTimers();
  expect(e.sent.join("")).toBe(`\ud55c!${after}`);
});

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
    dispatch(textarea, "keydown", { key: keys.charAt(0), keyCode: 229 });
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

it("Safari's syllables after Cmd+A are sent from the first one, also when one was composed before it", () => {
  const e = fixture({ platform: { platform: "MacIntel", userAgent: "AppleWebKit/605.1.15 Version/26.0 Safari/605.1.15" } });
  editors.push(e);
  const { textarea } = e.term;
  // it puts a syllable in, then each change over the one before, and tells of the key after that
  const syllable = (...parts: string[]) => parts.forEach((data, at) => {
    const inputType = at === 0 ? "insertText" : "insertReplacementText", from = at === 0 ? textarea.selectionStart : textarea.selectionStart - 1;
    dispatch(textarea, "beforeinput", { inputType, data });
    textarea.value = textarea.value.substring(0, from) + data + textarea.value.substring(textarea.selectionEnd);
    textarea.selectionStart = textarea.selectionEnd = from + 1;
    dispatch(textarea, "input", { inputType, data });
    dispatch(textarea, "keydown", { keyCode: 229 });
    dispatch(textarea, "keyup", { keyCode: 229 });
  });
  syllable("ㅈ", "주", "줄");
  // what the browser does with a Cmd+A nobody took
  if (!dispatch(textarea, "keydown", { key: "a", keyCode: 65, metaKey: true }).defaultPrevented) textarea.selectionStart = 0;
  syllable("ㄱ", "가");
  syllable("ㄴ", "나");
  dispatch(textarea, "keydown", { key: "Enter", keyCode: 13 });
  jest.runAllTimers();
  expect(e.sent.join("")).toBe("줄가나\r");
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

it("marks the composition view while a commit's send is deferred, until it runs or a reset drops it", () => {
  const e = fixture();
  editors.push(e);
  const { textarea } = e.term;
  const pending = () => e.view.hasAttribute("data-commits-pending");
  dispatch(textarea, "compositionstart");
  dispatch(textarea, "compositionupdate", { data: "abc" });
  textarea.value = "abc";
  dispatch(textarea, "compositionend", { data: "abc" });
  expect([e.sent, pending()]).toEqual([[], true]);
  jest.runAllTimers();
  expect([e.sent, pending()]).toEqual([["abc"], false]);
  dispatch(textarea, "compositionstart");
  dispatch(textarea, "compositionupdate", { data: "d" });
  textarea.value = "abcd";
  dispatch(textarea, "compositionend", { data: "d" });
  expect(pending()).toBe(true);
  e.term.reset();
  expect(pending()).toBe(false);
  jest.runAllTimers();
  expect(e.sent).toEqual(["abc"]);
});

it("clears the pending mark once the queue is empty, though the send throws, deferred or flushed", () => {
  const e = fixture();
  editors.push(e);
  const doc = e.host.screen.ownerDocument;
  const textarea = doc.createElement("textarea");
  const view = doc.createElement("div");
  const helper = new CompositionHelper(textarea, view, e.host, e.platform, () => { throw new Error("subscriber failed"); }, () => false);
  const commit = (text: string) => {
    helper.compositionstart();
    textarea.value += text;
    textarea.selectionStart = textarea.selectionEnd = textarea.value.length;
    helper.compositionupdate({ data: text });
    helper.compositionend();
  };
  commit("a");
  expect(view.hasAttribute("data-commits-pending")).toBe(true);
  expect(() => jest.runAllTimers()).toThrow("subscriber failed");
  expect(view.hasAttribute("data-commits-pending")).toBe(false);
  commit("b");
  expect(() => helper.flushCommits()).toThrow("subscriber failed");
  expect(view.hasAttribute("data-commits-pending")).toBe(false);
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
describe("Samsung Keyboard on Android", () => {
  function samsung() {
    const e = fixture({ platform: { platform: "Linux armv8l", userAgent: "Mozilla/5.0 (Linux; Android 16) Chrome/133.0.0.0 Mobile Safari/537.36" } });
    editors.push(e);
    const { textarea } = e.term;
    const set = (value: string, start = value.length, end = start) => {
      textarea.value = value;
      textarea.selectionStart = start;
      textarea.selectionEnd = end;
    };
    const insert = (data: string) => {
      dispatch(textarea, "beforeinput", { inputType: "insertText", data });
      set(textarea.value + data);
      dispatch(textarea, "input", { inputType: "insertText", data });
    };
    const preedit = (data: string, head = "") => {
      set(textarea.value, head.length, textarea.value.length);
      dispatch(textarea, "compositionupdate", { data });
      dispatch(textarea, "beforeinput", { inputType: "insertCompositionText", data, isComposing: true });
      set(head + data);
      dispatch(textarea, "input", { inputType: "insertCompositionText", data, isComposing: true });
    };
    const letter = (data: string) => {
      const key = /^[0-9]$/.test(data) ? { key: data, keyCode: data.charCodeAt(0) } : { key: "Unidentified", keyCode: 229 };
      dispatch(textarea, "keydown", key);
      insert(data);
      dispatch(textarea, "keyup", key);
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
        preedit(data, head);
        drawn.push(e.view.textContent ?? "");
        jest.runOnlyPendingTimers();
      }
      if (end) dispatch(textarea, "compositionend", { data: edits.at(-1) ?? word });
      return drawn;
    };
    e.term.focus();
    return { e, textarea, insert, preedit, letter, recompose };
  }

  it("sends alternating digits and letters once and keeps deliberate repeats when the keyboard checks the word", () => {
    const { e, letter, recompose } = samsung();
    for (const data of "1q2w33ee") letter(data);
    recompose("1q2w33ee", ["1q2w33ee"], "region");
    jest.runAllTimers();
    expect(e.sent.join("")).toBe("1q2w33ee");
  });

  // WebView 133 on Android 16, Gboard: of 200 letters tapped 150 ms apart, two or three came after the timer
  it("sends each letter once, and a Backspace, also when its edit comes after the timer that its keydown set", () => {
    const { e, textarea, insert } = samsung();
    const key = { key: "Unidentified", keyCode: 229 };
    const late = (edit: () => void) => {
      dispatch(textarea, "keydown", key);
      jest.runAllTimers();
      edit();
      jest.runAllTimers();
      dispatch(textarea, "keyup", key);
      jest.runAllTimers();
    };
    for (const data of "aab") late(() => insert(data));
    late(() => {
      dispatch(textarea, "beforeinput", { inputType: "deleteContentBackward", data: null });
      textarea.value = "aa";
      textarea.selectionStart = textarea.selectionEnd = 2;
      dispatch(textarea, "input", { inputType: "deleteContentBackward", data: null });
    });
    expect(e.sent).toEqual(["a", "a", "b", "\x7f"]);
  });

  it("sends a word once that the keyboard begins to compose after the timer that its keydown set", () => {
    const { e, textarea, recompose } = samsung();
    dispatch(textarea, "keydown", { key: "Unidentified", keyCode: 229 });
    jest.runAllTimers();
    recompose("", ["\u314e", "\ud558", "\ud55c"], "region");
    dispatch(textarea, "keyup", { key: "Unidentified", keyCode: 229 });
    jest.runAllTimers();
    expect(e.sent).toEqual(["\ud55c"]);
  });

  for (const late of [true, false]) {
    it(`sends the space typed right after a syllable once (${late ? "after" : "before"} the syllable's deferred send)`, () => {
      const { e, textarea, insert, recompose } = samsung();
      const key = { key: "Unidentified", keyCode: 229 };
      for (let i = 0; i < 2; i++) {
        recompose("", ["\u314e", "\ud558", "\ud55c"], "region");
        dispatch(textarea, "keydown", key);
        if (late) jest.runAllTimers();
        insert(" ");
        dispatch(textarea, "keyup", key);
        jest.runAllTimers();
      }
      expect(e.sent.join("")).toBe("\ud55c \ud55c ");
    });
  }

  it("sends two syllables and a space once each, where the space comes between the syllables' deferred sends", () => {
    const { e, textarea, insert, preedit } = samsung();
    const key = { key: "Unidentified", keyCode: 229 };
    const syllable = (data: string, head: string) => {
      dispatch(textarea, "compositionstart", { data: "" });
      preedit(data, head);
      dispatch(textarea, "compositionend", { data });
    };
    syllable("\uac00", "");
    setTimeout(() => {
      expect(e.sent).toEqual(["\uac00"]);
      insert(" ");
    }, 0);
    syllable("\ub098", "\uac00");
    dispatch(textarea, "keydown", key);
    jest.runAllTimers();
    dispatch(textarea, "keyup", key);
    jest.runAllTimers();
    expect(e.sent.join("")).toBe("\uac00\ub098 ");
  });

  for (const first of [{ key: "1", keyCode: 49 }, { key: "a", keyCode: 65 }]) {
    for (const joint of [true, false]) {
      const text = first.key + "q";
      const commit = joint ? text : first.key;
      it(`sends ${text} once when the first key stays in composition until q and the IME commits ${commit}`, () => {
        const { e, textarea, insert, preedit, recompose } = samsung();
        dispatch(textarea, "keydown", first);
        recompose("", [first.key], "region", false);
        dispatch(textarea, "keyup", first);
        dispatch(textarea, "keydown", { key: "Unidentified", keyCode: 229 });
        if (joint) preedit(text);
        else insert("q");
        dispatch(textarea, "compositionend", { data: commit });
        dispatch(textarea, "keyup", { key: "Unidentified", keyCode: 229 });
        jest.runAllTimers();
        expect(e.sent.join("")).toBe(text);
      });
    }
  }

  it("keeps a repeated letter inserted without a keypress after the first was composed", () => {
    const { e, textarea, insert, recompose } = samsung();
    const a = { key: "a", keyCode: 65 };
    dispatch(textarea, "keydown", a);
    recompose("", ["a"], "region");
    dispatch(textarea, "keyup", a);
    jest.runAllTimers();
    dispatch(textarea, "keydown", a);
    insert("a");
    dispatch(textarea, "keyup", a);
    expect(e.sent.join("")).toBe("aa");
  });

  it("sends a hardware keypress and Ctrl+C once each", () => {
    const { e, textarea } = samsung();
    if (!dispatch(textarea, "keydown", { key: "b", keyCode: 66 }).defaultPrevented) {
      dispatch(textarea, "keypress", { key: "b", charCode: 98 });
    }
    dispatch(textarea, "keyup", { key: "b", keyCode: 66 });
    dispatch(textarea, "keydown", { key: "c", keyCode: 67, ctrlKey: true });
    expect(e.sent.join("")).toBe("b\x03");
  });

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

  it("sends nothing of a right-click's selection while a letter's keyup is still to come", () => {
    const { e, textarea, insert } = samsung();
    dispatch(textarea, "keydown", { key: "Unidentified", keyCode: 229 });
    insert("a");
    jest.runAllTimers();
    Object.assign(e.host, { selectionText: () => "status" });
    dispatch(e.host.element, "contextmenu", { button: 2 });
    e.term.paste("!");
    jest.runAllTimers();
    expect(e.sent).toEqual(["a", "!"]);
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

// On Linux what the mouse marked stands selected in the field, for the middle button to paste. What is typed next takes its
// place there: "한글" came as "글", and a period of an input method sent a DEL for each letter that had been marked.
describe("typed after a mark on Linux", () => {
  function linux() {
    const e = fixture({ platform: { platform: "Linux x86_64", userAgent: "Chrome/159.0" } }), { textarea } = e.term;
    editors.push(e);
    const mark = () => {
      e.term.stage("status");
      // what textarea.select() does in a browser
      textarea.selectionStart = 0;
      textarea.selectionEnd = textarea.value.length;
    };
    const key = (data: string, isComposing: boolean) => {
      const inputType = isComposing ? "insertCompositionText" : "insertText";
      dispatch(textarea, "keydown", { key: "Process", keyCode: 229 });
      if (isComposing) {
        dispatch(textarea, "compositionstart");
        dispatch(textarea, "compositionupdate", { data });
      }
      dispatch(textarea, "beforeinput", { inputType, data, isComposing });
      textarea.value = data;
      textarea.selectionStart = textarea.selectionEnd = data.length;
      dispatch(textarea, "input", { inputType, data, isComposing });
    };
    return { e, textarea, mark, key };
  }

  it("a syllable arrives whole", () => {
    const { e, textarea, mark, key } = linux();
    mark();
    key("한", true);
    dispatch(textarea, "compositionend", { data: "한" });
    jest.runAllTimers();
    expect(e.sent).toEqual(["한"]);
  });

  it("an open syllable arrives, and nothing of what is marked over it", () => {
    const { e, textarea, mark, key } = linux();
    key("한", true);
    mark();
    dispatch(textarea, "compositionend", { data: "한" });
    dispatch(textarea, "keydown", { key: "Enter", keyCode: 13 });
    jest.runAllTimers();
    expect(e.sent).toEqual(["한", "\r"]);
  });

  it("an open syllable arrives, and nothing of what the right button puts there for the browser's menu", () => {
    const { e, textarea, key } = linux();
    // what is typed takes the mark away
    Object.assign(e.host, { selectionText: () => e.sent.length ? "" : "status" });
    key("한", true);
    dispatch(e.host.element, "contextmenu", { button: 2 });
    dispatch(textarea, "compositionend", { data: "한" });
    jest.runAllTimers();
    expect(e.sent).toEqual(["한"]);
    expect(textarea.value).toBe("status");
  });

  it("a period of the input method deletes nothing", () => {
    const { e, mark, key } = linux();
    mark();
    key(".", false);
    jest.runAllTimers();
    expect(e.sent).toEqual(["."]);
  });
});

// A committed syllable reaches the screen only when the pty echoes it. Until a drawn frame shows it, it stays drawn
// where it was composed and the next syllable is composed after it: at an 80 ms round trip each one vanished for
// a frame or more, and the next jamo sat in its cell. Each send is let go at whichever comes first: 400 ms after the
// first frame drawn after it, or 2.5 s after it. The fake clock starts at 0; a commit takes 1 ms (its deferred send).
describe("a commit waiting for its echo", () => {
  function korean() {
    const start = { x: 4, y: 2 };
    const e = fixture({ cursor: start, cell: { width: 10, height: 14 } });
    editors.push(e);
    let cursor: { x: number; y: number } | null = start;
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
    // the test clock: ms since the start, as the fake timers count it
    let now = 0;
    const tick = (ms: number) => { jest.advanceTimersByTime(ms); now += ms; };
    const at = (ms: number) => tick(ms - now);
    const commit = (syllable: string) => {
      compose(syllable);
      dispatch(textarea, "compositionend", { data: syllable });
      tick(1);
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
      e.term.drawn(true);
    };
    // a frame drawn with output, none of the held text in it
    const frame = () => e.term.drawn(true);
    // what the next frame paints over the screen for the held text, and the column it starts in
    const patch = () => e.term.predictFrame();
    const held = () => (patch().rows.get(start.y) ?? []).map((cell) => cell.text).join("");
    const column = () => patch().rows.get(start.y)?.[0]?.x;
    const scrollBack = () => { cursor = null; };
    return { e, shown, compose, commit, parsed, drawn, frame, tick, at, patch, held, column, scrollBack };
  }

  it("keeps the syllable drawn, the next jamo composed after it, until 400 ms after the first frame drawn after it", () => {
    const { e, compose, commit, parsed, frame, at, held, patch, column } = korean();
    commit("\uc548");
    compose("\u3134");
    expect(e.sent).toEqual(["\uc548"]);
    // the jamo being composed is drawn in the rows after it
    expect(held()).toBe("\uc548\u3134");
    expect([column(), [...patch().rows.keys()]]).toEqual([4, [2]]);
    expect(e.view.style.left).toBe("60px");
    // parsed but not drawn yet: nothing moves
    parsed(6);
    expect([held(), e.view.style.left]).toEqual(["\uc548\u3134", "60px"]);
    at(300);
    frame();
    at(699);
    expect(held()).toBe("\uc548\u3134");
    at(701);
    expect([held(), column()]).toEqual(["\u3134", 6]);
  });

  it("lets go at once of what the program has put into another row, as one does that breaks its line before the word", () => {
    const { e, compose, commit, frame, held, patch } = korean();
    commit("\uc548");
    // the cursor went there first, the row comes with the next frame
    e.host.cursor = () => ({ x: 4, y: 3 });
    frame();
    expect(held()).toBe("\uc548");
    e.host.cellText = (x, y) => x === 2 && y === 3 ? "\uc548" : "";
    frame();
    expect(patch().rows.size).toBe(0);
    compose("\ub155");
    expect([...patch().rows]).toEqual([[3, [{ x: 4, text: "\ub155", wide: true, held: true }]]]);
  });

  it("lets go at once also where the lines above went up for the new one, so that the word is in the same row again", () => {
    const { e, compose, commit, frame, held, patch } = korean();
    commit("\uc548");
    e.host.cellText = (x, y) => x === 0 && y === 2 ? "\uc548" : "";
    // the same syllable further left is not what was typed as long as the cursor stands where it stood
    frame();
    expect(held()).toBe("\uc548");
    e.host.cursor = () => ({ x: 2, y: 2 });
    frame();
    expect(patch().rows.size).toBe(0);
    compose("\ub155");
    expect([...patch().rows]).toEqual([[2, [{ x: 2, text: "\ub155", wide: true, held: true }]]]);
  });

  it("draws the preedit in the rows, where its commit will be drawn, and leaves it to the view where the rows cannot", () => {
    const { e, compose, parsed, scrollBack, patch, held, column } = korean();
    const drawn = () => e.view.hasAttribute("data-drawn");
    // whether the view was transparent each time a frame was asked for: it shows a new preedit until that frame draws it
    const asked: boolean[] = [];
    e.host.requestFrame = () => { asked.push(drawn()); };
    compose("\ud55c");
    expect([asked.length > 0, asked.some(Boolean)]).toEqual([true, false]);
    expect([held(), column(), patch().cursor, drawn()]).toEqual(["\ud55c", 4, { x: 6, y: 2 }, true]);
    // a masked prompt
    e.host.secretUp = () => true;
    expect([held(), drawn()]).toEqual(["", false]);
    e.host.secretUp = () => false;
    // no room left in the row: it stands in the next one, as the terminal breaks it, and in the view where there is none
    parsed(79);
    expect([held(), patch().rows.get(3)?.map(({ x, text }) => [x, text]), patch().cursor, drawn()]).toEqual(["", [[0, "\ud55c"]], { x: 2, y: 3 }, true]);
    e.host.rows = () => 3;
    expect([patch().rows.size, drawn()]).toEqual([0, false]);
    e.host.rows = () => 24;
    // nor may that row lie under a keyboard, or its beginning beside the part of the grid that shows. Folded rows show all of theirs
    const whole = { left: 0, top: 0, right: 800, bottom: 336 };
    const shows = (bounds: Partial<typeof whole>, folded = false): boolean => { e.term.setTextAreaViewportBounds({ ...whole, ...bounds }); e.host.folded = () => folded; patch(); return drawn(); };
    expect([shows({}), shows({ bottom: 42 }), shows({ left: 400 }), shows({ left: 400 }, true), shows({ left: 400, bottom: 42 }, true), shows({})]).toEqual([true, false, false, true, false, true]);
    // room for it, and a view scrolled back
    parsed(78);
    expect([held(), column(), drawn()]).toEqual(["\ud55c", 78, true]);
    scrollBack();
    expect([patch().rows.size, drawn()]).toEqual([0, false]);
    // committed, the syllable stays in the same cells until its echo, and the view is gone
    parsed(4);
    dispatch(e.term.textarea, "compositionend", { data: "\ud55c" });
    expect([held(), column(), drawn(), e.view.classList.contains("active")]).toEqual(["\ud55c", 4, false, false]);
  });

  it("draws the syllable from compositionend on, and holds what its commit sent from that send, not from compositionend", () => {
    const { e, compose, frame, tick, at, held } = korean();
    compose("\uc548");
    dispatch(e.term.textarea, "compositionend", { data: "\uc548" });
    expect([e.sent, held()]).toEqual([[], "\uc548"]);
    // a frame before the commit is read is no frame after its send
    frame();
    // the final consonant moved on to the next syllable before the commit was read
    e.term.textarea.value = "\uc544";
    tick(1);
    expect([e.sent, held()]).toEqual([["\uc544"], "\uc544"]);
    at(1000);
    expect(held()).toBe("\uc544");
    frame();
    at(1399);
    expect(held()).toBe("\uc544");
    at(1401);
    expect(held()).toBe("");
  });

  it("puts each of two commits queued before either is sent in its own place, its ends from its own send", () => {
    const { e, compose, drawn, frame, tick, at, held, column } = korean();
    // what is held as each send goes out, before the next one is read
    const heldAtSend: string[] = [];
    e.term.onData(() => heldAtSend.push(held()));
    compose("\uc548");
    dispatch(e.term.textarea, "compositionend", { data: "\uc548" });
    compose("\ub155");
    dispatch(e.term.textarea, "compositionend", { data: "\ub155" });
    expect([e.sent, held()]).toEqual([[], "\uc548\ub155"]);
    // a frame before the commits are read is no frame after their sends
    frame();
    tick(1);
    expect([e.sent, held(), column()]).toEqual([["\uc548", "\ub155"], "\uc548\ub155", 4]);
    expect(heldAtSend).toEqual(["\uc548\ub155", "\uc548\ub155"]);
    at(1000);
    expect(held()).toBe("\uc548\ub155");
    drawn(6);
    expect([held(), column()]).toEqual(["\ub155", 6]);
    drawn(8);
    expect(held()).toBe("");
    expect(jest.getTimerCount()).toBe(0);
  });

  it("draws a queued commit from where the one before it began when that one sends nothing, where the pty prints it", () => {
    const { e, compose, drawn, tick, held, column } = korean();
    compose("\uc548");
    // its text went out another way (a chord): its commit sends none of it
    e.term.markCompositionSent();
    dispatch(e.term.textarea, "compositionend", { data: "\uc548" });
    compose("\ub155");
    dispatch(e.term.textarea, "compositionend", { data: "\ub155" });
    expect([e.sent, held()]).toEqual([[], "\uc548\ub155"]);
    tick(1);
    expect([e.sent, held(), column()]).toEqual([["\ub155"], "\ub155", 4]);
    drawn(6);
    expect(held()).toBe("");
  });

  it("takes no frame before the sends as the echo of a commit not sent yet, though the row shows the same syllable there", () => {
    const { e, shown, compose, frame, tick, held, column } = korean();
    // an earlier 안, already on the row where the next one is typed
    shown[4] = "\uc548";
    compose("\uc548");
    dispatch(e.term.textarea, "compositionend", { data: "\uc548" });
    compose("\ub155");
    dispatch(e.term.textarea, "compositionend", { data: "\ub155" });
    frame();
    expect([held(), column()]).toEqual(["\uc548\ub155", 4]);
    tick(1);
    expect([e.sent, held(), column()]).toEqual([["\uc548", "\ub155"], "\uc548\ub155", 4]);
  });

  it("holds what the pty got in the order it got it: a space sent before a queued commit, then the commit, each by its own end", () => {
    const { e, compose, frame, tick, at, held, column } = korean();
    compose("\uc548");
    dispatch(e.term.textarea, "compositionend", { data: "\uc548" });
    // the embedder's space goes out before the commit is read: the pty gets the space first
    e.term.input(" ");
    tick(1);
    expect([e.sent, held(), column()]).toEqual([[" ", "\uc548"], " \uc548", 4]);
    // a frame shows the space (a held space is shown by any cell): only it goes, and the syllable stays after its cell
    at(100);
    frame();
    expect([held(), column()]).toEqual(["\uc548", 5]);
    // the syllable's own end: 400 ms after the first frame drawn after its send
    at(499);
    expect(held()).toBe("\uc548");
    at(501);
    expect(held()).toBe("");
  });

  it("keeps a commit whose echo takes 1.5 s, as over a slow relay or from a stalled page, until it is drawn", () => {
    const { commit, drawn, at, held } = korean();
    commit("\uc548");
    at(1500);
    expect(held()).toBe("\uc548");
    drawn(6);
    expect(held()).toBe("");
  });

  it("starts no hold on a frame that drew only what it holds: an echo that takes 1.5 s still finds it there", () => {
    const { e, commit, drawn, at, held } = korean();
    commit("\uc548");
    // the frame that paints the held syllable, with nothing of the pty's in it
    at(16);
    e.term.drawn(false);
    at(1500);
    expect(held()).toBe("\uc548");
    drawn(6);
    expect(held()).toBe("");
  });

  it("takes no frame without output as the echo of a syllable typed before the same one already in its cell", () => {
    const { e, shown, commit, at, held } = korean();
    // an 안 already right of the cursor: the one typed goes in before it
    shown[4] = "\uc548";
    commit("\uc548");
    // the frame that paints the held syllable, with nothing of the pty's in it
    e.term.drawn(false);
    expect(held()).toBe("\uc548");
    at(1500);
    expect(held()).toBe("\uc548");
  });

  it("holds a syllable written as joining jamo as the one cell the screen draws it in, and lets it go when that cell shows it", () => {
    const { shown, commit, frame, patch, held } = korean();
    // 한 as three joining jamo, one grapheme two columns wide
    const syllable = "\u1112\u1161\u11ab";
    commit(syllable);
    expect([patch().rows.get(2), patch().cursor]).toEqual([[{ x: 4, text: syllable, wide: true, held: true }], { x: 6, y: 2 }]);
    shown[4] = syllable;
    frame();
    expect(held()).toBe("");
  });

  it("lets go of a grapheme spread over two sends at the cells the screen gives it once, keeping what follows in its own cell", () => {
    const { shown, commit, frame, held, column } = korean();
    // a woman technologist sent as its first half, then its second half and a syllable
    commit("\u{1F469}\u200d");
    commit("\u{1F4BB}\ud55c");
    shown[4] = "\u{1F469}\u200d\u{1F4BB}";
    frame();
    expect([held(), column()]).toEqual(["\ud55c", 6]);
  });

  it("stops drawing a commit 2.5 s after it was sent when no echo comes and no frame is drawn", () => {
    const { commit, at, held } = korean();
    commit("\uc548");
    at(2499);
    expect(held()).toBe("\uc548");
    at(2501);
    expect(held()).toBe("");
  });

  it("lets each syllable a program never echoes go 400 ms after the first frame after it, frames coming without it", () => {
    const { commit, frame, at, held } = korean();
    const syllables = ["\uac00", "\ub098", "\ub2e4", "\ub77c", "\ub9c8", "\ubc14", "\uc0ac", "\uc544", "\uc790"];
    // each sent at 300i, the first frame after it at 300i + 150: gone at 300i + 550, while the next one, sent at
    // 300i + 300, stays: a later send moves no earlier one's end
    syllables.forEach((syllable, i) => {
      at(300 * i);
      commit(syllable);
      at(300 * i + 150);
      frame();
      if (i === 0) return;
      at(300 * i + 249);
      expect(held()).toBe(syllables[i - 1]! + syllable);
      at(300 * i + 251);
      expect(held()).toBe(syllable);
    });
    at(300 * 8 + 549);
    expect(held()).toBe(syllables[8]!);
    at(300 * 8 + 551);
    expect(held()).toBe("");
  });

  it("gives a syllable sent while one is held the first frame after its own send, not the one before it", () => {
    const { commit, frame, at, held, column } = korean();
    commit("\uc548");
    at(100);
    frame();
    at(200);
    commit("\ub155");
    // the first one's end, 400 ms after the frame at 100: only it goes, and the second stays in its cell
    at(499);
    expect(held()).toBe("\uc548\ub155");
    at(501);
    expect([held(), column()]).toEqual(["\ub155", 6]);
    at(799);
    expect(held()).toBe("\ub155");
    frame();
    at(1198);
    expect(held()).toBe("\ub155");
    at(1201);
    expect(held()).toBe("");
  });

  it("keeps the end a frame fixed for what an echo has not reached yet: a frame showing part of the text moves none", () => {
    const { commit, drawn, frame, at, held, column } = korean();
    commit("\uc548");
    commit("\ub155");
    at(100);
    frame();
    at(400);
    drawn(6);
    expect([held(), column()]).toEqual(["\ub155", 6]);
    at(499);
    expect(held()).toBe("\ub155");
    at(501);
    expect(held()).toBe("");
  });

  it("keeps the 2.5 s of a later syllable once the one before it is let go by its own", () => {
    const { commit, drawn, at, held } = korean();
    commit("\uc548");
    at(2000);
    commit("\ub155");
    at(2501);
    expect(held()).toBe("\ub155");
    drawn(8);
    expect(held()).toBe("");
  });

  it("draws nothing it sent at a masked prompt, at no time and whatever frames come, and lets go of what it held", () => {
    const { e, commit, frame, at, held, patch } = korean();
    commit("\uc548");
    frame();
    e.host.secretUp = () => true;
    commit("\ube44");
    expect(e.sent).toEqual(["\uc548", "\ube44"]);
    expect([held(), patch().rows.size]).toEqual(["", 0]);
    expect(jest.getTimerCount()).toBe(0);
    for (let t = 300; t <= 3000; t += 300) {
      at(t);
      frame();
      expect([held(), patch().rows.size]).toEqual(["", 0]);
    }
  });

  it("draws a space typed after it, and drops it for other typed text, which no composition showed", () => {
    const { e, commit, held } = korean();
    const type = (key: string, keyCode: number) => {
      if (!dispatch(e.term.textarea, "keydown", { key, keyCode }).defaultPrevented) dispatch(e.term.textarea, "keypress", { key, charCode: key.charCodeAt(0) });
    };
    commit("\uc548");
    type(" ", 32);
    expect([e.sent, held()]).toEqual([["\uc548", " "], "\uc548 "]);
    type("a", 65);
    expect([e.sent, held()]).toEqual([["\uc548", " ", "a"], ""]);
    expect(jest.getTimerCount()).toBe(0);
  });

  it("keeps it until a frame shows it in its own cell: the cursor past it or the syllable drawn in another column shows nothing", () => {
    const { shown, commit, parsed, drawn, frame, at, held } = korean();
    commit("\uc548");
    at(300);
    // the cursor past the syllable, its row not drawn yet, as herdr's redraw of a pane in parts leaves it
    parsed(6);
    frame();
    // the same syllable drawn in another column
    shown[10] = "\uc548";
    at(500);
    frame();
    at(699);
    expect(held()).toBe("\uc548");
    drawn(6);
    expect(held()).toBe("");
  });

  it("keeps it when the input viewport is set again, as the mount does after every drawn frame", () => {
    const { e, commit, held, column } = korean();
    commit("\uc548");
    e.term.setTextAreaViewportBounds({ left: 0, top: 0, right: 800, bottom: 336 });
    expect([held(), column()]).toEqual(["\uc548", 4]);
  });

  it("drops it the moment the view is scrolled back off the cursor, before any frame", () => {
    const { e, commit, held, scrollBack } = korean();
    commit("\uc548");
    scrollBack();
    e.term.cursorMoved();
    expect(held()).toBe("");
    expect(jest.getTimerCount()).toBe(0);
  });

  it("drops it for a key that moves the cursor elsewhere, and on a reset, with every end it had", () => {
    const { e, commit, frame, held } = korean();
    commit("\uc548");
    frame();
    dispatch(e.term.textarea, "keydown", { key: "Backspace", keyCode: 8 });
    expect(e.sent).toEqual(["\uc548", "\x7f"]);
    expect(held()).toBe("");
    expect(jest.getTimerCount()).toBe(0);
    commit("\ub155");
    frame();
    expect(held()).toBe("\ub155");
    e.term.reset();
    expect(held()).toBe("");
    expect(jest.getTimerCount()).toBe(0);
  });
});
