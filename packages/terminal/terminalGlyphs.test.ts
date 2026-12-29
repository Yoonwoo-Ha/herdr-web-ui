import { describe, expect, it } from "bun:test";
import { stubGlobals } from "../../apps/web/bridge/lib/test-helpers.ts";
import { coversAny, fitCompositionView, followLateFaces, glyphFit, iconScale, type LateFace, oversizedIcon, stretchedView } from "./terminalGlyphs.ts";

// iPhone Safari at 13px: Menlo cells are 7.84px, Hangul from Apple SD Gothic Neo 11.24px
const IOS_CELL = 7.8367;
const IOS_HANGUL = 11.245;

describe("glyphFit", () => {
  it("uniformly scales a narrow Hangul syllable up to 116% without horizontal stretch, and centers what is left", () => {
    const fit = glyphFit("한", IOS_HANGUL, IOS_CELL, 2);
    expect(fit?.stretch).toBe(1);
    expect(fit?.scale).toBeCloseTo(1.16, 6);
    expect(IOS_HANGUL * fit!.scale * fit!.stretch + fit!.spacing).toBeCloseTo(2 * IOS_CELL, 6);
    expect(fit!.spacing).toBeGreaterThan(0);
  });

  it("uniformly scales a Pretendard syllable at 14px beside JetBrains Mono Web with zero horizontal distortion", () => {
    // Pretendard Hangul advance is 0.864258em = 12.1px at 14px inside a 16.8px (2 * 8.4px) slot
    const pretendard = 14 * 0.864258;
    const fit = glyphFit("글", pretendard, 8.4, 2);
    expect(fit?.stretch).toBe(1);
    expect(fit?.scale).toBeCloseTo(1.16, 6);
    expect(pretendard * fit!.scale + fit!.spacing).toBeCloseTo(16.8, 6);
    expect(glyphFit("글", pretendard, 8, 2)?.scale).toBeCloseTo(0.86 * 16 / pretendard, 6);
  });

  it("uniformly enlarges a 1em glyph in wide Menlo cells until it reaches 86% fill without stretching", () => {
    const fit = glyphFit("界", 13, IOS_CELL, 2);
    expect(fit!.stretch).toBe(1);
    expect(13 * fit!.scale).toBeCloseTo(0.86 * 2 * IOS_CELL, 6);
    expect(fit!.spacing).toBeCloseTo(0.14 * 2 * IOS_CELL, 6);
  });

  it("leaves a glyph that fills at least 86% of its cells as drawn (CJK on Linux)", () => {
    expect(glyphFit("界", 13, 7.02, 2)).toBeNull();
    // 14px 1em glyph in 16px slot = 87.5% fill >= 86%: left crisp without scaling
    expect(glyphFit("한", 14, 8, 2)).toBeNull();
  });

  it("only centers a narrow glyph in one cell, never enlarges it", () => {
    expect(glyphFit("·", 3.25, IOS_CELL, 1)).toEqual({ scale: 1, stretch: 1, spacing: IOS_CELL - 3.25 });
  });

  it("leaves rounding-level spacing and glyphs wider than their cells alone", () => {
    expect(glyphFit("·", 4, 4.6, 1)).toBeNull();
    expect(glyphFit("한", 17, IOS_CELL, 2)).toBeNull();
  });
});

describe("icons fitted to their cells", () => {
  it("takes a Nerd Font icon wider than its cell for one to fit, and nothing else", () => {
    // Symbols Nerd Font Mono advances 1em: 13px against a 6.5px cell
    expect(oversizedIcon("\uf07b", 13, 6.5)).toBe(true);
    expect(oversizedIcon("\u{f0219}", 13, 7.8)).toBe(true);
    expect(oversizedIcon("\uf07b", 7, 6.5)).toBe(false);
    expect(oversizedIcon("👍", 13, 6.5)).toBe(false);
    expect(oversizedIcon("①", 13, 6.5)).toBe(false);
    expect(oversizedIcon("a", 13, 6.5)).toBe(false);
  });

  it("scales a run so its widest icon fills its cell", () => {
    expect(iconScale([13, 13], 6.5)).toBe(0.5);
    expect(iconScale([13, 10], 6.5)).toBe(0.5);
    expect(iconScale([6], 6.5)).toBe(1);
  });
});

