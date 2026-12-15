import { describe, expect, it } from "bun:test";
import { KEY_BAR_EXTRAS, NO_STICKY_MODIFIERS } from "./keys.ts";
import { chooseKeyBarLayout, CLEAR_LINE_KEY, DEFAULT_KEY_BAR_ITEMS, KEY_BAR_FULL_ITEMS, KEY_BAR_LABEL_MAX, KEY_BAR_LEAN_ITEMS, withControls, withSendKey, KEY_BAR_TEXT_MAX, keyBarFloats, keyBarLayoutOf, withHistoryKey, KEY_BAR_STEPS_MAX, keyBarStepItems, KEY_BAR_ITEMS_MAX, KEY_BAR_KEYS, keyBarInputSequence, keyBarItemId, keyBarItemLabel, migrateKeyBarItems, sanitizeKeyBarItems, type KeyBarItem } from "./keyBar.ts";

describe("key bar migration", () => {
  const caps = (items: KeyBarItem[]) => items.map(keyBarItemLabel);

  it("preserves legacy migration order and selected extras", () => {
    expect(caps(migrateKeyBarItems(["alt"]))).toEqual(["Esc", "Tab", "Ctrl", "Alt", "Shift", "Enter", "↑", "↓", "←", "→", "^C"]);
    expect(caps(migrateKeyBarItems(["slash", "home-end", "shift-tab", "ctrl-z"]))).toEqual([
      "Esc", "Tab", "⇧Tab", "Ctrl", "Shift", "Enter", "↑", "↓", "←", "→", "Home", "End", "^C", "^Z", "/",
    ]);
    const all = migrateKeyBarItems(KEY_BAR_EXTRAS);
    expect(caps(all)).toEqual(["Esc", "Tab", "⇧Tab", "Ctrl", "Alt", "Shift", "Enter", "↑", "↓", "←", "→", "Home", "End", "PgUp", "PgDn", "^C", "^D", "^Z", "|", "~", "/"]);
    expect(all.filter((item) => item.type === "key" && ["Home", "End", "PageUp", "PageDown"].includes(item.key))).toHaveLength(4);
  });
});

describe("default key bar", () => {
  const caps = (items: KeyBarItem[]) => items.map(keyBarItemLabel);

  it("starts a device on Lean", () => {
    expect(DEFAULT_KEY_BAR_ITEMS).toEqual(KEY_BAR_LEAN_ITEMS);
    expect(sanitizeKeyBarItems(undefined)).toEqual(KEY_BAR_LEAN_ITEMS);
  });

  it("keeps Basic's core keys ahead of modifiers and navigation, after Paste and Attach files", () => {
    expect(caps(KEY_BAR_FULL_ITEMS)).toEqual(["Paste", "Attach", "Esc", "Tab", "^C", "Ctrl", "Alt", "Shift", "Enter", "↑", "↓", "←", "→", "↺", "Send"]);
  });
});

