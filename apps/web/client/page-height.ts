import { recall, remember } from "./remember.ts";

/*
 * How high the page is: as high as the window, or as what a keyboard leaves of that, which a phone's browser does not take off the page by itself.
 * Whether there is one is said to the terminal from here too, so that both go by the same. Not all that a phone or a tablet tells of its window is so.
 */

/** No bar of a browser takes as much as the lowest keyboard. This and the next are points of the screen, which Safari may draw a page larger or smaller than. */
const KEYBOARD_PX = 120;
/** A line to write in and what stands around it need more: an iPhone that was turned with its keyboard open may tell of less than nothing. */
const LEAST_PX = 48;
/** What a phone tells while it is turned is over sooner: iOS 27 passes other heights for up to 0.11 s. */
const STANDS_MS = 300;
/** An iPad with keys of its own tells of a lower window for one frame with each letter. A lower one has to last for so long there. */
const LASTS_MS = 40;
/** For so long after the page is back an iPhone may go on telling of what its keyboard left of it before, and then no event says what is right (WebKit bug 218983). */
const BACK_MS = 350;
/** The smallest iPad is so wide on its short side, and no iPhone, which may call itself a Mac as well. */
const IPAD_SHORT = 744;
/** What a keyboard left of the page, by the width of that. Tomorrow it may be another one: each right height that stands takes the place of the one before. */
const KEYBOARD = "ovis:next-keyboard";
/** The app was turned: iOS goes on with its wrong heights where the page is loaded anew, until the app is started again. */
const WAS_TURNED = "ovis:next-turned";
/** So much of the page the box gets where nobody has written on this iPhone yet, held upright and sideways. Upright less than any keyboard seen has left: a gap over the keys is better than a box behind them. Sideways the line of the PC's load stands lowest, and in less room than this it would lie over the words. */
const LEFT = { upright: .45, sideways: .27 };
function keptKeyboards(of: () => string | null): [number, number][] {
  try {
    const all = JSON.parse(of() ?? "[]") as [number, number][];
    return all.filter(([width, height]) => typeof width === "number" && height >= LEAST_PX);
  } catch { return []; /* what is there is not from here */ }
}
function wasTurned(): boolean { try { return sessionStorage.getItem(WAS_TURNED) !== null; } catch { return false; } }

export interface Keyboard {
  isUp: boolean;
  /** So much of the window it takes. */
  takes: number;
  /** Called each time the window was looked at. */
  readonly heard: Set<() => void>;
}