// terminal.css's faces, as FontFace gives them back (Chrome quotes the family, WebKit does not)
const ICON_RANGE = "U+e000-f8ff, U+f0000-ffffd";
const HANGUL_RANGE = "U+3131-318e, U+ac00-d7a3";
const STACK = '"Symbols Nerd Font Mono", Pretendard Variable, Menlo, "Noto Sans Mono CJK KR", "Ovis Hangul Mono", monospace';

describe("coversAny", () => {
  it("finds a face for text with any character in its ranges", () => {
    expect(coversAny(HANGUL_RANGE, "[나라]")).toBe(true);
    expect(coversAny(HANGUL_RANGE, "ab ㄱ")).toBe(true);
    expect(coversAny(HANGUL_RANGE, "abc 漢字")).toBe(false);
  });

  it("reads single code points, upper case and wildcards", () => {
    expect(coversAny("u+7c", "a|b")).toBe(true);
    expect(coversAny("U+AC00-D7A3", "한")).toBe(true);
    expect(coversAny("U+4??", "\u04ff")).toBe(true);
    expect(coversAny("U+4??", "\u0500")).toBe(false);
  });

  it("takes a face with no range for every character", () => {
    expect(coversAny("U+0-10FFFF", "🙂")).toBe(true);
  });
});

interface FakeFace extends LateFace {
  status: string;
  arrive(): void;
  fail(): void;
}

const face = (family: string, unicodeRange: string, status = "unloaded"): FakeFace => {
  const { promise, resolve, reject } = Promise.withResolvers<void>();
  const fake: FakeFace = {
    family, unicodeRange, status, loaded: promise,
    arrive: () => { fake.status = "loaded"; resolve(); },
    fail: () => { fake.status = "error"; reject(new Error("network")); },
  };
  return fake;
};

const follow = (faces: FakeFace[]) => {
  const frames: (() => void)[] = [];
  let arrivals = 0;
  const late = followLateFaces(faces, (callback) => { frames.push(callback); }, () => { arrivals += 1; });
  return { late, frames, arrivals: () => arrivals, runFrames: () => { for (const callback of frames.splice(0)) callback(); } };
};

const settled = (faces: FakeFace[]) => Promise.allSettled(faces.map((each) => each.loaded));

it("refits active IME text when its font arrives and when a Latin suffix changes the scale limit", async () => {
  const hangul = face("Ovis Hangul Mono", HANGUL_RANGE);
  const frames: (() => void)[] = [];
  let changed!: () => void;
  const view = { textContent: "한", classList: { contains: () => true }, style: { transform: "" } } as unknown as HTMLElement;
  const ctx = { measureText: () => ({ width: hangul.status === "loaded" ? 12 : 15 }) };
  const restore = stubGlobals({
    document: { fonts: [hangul], createElement: () => ({ style: {}, getContext: () => ctx }) },
    requestAnimationFrame: (frame: () => void) => frames.push(frame),
    MutationObserver: class {
      constructor(notify: () => void) { changed = notify; }
      observe() {}
      disconnect() {}
    },
  });
  let stop: (() => void) | undefined;
  try {
    stop = fitCompositionView(view, () => 8.4, () => ({ family: STACK, size: 14 }));
    changed();
    expect(view.style.fontSize).toBe("14px");
    hangul.arrive();
    await hangul.loaded;
    expect(frames).toHaveLength(1);
    frames[0]!();
    expect(Number.parseFloat(view.style.fontSize)).toBeCloseTo(14 * 1.16);
    expect(Number.parseFloat(view.style.letterSpacing)).toBeCloseTo(16.8 - 12 * 1.16);

    view.textContent = "한a";
    changed();
    expect(Number.parseFloat(view.style.fontSize)).toBeCloseTo(14 * 1.08);
    expect(Number.parseFloat(view.style.letterSpacing)).toBeCloseTo(16.8 - 12 * 1.08);
    view.textContent = "한ㄱ";
    changed();
    expect(Number.parseFloat(view.style.fontSize)).toBeCloseTo(14 * 1.16);
  } finally {
    stop?.();
    restore();
  }
});