describe("saved key bars", () => {
  it("preserves reordered keys, exact chords, sticky toggles and intentional empty bars", () => {
    const items: KeyBarItem[] = [
      { type: "key", key: "z", modifiers: { ctrl: true, alt: false, shift: true } },
      { type: "key", key: "ArrowLeft" },
      { type: "modifier", modifier: "alt" },
      { type: "key", key: "😀", modifiers: NO_STICKY_MODIFIERS },
    ];
    expect(sanitizeKeyBarItems(items)).toEqual(items);
    expect(sanitizeKeyBarItems([])).toEqual([]);
    expect(sanitizeKeyBarItems(undefined)).toEqual(DEFAULT_KEY_BAR_ITEMS);
    expect(sanitizeKeyBarItems(null, items)).toEqual(items);
    expect(sanitizeKeyBarItems(JSON.parse(JSON.stringify(items)))).toEqual(items);
  });

  it("rejects terminal sequences, command/text blocks, invalid Unicode and malformed descriptors", () => {
    const invalidKeys = ["", "paste me", "rm -rf /", "F0", "F13", "Dead", "Unidentified", "\x00", "\r", "\x1b[A", "\x7f", "\x85", "\ud800", "\u00a0", "한글"];
    const raw: unknown[] = invalidKeys.map((key) => ({ type: "key", key }));
    raw.push(null, [], "Escape", { type: "modifier", modifier: "meta" }, { type: "key", key: "a", modifiers: null }, { type: "key", key: "a", modifiers: [] });
    raw.push({ type: "key", key: "한" }, { type: "key", key: "+" });
    expect(sanitizeKeyBarItems(raw)).toEqual([{ type: "key", key: "한" }, { type: "key", key: "+" }]);
  });

  it("normalizes boolean flags, deduplicates descriptors and retains the distinction between held and exact keys", () => {
    const raw = [
      { type: "modifier", modifier: "ctrl", ignored: true }, { type: "modifier", modifier: "ctrl" },
      { type: "key", key: "a" }, { type: "key", key: "a", modifiers: undefined },
      { type: "key", key: "a", modifiers: { ctrl: "true", alt: 1, shift: false } },
      { type: "key", key: "a", modifiers: {} },
      { type: "key", key: "a", modifiers: { ctrl: true, alt: false, shift: true } },
    ];
    const result = sanitizeKeyBarItems(raw);
    expect(result).toEqual([
      { type: "modifier", modifier: "ctrl" }, { type: "key", key: "a" },
      { type: "key", key: "a", modifiers: NO_STICKY_MODIFIERS },
      { type: "key", key: "a", modifiers: { ctrl: true, alt: false, shift: true } },
    ]);
    expect(new Set(result.map(keyBarItemId)).size).toBe(result.length);
    expect(result.map(keyBarItemLabel)).toEqual(["Ctrl", "a", "a", "Ctrl+Shift+a"]);
  });

  it("bounds a large saved layout and owns its sanitized modifier objects", () => {
    const raw: KeyBarItem[] = Array.from({ length: 100 }, (_, index) => ({ type: "key", key: String.fromCodePoint(0x400 + index), modifiers: { ctrl: true, alt: false, shift: false } }));
    const result = sanitizeKeyBarItems(raw);
    expect(result).toHaveLength(KEY_BAR_ITEMS_MAX);
    const first = result[0];
    if (first?.type === "key") first.modifiers!.ctrl = false;
    expect((raw[0] as { modifiers: { ctrl: boolean } }).modifiers.ctrl).toBe(true);
  });
});

describe("key bar input", () => {
  it("covers the named catalog, printable scalar keys and application cursor mode", () => {
    for (const key of KEY_BAR_KEYS) expect(keyBarInputSequence(key, false)).not.toBeNull();
    expect(keyBarInputSequence("ArrowLeft", false)).toBe("\x1b[D");
    expect(keyBarInputSequence("ArrowLeft", true)).toBe("\x1bOD");
    expect(keyBarInputSequence("Home", true)).toBe("\x1bOH");
    expect(keyBarInputSequence("Backspace", false)).toBe("\x7f");
    expect(keyBarInputSequence("Delete", false)).toBe("\x1b[3~");
    expect(keyBarInputSequence("Insert", false)).toBe("\x1b[2~");
    expect(keyBarInputSequence("ctrl-c", false)).toBe("\x03");
    for (const key of [" ", "+", "я", "😀"]) expect(keyBarInputSequence(key, false)).toBe(key);
    expect(["F1", "F4", "F5", "F12"].map((key) => keyBarInputSequence(key, false))).toEqual(["\x1bOP", "\x1bOS", "\x1b[15~", "\x1b[24~"]);
  });
});

