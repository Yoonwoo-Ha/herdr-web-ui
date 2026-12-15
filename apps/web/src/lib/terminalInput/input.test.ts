import { expect, test } from "bun:test";
import type { LeaseWant } from "./leaseDemand.ts";
import { dispatch, fixture } from "./testDom.test.ts";
import { withHeld } from "./input.ts";

test("a frame draws held text over the guesses it covers and keeps every guess outside it, the cursor after the held text", () => {
  const guesses = { rows: new Map([[0, [{ x: 0, text: "a" }]], [2, [{ x: 3, text: "b" }, { x: 5, text: "c" }, { x: 6, text: "d" }, { x: 8, text: "e" }]]]), cursor: { x: 9, y: 2 } };
  const held = { y: 2, cells: [{ x: 5, text: "\ud55c", wide: true as const, held: true as const }, { x: 7, text: " ", held: true as const }], cursor: { x: 8, y: 2 } };
  const patch = withHeld(guesses, held);
  expect([...patch.rows]).toEqual([
    [0, [{ x: 0, text: "a" }]],
    [2, [{ x: 3, text: "b" }, { x: 5, text: "\ud55c", wide: true, held: true }, { x: 7, text: " ", held: true }, { x: 8, text: "e" }]],
  ]);
  expect(patch.cursor).toEqual({ x: 8, y: 2 });
  expect(withHeld(guesses, undefined)).toBe(guesses);
});

for (const [bracketed, expected] of [[false, "a\rb\rc\r"], [true, "\x1b[200~a\rb\rc\r\x1b[201~"]] as const) {
  test(`normalizes paste newlines (bracketed = ${bracketed})`, () => {
    const { term, modes, sent } = fixture();
    try {
      modes.bracketedPaste = bracketed;
      term.textarea.value = "old";
      term.paste("a\r\nb\nc\r");
      expect(sent).toEqual([expected]);
      expect(term.textarea.value).toBe("");
    } finally { term.dispose(); }
  });
}

test("an end marker inside a bracketed paste cannot end it early", () => {
  const { term, modes, sent } = fixture();
  try {
    modes.bracketedPaste = true;
    term.paste("safe\x1b[201~\recho unexpected\r");
    expect(sent).toEqual(["\x1b[200~safe\recho unexpected\r\x1b[201~"]);
  } finally { term.dispose(); }
});

test("focus reports are not user input, and blur clears the textarea", () => {
  const { term, modes } = fixture();
  const events: string[] = [];
  try {
    term.onData((text) => events.push(text));
    term.onUserInput(() => events.push("user"));
    term.onFocus(() => events.push("focus"));
    term.onBlur(() => events.push("blur"));
    modes.sendFocus = true;
    term.focus();
    term.textarea.value = "old";
    term.blur();
    expect(events).toEqual(["\x1b[I", "focus", "\x1b[O", "blur"]);
    expect(term.textarea.value).toBe("");
  } finally { term.dispose(); }
});

test("read-only blocks DOM and API input, and non-user input skips the user event", () => {
  const { term } = fixture();
  const events: string[] = [];
  try {
    term.onData((text) => events.push(text));
    term.onUserInput(() => events.push("user"));
    term.disableStdin = true;
    expect(term.textarea.readOnly).toBe(true);
    term.input("blocked");
    term.paste("blocked");
    dispatch(term.textarea, "keydown", { keyCode: 13, key: "Enter" });
    term.disableStdin = false;
    expect(term.textarea.readOnly).toBe(false);
    term.input("reply", false);
    term.input("key");
    expect(events).toEqual(["reply", "user", "key"]);
  } finally { term.dispose(); }
});

test("a disabled terminal field blocks typing and paste while still answering the program", () => {
  const { term, sent } = fixture();
  try {
    term.textarea.disabled = true;
    term.input("key");
    term.paste("paste");
    dispatch(term.textarea, "keydown", { keyCode: 13, key: "Enter" });
    term.reply("reply");
    term.textarea.disabled = false;
    term.input("back");
    expect(sent).toEqual(["reply", "back"]);
  } finally { term.dispose(); }
});

test("application keypad mode still sends the patched xterm printable keypad bytes", () => {
  const { term, modes, sent } = fixture();
  try {
    modes.applicationKeypad = true;
    // a browser follows a keydown it was not told to cancel with the key's keypress
    const press = (keyCode: number, key: string, code: string) => {
      if (!dispatch(term.textarea, "keydown", { keyCode, key, code }).defaultPrevented) {
        dispatch(term.textarea, "keypress", { charCode: key.charCodeAt(0), key, code });
      }
    };
    press(97, "1", "Numpad1");
    press(107, "+", "NumpadAdd");
    press(13, "Enter", "NumpadEnter");
    expect(sent).toEqual(["1", "+", "\r"]);
  } finally { term.dispose(); }
});