describe("followLateFaces", () => {
  it("reads each subset's range only once across draws and picks up added and replaced faces", async () => {
    let reads = 0;
    const chunks = Array.from({ length: 86 }, (_, i) => {
      const range = `U+${(0xac00 + i).toString(16)}`;
      const chunk = face("Ovis Hangul Mono", range);
      Object.defineProperty(chunk, "unicodeRange", { get() { reads++; return range; } });
      return chunk;
    });
    const { late, runFrames, arrivals } = follow(chunks);
    for (let i = 0; i < 50; i++) {
      if (i % 10 === 0) await Promise.resolve();
      late.ask(STACK, String.fromCodePoint(0xac00 + i));
    }
    expect(reads).toBeLessThanOrEqual(chunks.length);
    const added = face("Ovis Hangul Mono", "U+D7A3");
    chunks.push(added);
    late.ask(STACK, "힣");
    chunks[51]!.arrive();
    await chunks[51]!.loaded;
    runFrames();
    expect(arrivals()).toBe(0);
    chunks[49]!.arrive();
    await chunks[49]!.loaded;
    runFrames();
    expect(arrivals()).toBe(1);

    added.arrive();
    await added.loaded;
    runFrames();
    expect(arrivals()).toBe(2);
    const replacement = face("Ovis Hangul Mono", "U+D7A2");
    chunks[chunks.length - 1] = replacement;
    late.ask(STACK, "힢");
    replacement.arrive();
    await replacement.loaded;
    runFrames();
    expect(arrivals()).toBe(3);
    late.stop();
  });

  it("matches across a page boundary and follows a different stack on the same draw", async () => {
    const crossing = face("Selected", "U+ACFF-AD01");
    const nearby = face("Selected", "U+AD02");
    const icon = face("Selected", "U+1F680");
    const { late, runFrames, arrivals } = follow([crossing, nearby, icon]);
    late.ask(STACK, "가");
    late.ask("Selected, monospace", "\uAD00🚀");
    nearby.arrive();
    await nearby.loaded;
    runFrames();
    expect(arrivals()).toBe(0);
    for (const chunk of [crossing, icon]) {
      chunk.arrive();
      await chunk.loaded;
      runFrames();
    }
    expect(arrivals()).toBe(2);
    late.stop();
  });

  it("measures again once for faces that arrive between two frames, and again for a later one", async () => {
    const icons = face('"Symbols Nerd Font Mono"', ICON_RANGE);
    const regular = face("Ovis Hangul Mono", HANGUL_RANGE);
    const bold = face("Ovis Hangul Mono", HANGUL_RANGE);
    const { late, frames, arrivals, runFrames } = follow([icons, regular, bold]);
    late.ask(STACK, "\uf07b 가");
    icons.arrive();
    regular.arrive();
    await settled([icons, regular]);
    expect(frames).toHaveLength(1);
    runFrames();
    expect(arrivals()).toBe(1);

    bold.arrive();
    await settled([bold]);
    runFrames();
    expect(arrivals()).toBe(2);
  });

  it("measures again for a chunk that arrived when another chunk of the text failed", async () => {
    const first = face("Pretendard Variable", "U+ac00-b097");
    const second = face("Pretendard Variable", "U+b098-d7a3");
    const { late, arrivals, runFrames } = follow([first, second]);
    late.ask(STACK, "가나");
    first.fail();
    second.arrive();
    await settled([first, second]);
    runFrames();
    expect(arrivals()).toBe(1);
  });

  it("follows the face of a character drawn while another face of its family is loading", async () => {
    const loading = face("Pretendard Variable", "U+ac00-b097", "loading");
    const later = face("Pretendard Variable", "U+b098-d7a3");
    const { late, arrivals, runFrames } = follow([loading, later]);
    late.ask(STACK, "가");
    late.ask(STACK, "a나");
    loading.fail();
    later.arrive();
    await settled([loading, later]);
    runFrames();
    expect(arrivals()).toBe(1);
  });

  it("follows a face whose family was typed in another case, as CSS matches it", async () => {
    const chunk = face('"Pretendard Variable"', "U+ac00-d7a3");
    const { late, arrivals, runFrames } = follow([chunk]);
    late.ask('"Symbols Nerd Font Mono", "pretendard variable", Menlo, monospace', "나");
    chunk.arrive();
    await settled([chunk]);
    runFrames();
    expect(arrivals()).toBe(1);
  });

  it("measures again for a face that WebKit calls failed while it loads, as it does with every one that is to swap", async () => {
    const chunk = face("Ovis Hangul Mono", HANGUL_RANGE, "error");
    const { late, arrivals, runFrames } = follow([chunk]);
    late.ask(STACK, "가");
    chunk.arrive();
    await settled([chunk]);
    runFrames();
    expect(arrivals()).toBe(1);
  });

  it("follows no face that loaded, stands outside the stack or covers none of the text", async () => {
    const faces = [
      face("Ovis Hangul Mono", HANGUL_RANGE, "loaded"),
      face('"JetBrains Mono Web"', "U+0-10ffff"),
      face('"Symbols Nerd Font Mono"', ICON_RANGE),
    ];
    const { late, frames } = follow(faces);
    late.ask(STACK, "가");
    for (const each of faces) each.arrive();
    await settled(faces);
    expect(frames).toHaveLength(0);
  });

  it("measures again for a face that arrived while its characters were boxes once one is drawn from it", async () => {
    const lines = face("Late Lines", "U+2500-257F");
    const { late, frames, arrivals, runFrames } = follow([lines]);
    late.ask("Late Lines, monospace", "\u2500", true);
    lines.arrive();
    await settled([lines]);
    expect(frames).toHaveLength(0);
    late.ask("Late Lines, monospace", "\u2500");
    runFrames();
    expect(arrivals()).toBe(1);
    late.ask("Late Lines, monospace", "\u2500");
    expect(frames).toHaveLength(0);
  });

  it("measures again on arrival for a face a character drawn from it asked for while it loaded", async () => {
    const lines = face("Late Lines", "U+2500-257F");
    const { late, arrivals, runFrames } = follow([lines]);
    late.ask("Late Lines, monospace", "\u2500", true);
    late.ask("Late Lines, monospace", "\u2502");
    lines.arrive();
    await settled([lines]);
    runFrames();
    expect(arrivals()).toBe(1);
  });

  it("measures nothing again for a terminal that stopped", async () => {
    const icons = face('"Symbols Nerd Font Mono"', ICON_RANGE);
    const hangul = face("Ovis Hangul Mono", HANGUL_RANGE);
    const { late, frames, arrivals, runFrames } = follow([icons, hangul]);
    late.ask(STACK, "\uf07b가");
    icons.arrive();
    await settled([icons]);
    late.stop();
    runFrames();
    hangul.arrive();
    await settled([hangul]);
    expect(frames).toHaveLength(0);
    expect(arrivals()).toBe(0);
  });
});