describe("panel keys and key sequences", () => {
  const ctrl = { ctrl: true, alt: false, shift: false };
  const none = { ctrl: false, alt: false, shift: false };

  it("keeps the Arrow pad and Quick replies keys and drops panels it does not know", () => {
    const raw = [{ type: "panel", panel: "arrows" }, { type: "panel", panel: "replies" }, { type: "panel", panel: "arrows" }, { type: "panel", panel: "macros" }, { type: "panel" }];
    expect(sanitizeKeyBarItems(raw)).toEqual([{ type: "panel", panel: "arrows" }, { type: "panel", panel: "replies" }]);
    expect(keyBarItemId({ type: "panel", panel: "arrows" })).not.toBe(keyBarItemId({ type: "panel", panel: "replies" }));
  });

  it("keeps the Input line switch, Paste, Attach files and Send, each once, and drops a button it does not know", () => {
    const raw = [{ type: "control", control: "paste" }, { type: "control", control: "direct" }, { type: "control", control: "paste" }, { type: "control", control: "mic" }, { type: "control" }, { type: "control", control: "attach" }, { type: "control", control: "send" }, { type: "control", control: "send" }];
    expect(sanitizeKeyBarItems(raw)).toEqual([{ type: "control", control: "paste" }, { type: "control", control: "direct" }, { type: "control", control: "attach" }, { type: "control", control: "send" }]);
  });

  it("keeps a sequence's keys, each with its own modifiers, and labels them in order", () => {
    const item: KeyBarItem = { type: "steps", steps: [{ key: "b", modifiers: ctrl }, { key: "t", modifiers: none }] };
    const reloaded = sanitizeKeyBarItems(JSON.parse(JSON.stringify([item])));
    expect(reloaded).toEqual([item]);
    expect(keyBarItemLabel(item)).toBe("Ctrl+b, t");
    expect(keyBarStepItems(item.steps)).toEqual([
      { type: "key", key: "b", modifiers: ctrl },
      { type: "key", key: "t", modifiers: none },
    ]);
    // a sequence is its own key, never the same as its first key alone
    expect(keyBarItemId(item)).not.toBe(keyBarItemId({ type: "key", key: "b", modifiers: ctrl }));
  });

  it("rejects a sequence that is too short, too long or carries a key the bar cannot type", () => {
    const step = { key: "a", modifiers: none };
    const raw: unknown[] = [
      { type: "steps", steps: [step] },
      { type: "steps", steps: Array.from({ length: KEY_BAR_STEPS_MAX + 1 }, () => step) },
      { type: "steps", steps: [step, { key: "\x1b[A" }] },
      { type: "steps", steps: "ab" },
      { type: "steps", steps: [step, { key: "b" }] },
    ];
    expect(sanitizeKeyBarItems(raw)).toEqual([{ type: "steps", steps: [step, { key: "b", modifiers: none }] }]);
  });

  it("keeps the History panel key", () => {
    expect(sanitizeKeyBarItems([{ type: "panel", panel: "history" }])).toEqual([{ type: "panel", panel: "history" }]);
  });

  it("clears the line with Ctrl+U, whatever modifier is held", () => {
    expect(CLEAR_LINE_KEY).toEqual({ type: "key", key: "u", modifiers: ctrl });
  });
});