test("DOM paste uses plain text, normalizes it, and leaves clipboard default handling unchanged", () => {
  const { term, modes, sent } = fixture();
  try {
    modes.bracketedPaste = true;
    const ev = dispatch(term.textarea, "paste", { clipboardData: { getData: (type) => type === "text/plain" ? "x\ny" : "" } });
    expect(sent).toEqual(["\x1b[200~x\ry\x1b[201~"]);
    expect(ev.defaultPrevented).toBe(false);
  } finally { term.dispose(); }
});

test("a custom key handler can veto all three keyboard event types", () => {
  const { term, sent } = fixture();
  const events: string[] = [];
  try {
    term.attachCustomKeyEventHandler((event) => { events.push(event.type); return false; });
    dispatch(term.textarea, "keydown", { keyCode: 65, key: "a" });
    dispatch(term.textarea, "keypress", { charCode: 97, key: "a" });
    dispatch(term.textarea, "keyup", { keyCode: 65, key: "a" });
    expect(events).toEqual(["keydown", "keypress", "keyup"]);
    expect(sent).toEqual([]);
  } finally { term.dispose(); }
});

test("a reply to the program leaves the textarea and the user's composition alone", () => {
  const { term } = fixture();
  const events: string[] = [];
  try {
    term.onData((text) => events.push(text));
    term.onUserInput(() => events.push("user"));
    term.textarea.value = "한";
    term.reply("\x1b[1;1R");
    expect(events).toEqual(["\x1b[1;1R"]);
    expect(term.textarea.value).toBe("한");
  } finally { term.dispose(); }
});

test("what the terminal wants of its pane's lease follows its focus and its IME composition: a prompt's hold needs the focus, and a composition ends every want", () => {
  /** a `$ ` prompt on row 0, a line typed and echoed there under a held lease, Enter, and the same prompt drawn again */
  const run = (focus: boolean) => {
    let wanting: LeaseWant | null = null;
    let prompts = 0;
    const lease = { held: () => true, typing: (by: LeaseWant) => { wanting = by; }, echoed() {}, prompted: () => { prompts++; }, recheck() {} };
    const screen = { text: "$ ", x: 2, frame: 1, prompt: 1, ends: 0 };
    const { term } = fixture({ prediction: {
      predictionOpen: () => true, predictiveEcho: () => "always", lineEditor: () => true, predictionLease: () => lease,
      predictionCursor: () => ({ x: screen.x, y: 0 }),
      rowCells: () => Array.from({ length: 20 }, (_, x) => ({ text: screen.text[x] ?? "", width: 1 })),
      outputReceived: () => screen.frame, outputParsed: () => screen.frame,
      lineEditorStarted: () => screen.prompt, lineEditorEnds: () => screen.ends,
    } });
    if (focus) term.focus();
    term.predictTyped("s", true);
    Object.assign(screen, { text: "$ s", x: 3, frame: 2 });
    term.predictFrame();
    term.predictTyped("\r", false);
    Object.assign(screen, { text: "$ ", x: 2, frame: 3, prompt: 3, ends: 1 });
    term.predictFrame();
    return { term, lease, want: () => [wanting!.eligible(lease, false), wanting!.eligible(lease, true)], prompts: () => prompts };
  };
  const unfocused = run(false);
  try {
    expect([unfocused.prompts(), unfocused.want()]).toEqual([0, [true, false]]);
  } finally { unfocused.term.dispose(); }
  const r = run(true);
  try {
    const held = [r.prompts(), r.want()];
    r.term.blur();
    const blurred = r.want();
    r.term.focus();
    const refocused = r.want();
    dispatch(r.term.textarea, "compositionstart", {});
    expect([held, blurred, refocused, r.want()]).toEqual([[1, [true, true]], [true, false], [true, true], [false, false]]);
  } finally { r.term.dispose(); }
});

test("scrollOnUserInput runs for typing, paste and IME compositionstart, not focus or replies", () => {
  let scrolls = 0;
  const { term, modes } = fixture({ scrollOnUserInput: () => { scrolls++; } });
  try {
    modes.sendFocus = true;
    term.focus();
    term.blur();
    term.reply("\x1b[?62;c");
    term.input("reply", false);
    expect(scrolls).toBe(0);

    term.input("a");
    expect(scrolls).toBe(1);
    term.paste("hi");
    expect(scrolls).toBe(2);
    dispatch(term.textarea, "compositionstart", {});
    expect(scrolls).toBe(3);

    term.disableStdin = true;
    dispatch(term.textarea, "compositionstart", {});
    expect(scrolls).toBe(3);
  } finally { term.dispose(); }
});