describe("stretchedView", () => {
  it("adds the stretch to xterm's move of a long composition, counting the stretched width", () => {
    expect(stretchedView("translateX(min(0px, calc(40px - 100%)))", "scaleX(1.1)")).toBe("translateX(min(0px, calc(40px - 110%))) scaleX(1.1)");
    // as Chromium gives the same value back
    expect(stretchedView("translateX(min(0px, -100% + 40px))", "scaleX(1.1)")).toBe("translateX(min(0px, calc(40px - 110%))) scaleX(1.1)");
    expect(stretchedView("translateX(min(0px, calc(-3.5px - 100%)))", "scaleX(1.1)")).toBe("translateX(min(0px, calc(-3.5px - 110%))) scaleX(1.1)");
    expect(stretchedView("translateX(min(0px, -100% - 3.5px))", "scaleX(1.1)")).toBe("translateX(min(0px, calc(-3.5px - 110%))) scaleX(1.1)");
  });

  it("is the stretch alone with no move, and xterm's move alone with no stretch", () => {
    expect(stretchedView("", "scaleX(1.08)")).toBe("scaleX(1.08)");
    expect(stretchedView("translateX(min(0px, calc(40px - 100%)))", "")).toBe("translateX(min(0px, calc(40px - 100%)))");
  });
});