describe("keys of the person's own", () => {
  it("keeps a text key, with Enter after it or not, and draws its name or else its text", () => {
    const items: KeyBarItem[] = [{ type: "text", text: "git status", enter: true, label: "gs" }, { type: "text", text: "cd ~/", enter: false }];
    expect(sanitizeKeyBarItems(JSON.parse(JSON.stringify(items)))).toEqual(items);
    expect(items.map(keyBarItemLabel)).toEqual(["gs", "cd ~/"]);
    // the same text with and without Enter are two keys; a name alone does not make another
    expect(keyBarItemId(items[1]!)).not.toBe(keyBarItemId({ type: "text", text: "cd ~/", enter: true }));
    expect(sanitizeKeyBarItems([...items, { type: "text", text: "git status", enter: true, label: "other" }])).toEqual(items);
  });

  it("never keeps a text key that could carry a control sequence, a blank one or an over-long one", () => {
    const raw = [
      { type: "text", text: "ls\r", enter: false },
      { type: "text", text: "\x1b[31m", enter: false },
      { type: "text", text: "   ", enter: true },
      { type: "text", text: "x".repeat(KEY_BAR_TEXT_MAX + 1), enter: false },
      { type: "text", text: 42 },
      { type: "text", text: "x".repeat(KEY_BAR_TEXT_MAX), enter: "yes" },
    ];
    expect(sanitizeKeyBarItems(raw)).toEqual([{ type: "text", text: "x".repeat(KEY_BAR_TEXT_MAX), enter: false }]);
  });

  it("keeps a key's and a sequence's own name, cleaned and cut to its length, and drops a blank one", () => {
    const none = { ctrl: false, alt: false, shift: false };
    const raw = [
      { type: "key", key: "c", modifiers: { ctrl: true, alt: false, shift: false }, label: "  Stop\x1b " },
      { type: "steps", steps: [{ key: "b", modifiers: none }, { key: "t", modifiers: none }], label: "새 탭 열기 아주 길게 쓴 이름입니다" },
      { type: "key", key: "F5", label: "   " },
    ];
    const items = sanitizeKeyBarItems(raw);
    expect(items.map(keyBarItemLabel)).toEqual(["Stop", "새 탭 열기 아주 길게 쓴 이름입니".slice(0, KEY_BAR_LABEL_MAX), "F5"]);
    expect(items[2]).toEqual({ type: "key", key: "F5" });
  });

  it("holds up to KEY_BAR_ITEMS_MAX keys", () => {
    const raw = Array.from({ length: KEY_BAR_ITEMS_MAX + 10 }, (_, index) => ({ type: "text", text: `echo ${index}`, enter: true }));
    expect(sanitizeKeyBarItems(raw)).toHaveLength(KEY_BAR_ITEMS_MAX);
    expect(KEY_BAR_ITEMS_MAX).toBeGreaterThanOrEqual(64);
  });
});