/** Makes the page as high as it has room, from now on. */
export function followWindow(): Keyboard {
  const keyboard: Keyboard = { isUp: false, takes: 0, heard: new Set() }, view = window.visualViewport, page = document.documentElement;
  if (!view) return keyboard;
  const { platform, maxTouchPoints, userAgent } = navigator, short = Math.min(screen.width, screen.height), long = Math.max(screen.width, screen.height);
  // an iPad has keys of its own more often, and nobody has seen it tell of a wrong height
  const inApp = (navigator as { standalone?: boolean }).standalone === true && userAgent.includes("iPhone"), isPad = maxTouchPoints > 1 && /^(?:iPad|Mac)/.test(platform) && short >= IPAD_SHORT;
  let free = view.height, wide = page.clientWidth, turned = inApp && wasTurned(), zoom = view.scale, lowest = Infinity, isBack = false;
  /** This phone's keyboard lies over the page, which stays as high as it was. */
  let liesOver = false;
  let stands: ReturnType<typeof setTimeout> | undefined, lasts: ReturnType<typeof setTimeout> | undefined, late: ReturnType<typeof setTimeout> | undefined, frame = 0;
  /** How high the window is without a keyboard, by its width, and what a keyboard left of that: since the app was started, and before, when it may have been another one. */
  const whole = new Map<number, number>(), left = new Map(keptKeyboards(() => sessionStorage.getItem(KEYBOARD))), before = new Map(keptKeyboards(() => recall(KEYBOARD)));

  /** What shows of the window, as if nobody looked closer: two fingers narrow it. Safari's own zoom of a page is told as a scale as well, and leaves it as wide as the page. */
  const seen = (): { told: number; scale: number; isNear: boolean } => {
    const { clientWidth } = page, isNear = view.scale !== 1 && view.width < clientWidth - 2, near = isNear ? clientWidth / view.width : 1, told = view.height * near;
    // the width of the page is a whole number, and what shows of it is not
    return { told: isNear && clientWidth === wide && Math.abs(told - free) < 2 ? free : told, scale: view.scale / near, isNear };
  };

  const fit = (): void => {
    const { style, clientWidth, clientHeight } = page, { told, scale, isNear } = seen(), least = KEYBOARD_PX / scale, isOne = told * scale >= LEAST_PX, writes = document.activeElement?.matches("input, textarea, [contenteditable]") === true;
    // Safari zooms the page: half of the window may be as wide by then as all of it was
    if (Math.abs(scale - zoom) > .02) { zoom = scale; whole.clear(); }
    const was = whole.get(clientWidth);
    // held sideways it may never have been seen without a keyboard, and is as high as the screen is wide
    const isSideways = inApp && Math.abs(clientWidth * scale - long) <= scale, all = Math.max(was ?? clientHeight, isOne ? clientHeight : 0, isSideways ? short / scale : 0), isOpen = writes && all - told > least;
    if (inApp && clientWidth !== wide && !turned) {
      turned = true;
      try { sessionStorage.setItem(WAS_TURNED, "1"); } catch { /* until the page is loaded anew */ }
    }
    // once an iPhone was turned, the app of its home screen is told a wrong height at each one that opens, until it is started anew: less than nothing, or only the bar over the keys. No other number there says it right
    const isWrong = !isOne || (turned && writes && !isOpen && told < all - 1);
    // of one from before and a guess the lower one: a gap over the keys, and no box behind them
    const guess = Math.min(before.get(clientWidth) ?? Infinity, turned ? Math.round(all * (isSideways ? LEFT.sideways : LEFT.upright)) : Infinity);
    // a phone puts its keyboard away with the page, and nobody writes. In the app of an iPhone's home screen the page itself gets lower with what is seen of it
    const full = inApp ? all : clientHeight, isPast = isBack && !writes && full - told > least;
    const height = isPast ? full : !isWrong ? told : (writes ? left.get(clientWidth) ?? (guess < Infinity ? guess : undefined) : undefined) ?? (isOne ? told : clientWidth === wide ? free : clientHeight);
    clearTimeout(stands);
    // at once where it is the first one or lower than that, as somebody may turn it right away. On the way of a turn it tells of higher ones: such a one has to stand first
    if (isOpen && !isWrong && told !== left.get(clientWidth)) {
      const known = (): void => {
        left.set(clientWidth, told);
        before.set(clientWidth, told);
        if (!inApp) return;
        remember(KEYBOARD, JSON.stringify([...before]));
        try { sessionStorage.setItem(KEYBOARD, JSON.stringify([...left])); } catch { /* until the page is loaded anew */ }
      };
      if (told <= (left.get(clientWidth) ?? before.get(clientWidth) ?? Infinity)) known(); else stands = setTimeout(known, STANDS_MS);
    }
    style.setProperty("--height", `${height}px`);

    // the app of an Android phone says how much its keyboard takes: in half of the screen the window is as low as over one, and nothing else tells the two apart
    const { __ovisNativeIme: word } = window as { __ovisNativeIme?: unknown }, says = typeof word === "number" ? word : null;
    // it goes a moment after its field has lost the focus, and stays when the phone is turned
    const takes = says ?? Math.max(clientHeight, writes || keyboard.isUp ? all : 0) - height;
    if (!inApp && clientHeight - told > least) liesOver = true;
    // where it makes the page itself lower, nobody knows how high a window is that was turned with it: it is up until more shows than the least that did
    lowest = writes && was === undefined && !liesOver && !isSideways ? Math.min(clientWidth === wide ? lowest : Infinity, height) : Infinity;
    keyboard.isUp = says === null ? takes > least || (keyboard.isUp && lowest < Infinity && height < lowest + least) : says > 0;
    keyboard.takes = keyboard.isUp ? Math.max(0, takes) : 0;
    // one that comes up slowly makes the page a little lower many times
    if (!keyboard.isUp && !isWrong && !isPast && !(inApp && isBack) && !(writes && was !== undefined && clientHeight < was)) whole.set(clientWidth, clientHeight);
    // an iPhone says that the bar at the lower edge takes its room under the keyboard too
    if (keyboard.isUp) style.setProperty("--foot", "0px"); else style.removeProperty("--foot");
    if (view.offsetTop > 0 && !isNear) window.scrollTo(0, 0);
    // that takes a field far down out of sight again, which the browser had just moved above the keyboard
    const field = document.activeElement;
    if (height < free && !isNear && field?.matches("input, textarea:not(.xterm-helper-textarea)")) field.scrollIntoView({ block: "nearest" });
    free = height;
    wide = clientWidth;
    for (const hear of keyboard.heard) hear();
  };

  /** `hasLasted`: it counts, however low the window is told to be. */
  const look = (hasLasted = false): void => {
    if (isPad && !hasLasted && page.clientWidth === wide && seen().told < free - 1) {
      lasts ??= setTimeout(() => { lasts = undefined; look(true); }, LASTS_MS);
      // the browser moves the page to the field meanwhile
      if (!seen().isNear) window.scrollTo(0, 0);
      return;
    }
    clearTimeout(lasts);
    lasts = undefined;
    fit();
  };
  const told = (): void => { isBack = false; look(); };
  const leaves = (): void => { clearTimeout(late); cancelAnimationFrame(frame); };
  const comesBack = (): void => {
    leaves();
    isBack = true;
    keyboard.isUp = false;
    look(true);
    frame = requestAnimationFrame(() => look());
    late = setTimeout(told, BACK_MS);
  };
  view.addEventListener("resize", told);
  view.addEventListener("scroll", told);
  window.addEventListener("ovis-native-ime", told);
  document.addEventListener("visibilitychange", () => { if (document.hidden) leaves(); else comesBack(); });
  // Safari's own Back
  window.addEventListener("pageshow", ({ persisted }) => { if (persisted) comesBack(); });
  look(true);
  return keyboard;
}

let one: Keyboard | undefined;
/** That of this window, for the page and for whoever else asks. */
export const pageKeyboard = (): Keyboard => one ??= followWindow();