describe("key bar layouts", () => {
  const custom: KeyBarItem[] = [{ type: "key", key: "Escape" }, { type: "key", key: "F5" }];

  it("names the layout a bar matches, and Custom for any other bar", () => {
    expect(keyBarLayoutOf(KEY_BAR_FULL_ITEMS)).toBe("full");
    expect(keyBarLayoutOf(sanitizeKeyBarItems(undefined))).toBe("lean");
    expect(keyBarLayoutOf(KEY_BAR_LEAN_ITEMS)).toBe("lean");
    expect(keyBarLayoutOf(KEY_BAR_LEAN_ITEMS.slice(1))).toBe("custom");
    expect(keyBarLayoutOf([...KEY_BAR_LEAN_ITEMS].reverse())).toBe("custom");
    expect(keyBarLayoutOf([])).toBe("custom");
  });

  it("floats Lean's bar, and a Custom bar only when it is drawn in Lean's style", () => {
    expect(keyBarFloats(KEY_BAR_LEAN_ITEMS, "full")).toBe(true);
    expect(keyBarFloats(KEY_BAR_FULL_ITEMS, "lean")).toBe(false);
    expect(keyBarFloats(custom, "lean")).toBe(true);
    expect(keyBarFloats(custom, "full")).toBe(false);
  });

  it("keeps Lean short, with the arrows behind the pad and what was sent behind History", () => {
    expect(KEY_BAR_LEAN_ITEMS.map(keyBarItemLabel)).toEqual(["Ctrl", "Esc", "Tab", "✥", "⚡", "↺", "Paste", "Attach", "Send"]);
  });

  const withoutControls = (items: readonly KeyBarItem[]): KeyBarItem[] => items.filter((item) => item.type !== "control");
  const controls: KeyBarItem[] = [{ type: "control", control: "direct" }, { type: "control", control: "paste" }, { type: "control", control: "attach" }];

  it("adds History to a fixed layout stored before it, and leaves any other bar as it is", () => {
    const leanBefore = withoutControls(KEY_BAR_LEAN_ITEMS).filter((item) => !(item.type === "panel" && item.panel === "history"));
    const fullBefore = withoutControls(KEY_BAR_FULL_ITEMS).filter((item) => item.type !== "panel");
    expect(withSendKey(withControls(withHistoryKey(leanBefore)))).toEqual(KEY_BAR_LEAN_ITEMS);
    expect(withSendKey(withControls(withHistoryKey(fullBefore)))).toEqual(KEY_BAR_FULL_ITEMS);
    expect(withHistoryKey(custom)).toEqual(custom);
    expect(withHistoryKey(KEY_BAR_LEAN_ITEMS)).toEqual(KEY_BAR_LEAN_ITEMS);
  });

  it("puts the Input line switch, Paste and Attach files where a bar stored before they were its keys drew them", () => {
    // Lean drew Paste and Attach files at its end and Basic at its start, each with the switch only while the input line
    // was on, as they still do; every other bar drew all three at its start; Send follows on fixed layouts
    expect(withSendKey(withControls(withoutControls(KEY_BAR_LEAN_ITEMS)))).toEqual(KEY_BAR_LEAN_ITEMS);
    expect(withSendKey(withControls(withoutControls(KEY_BAR_FULL_ITEMS)))).toEqual(KEY_BAR_FULL_ITEMS);
    expect(withControls(custom)).toEqual([...controls, ...custom]);
    expect(withSendKey(custom)).toEqual(custom);
    expect(withControls([])).toEqual(controls);
    // a bar that holds them already is left as it is
    expect(withControls(KEY_BAR_LEAN_ITEMS)).toEqual(KEY_BAR_LEAN_ITEMS);
    expect(withControls([...custom, ...controls])).toEqual([...custom, ...controls]);
    // the three take only the room a full bar has left: none of the person's keys goes for them
    const full: KeyBarItem[] = Array.from({ length: KEY_BAR_ITEMS_MAX }, (_, index) => ({ type: "text", text: `line ${index}`, enter: false }));
    expect(withControls(full)).toEqual(full);
    expect(withControls(full.slice(2))).toEqual([...controls.slice(0, 2), ...full.slice(2)]);
    // a fixed layout stored with a name on one of its keys keeps the name
    const named = withoutControls(KEY_BAR_FULL_ITEMS).filter((item) => item.type !== "panel").map((item) => item.type === "key" && item.key === "Escape" ? { ...item, label: "Cancel" } : item);
    expect(withControls(withHistoryKey(named))).toEqual([...controls.slice(1), ...named, { type: "panel", panel: "history" }]);
  });

  it("keeps a custom bar aside when a fixed layout replaces it, and brings it back with Custom", () => {
    const lean = chooseKeyBarLayout("lean", custom, null);
    expect(lean).toEqual({ keyBarItems: KEY_BAR_LEAN_ITEMS, keyBarCustomItems: custom });
    const full = chooseKeyBarLayout("full", lean.keyBarItems, lean.keyBarCustomItems);
    expect(full).toEqual({ keyBarItems: KEY_BAR_FULL_ITEMS, keyBarCustomItems: custom });
    expect(chooseKeyBarLayout("custom", full.keyBarItems, full.keyBarCustomItems)).toEqual({ keyBarItems: custom, keyBarCustomItems: custom });
  });

  it("leaves the bar as it is for Custom when no custom bar was ever kept", () => {
    expect(chooseKeyBarLayout("custom", DEFAULT_KEY_BAR_ITEMS, null)).toEqual({ keyBarItems: DEFAULT_KEY_BAR_ITEMS, keyBarCustomItems: null });
  });
});
