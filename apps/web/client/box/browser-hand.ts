import type { PageAct } from "../../../../packages/wire/v1.ts";
import type { Near } from "./browser-near.ts";
import { Quiet, type Spot } from "./browser-quiet.ts";

/** What is drawn over the page. All of it stands in one box as large as the picture, and nothing of it takes a press. */
export interface HandParts {
  /** The pointer goes across with the first and down with the second: at two paces, so that it takes a bow as a hand does. */
  across: HTMLElement; down: HTMLElement; tip: HTMLElement;
  says: HTMLElement; words: HTMLElement;
  /** What is pressed, as it was: it lifts for a moment. And the glass that the press leaves. */
  lift: HTMLCanvasElement; glass: HTMLCanvasElement;
  looks: HTMLElement; sweep: HTMLElement; dots: readonly HTMLElement[];
}
/** How it is shown: `calm` without movement, `off` not at all. */
export type Manner = "full" | "calm" | "off";
/** What the picture shows that is drawn now. */
export interface Drawn { front?: string | undefined; document?: string | undefined }

const HAND = "cubic-bezier(.4,.2,.1,1)", BOW = "cubic-bezier(.6,.05,.2,1)", OVER = "cubic-bezier(.2,1.35,.4,1)", OUT = "cubic-bezier(.2,.8,.3,1)";
/** A picture waits so long at most for the hand to come: it shows what the press has done. */
export const WAITS_MS = 380;
/** So wide a picture is looked at for a place where nothing stands. */
const LOOKS_AT = 360;
/** So often at most the words look whether their place is still empty. */
const AGAIN_MS = 200;
/** Of acts that come sooner one after another only the last is put in words, once it rests there. */
const SOON_MS = 400;
const GLASS = 88, RESTS_MS = 2_600, FAILED_MS = 6_000;

class Over extends Error {}
const scaled = ({ x, y, width, height }: Spot, by: number): Spot => ({ x: Math.floor(x * by), y: Math.floor(y * by), width: Math.floor(width * by), height: Math.floor(height * by) });
/** Where the pointer rests in that: the sign of its agent hangs below, and not over the words of a button. */
const tipIn = ({ x, y, width, height }: Spot): { x: number; y: number } => ({ x: x + Math.min(width * .66, width / 2 + 60), y: y + height * (height < 60 ? .74 : .5) });

/** The hand of an agent over the page that it uses. It follows what the agent does and holds it up nowhere: of several things at once it goes to the last, and leaves a dot where the others were. */
export class Hand {
  /** The last act that it has gone to. */
  #last = -1;
  #failed = -1;
  #begun = false;
  #queue: PageAct[] = [];
  #goes = false;
  #round = 0;
  #at: { x: number; y: number } | null = null;
  readonly #moving = new Set<Animation>();
  #rests: ReturnType<typeof setTimeout> | undefined;
  #dot = 0;
  /** What the agent has done by now, when the last of it came, and how long after the one before. */
  #acts: readonly PageAct[] = [];
  #came = -Infinity;
  #gap = Infinity;
  #said = 0;
  /** Where the words stand now, and of which document. */
  #stands: { spot: Spot; document: string | undefined } | null = null;
  #looked = -Infinity;
  #looksAgain: ReturnType<typeof setTimeout> | undefined;
  /** The act that the words were of last. */
  #spoke = -1;
  /** Told of the next picture. */
  #drawn: (() => void) | null = null;
  #arrived: (() => void) | null = null;

  constructor(private readonly parts: HandParts, private readonly picture: HTMLCanvasElement, private readonly given: {
    drawn: () => Drawn | null; manner: () => Manner; says: (act: PageAct) => string;
    /** The next picture waits until then. */ holds: (until: Promise<void>) => void;
    /** On a phone, how near one looks. There is no room for words over the picture there: the row over the page has them. */ near?: Pick<Near, "by"> | undefined;
  }) {}

  /** What the agent has done by now. What was over before somebody came is not shown anew. */
  follows(acts: readonly PageAct[]): void {
    if (!this.#begun && acts.length) { this.#begun = true; this.#last = acts.filter(({ ends }) => ends).at(-1)?.n ?? this.#last; }
    const last = acts.at(-1), now = performance.now();
    this.#acts = acts;
    if (last && last.n < this.#last) this.#last = this.#failed = last.n;
    if (this.given.manner() === "off") { if (last) this.#last = last.n; return; }
    for (const act of acts) if (act.n > this.#last) {
      this.#last = act.n;
      this.#gap = now - this.#came;
      this.#came = now;
      if (act.moved) this.#clears();
      this.#queue.push(act);
      if (this.#isHere(act) && !act.moved && !this.#goes && /^(?:click|type)$/.test(act.kind ?? "") && this.given.manner() === "full") this.given.holds(new Promise((come) => { this.#arrived = come; }));
    } else if (act.ends === "failed" && act.n > this.#failed && act.n === last?.n) { this.#failed = act.n; this.#queue.push(act); }
    if (!this.#goes && this.#queue.length) void this.#go();
  }

  /** A person has the page, or there is another one: nothing of it stays, from this moment on. */
  leaves(): void {
    this.#round += 1;
    this.#queue = [];
    clearTimeout(this.#rests);
    clearTimeout(this.#looksAgain);
    for (const one of this.#moving) one.cancel();
    this.#moving.clear();
    for (const part of [this.parts.across, this.parts.says, this.parts.lift, this.parts.glass, this.parts.looks, ...this.parts.dots]) part.style.opacity = "0";
    this.#at = null;
    this.#stands = null;
    this.#come();
  }

  /** Another picture is there: the words go where they would lie over something of it, and all of it goes with the page that it was of. */
  redraws(): void {
    const stands = this.#stands, drawn = this.given.drawn();
    this.#drawn?.();
    this.#drawn = null;
    if (!stands) return;
    const isOther = drawn?.document !== stands.document;
    clearTimeout(this.#looksAgain);
    const soon = this.#looked + AGAIN_MS - performance.now();
    if (!isOther && soon > 0) { this.#looksAgain = setTimeout(() => this.redraws(), soon); return; }
    this.#looked = performance.now();
    if (!isOther) { const { quiet, by } = this.#look(); if (quiet.isEmpty(scaled(stands.spot, by))) return; }
    this.#hush();
    if (isOther && !this.#goes) this.#steps();
  }
  /** The page goes on under them: what marks a place of it is over at once. */
  #clears(): void {
    const { lift, glass, dots } = this.parts;
    for (const part of [lift, glass, ...dots]) for (const moving of part.getAnimations()) moving.cancel();
    if (this.#stands) this.#hush();
  }
  #hush(): void {
    clearTimeout(this.#looksAgain);
    this.#stands = null;
    this.#said += 1;
    this.#fades(this.parts.says, 0, 90).catch(() => {});
  }
  /** It is not in the way of what comes. */
  #steps(): void { this.#at = null; this.#fades(this.parts.across, 0, 160).catch(() => {}); }

  /** The picture has another size: what stands over it was of the one before. */
  resizes(): void { if (this.#at || this.#goes) this.leaves(); }

  /** Once, as the page goes from one to the other. */
  passes(to: "agent" | "person" | "done"): void {
    if (this.given.manner() !== "full") return;
    this.parts.sweep.dataset["to"] = to;
    void this.#move(this.parts.sweep, [{ transform: "translateX(-70%)", opacity: 0 }, { opacity: .55, offset: .45 }, { transform: "translateX(70%)", opacity: 0 }], 760, "cubic-bezier(.4,0,.3,1)").catch(() => {});
  }

  #come(): void { this.#arrived?.(); this.#arrived = null; }
  #isHere({ box, seen, front, document }: PageAct): boolean {
    const drawn = this.given.drawn();
    return drawn !== null && (box !== undefined || seen !== undefined) && (front === undefined || front === drawn.front) && (document === undefined || drawn.document === undefined || document === drawn.document);
  }
  #size(): { width: number; height: number } { return { width: this.picture.clientWidth, height: this.picture.clientHeight }; }
  #spot({ x, y, width, height }: NonNullable<PageAct["box"]>): Spot { const all = this.#size(); return { x: x * all.width, y: y * all.height, width: width * all.width, height: height * all.height }; }

  /** Moves it to where its style has it by now. It goes by itself from there on, without the page's work. */
  async #move(part: HTMLElement, frames: Keyframe[], duration: number, easing = OUT): Promise<void> {
    const round = this.#round, moving = part.animate(frames, { duration, easing });
    this.#moving.add(moving);
    await moving.finished.catch(() => {});
    this.#moving.delete(moving);
    if (round !== this.#round) throw new Over();
  }
  async #wait(ms: number): Promise<void> {
    const round = this.#round;
    await new Promise((over) => { setTimeout(over, ms); });
    if (round !== this.#round) throw new Over();
  }
  /** The next frame that the screen draws; where it draws none there is nothing to wait for. */
  async #frame(): Promise<void> {
    const round = this.#round;
    if (!document.hidden) await new Promise((next) => { requestAnimationFrame(next); });
    if (round !== this.#round) throw new Over();
  }
  #fades(part: HTMLElement, to: 0 | 1, ms = 140): Promise<void> {
    const from = getComputedStyle(part).opacity;
    part.style.opacity = `${to}`;
    return Number(from) === to ? Promise.resolve() : this.#move(part, [{ opacity: from }, { opacity: to }], ms);
  }

  async #go(): Promise<void> {
    this.#goes = true;
    clearTimeout(this.#rests);
    let rest = RESTS_MS;
    try {
      for (let act = this.#queue.shift(); act; act = this.#queue.shift()) {
        const failed = act.ends === "failed" && act.n === this.#failed;
        if (this.#queue.some(({ kind }) => kind !== undefined)) { if (act.box && !act.moved && this.#isHere(act)) this.#leavesDot(this.#spot(act.box)); continue; }
        // the picture before it is of another place
        if (act.moved && !failed) await Promise.race([new Promise<void>((come) => { this.#drawn = come; }), this.#wait(WAITS_MS)]);
        await (failed ? this.#fails(act) : this.#does(act));
        rest = failed ? FAILED_MS : RESTS_MS;
      }
    } catch (error) { if (!(error instanceof Over)) throw error; } finally {
      this.#goes = false;
      this.#come();
    }
    if (this.#queue.length) return void this.#go();
    const round = this.#round;
    this.#rests = setTimeout(() => { if (round === this.#round) for (const part of [this.parts.across, this.parts.says]) this.#fades(part, 0, 260).catch(() => {}); this.#at = null; }, rest);
  }

  async #does(act: PageAct): Promise<void> {
    const { kind, box, seen } = act;
    if (!this.#isHere(act)) {
      this.#hush();
      if (kind === "scroll" || kind === "navigate") this.#steps();
      this.#come();
      return;
    }
    if (kind === "read") {
      const all = (box ? [box] : seen ?? []).slice(0, 4).map((one) => this.#spot(one));
      for (const [i, spot] of all.entries()) {
        // another page may have come at each wait
        if (!this.#isHere(act)) { this.#steps(); break; }
        this.#frames(spot);
        await this.#points(spot.x + Math.min(spot.width * .8, 160), spot.y + spot.height * .75);
        if (!this.#isHere(act)) { this.#steps(); break; }
        if (!i) void this.#speaks(act, spot, all).catch(() => {});
        if (this.#queue.length) break;
        await this.#wait(this.given.manner() === "full" ? 150 : 60);
      }
      void this.#fades(this.parts.looks, 0).catch(() => {});
      return;
    }
    if (!box) return this.#speaks(act, null);
    const spot = this.#spot(box);
    const { x, y } = tipIn(spot);
    // what it said of the place before does not stay as it goes, nor comes yet
    this.#hush();
    await this.#points(x, y);
    // another page has come meanwhile, and has nothing of that
    if (!this.#isHere(act)) { this.#steps(); this.#come(); return; }
    // the page has been scrolled for a later one, and this is no more where it was
    if (this.#acts.some(({ n, moved }) => n > act.n && moved)) { this.#come(); return; }
    // it is known by now that this one came to nothing: `#fails` says so
    if (this.#acts.find(({ n }) => n === act.n)?.ends === "failed") { this.#come(); return; }
    if (kind === "click" || kind === "type" || kind === "select") this.#presses(spot);
    // the press is not to wait for its words
    void this.#speaks(act, spot).catch(() => {});
    await this.#wait(this.given.manner() === "full" ? 110 : 0);
    this.#come();
  }

  async #fails(act: PageAct): Promise<void> {
    if (this.given.manner() === "full" && this.#at) void this.#move(this.parts.tip, [0, -5, 4, -3, 1, 0].map((x) => ({ transform: `translateX(${x}px)` })), 280, "linear").catch(() => {});
    await this.#speaks(act, act.box && this.#isHere(act) ? this.#spot(act.box) : this.#at && { ...this.#at, width: 1, height: 1 });
  }

  /** Its tip goes there. */
  async #points(x: number, y: number): Promise<void> {
    const { across, down } = this.parts, from = this.#at ?? { x: this.#size().width * .9, y: this.#size().height * .95 }, far = Math.hypot(x - from.x, y - from.y), isNew = this.#at === null;
    const stand = (): void => { this.#at = { x, y }; across.style.transform = `translateX(${x}px)`; down.style.transform = `translateY(${y}px)`; };
    if (this.given.manner() !== "full") {
      if (far > 1 && this.#gap > SOON_MS) await this.#fades(across, 0, 80);
      stand();
      return this.#fades(across, 1);
    }
    // what there was to do for it is not to take away the first of its way
    await this.#frame();
    stand();
    if (isNew) void this.#fades(across, 1, 120).catch(() => {});
    if (far <= 1) return;
    const ms = Math.min(330, 150 + far * .5);
    await Promise.all([this.#move(across, [{ transform: `translateX(${from.x}px)` }, { transform: `translateX(${x}px)` }], ms, HAND), this.#move(down, [{ transform: `translateY(${from.y}px)` }, { transform: `translateY(${y}px)` }], ms, BOW)]);
  }

  /** The pointer gives, what it presses lifts, and a glass ring goes out from there. */
  #presses(spot: Spot): void {
    if (this.given.manner() !== "full" || !this.#at) return;
    const { tip, glass, lift } = this.parts, { x, y } = this.#at, dots = this.picture.width / this.picture.clientWidth, whole = this.#size();
    void this.#move(tip, [{ transform: "scale(1)" }, { transform: "scale(.78)", offset: .35 }, { transform: "scale(1.06)", offset: .75 }, { transform: "scale(1)" }], 320).catch(() => {});
    if (spot.width > 4 && spot.width * spot.height < whole.width * whole.height * .3) {
      Object.assign(lift, { width: Math.max(1, Math.round(spot.width * dots)), height: Math.max(1, Math.round(spot.height * dots)) });
      Object.assign(lift.style, { width: `${spot.width}px`, height: `${spot.height}px`, borderRadius: `${Math.min(10, spot.height / 4)}px` });
      lift.getContext("2d")!.drawImage(this.picture, spot.x * dots, spot.y * dots, spot.width * dots, spot.height * dots, 0, 0, lift.width, lift.height);
      const at = `translate(${spot.x}px, ${spot.y}px)`, by = Math.min(.05, 8 / spot.width);
      void this.#move(lift, [{ transform: `${at} scale(1)`, opacity: 1 }, { transform: `${at} scale(${1 - by})`, opacity: 1, offset: .22 }, { transform: `${at} translateY(-2px) scale(${1 + by})`, opacity: 1, offset: .6 }, { transform: `${at} scale(1)`, opacity: 0 }], 420).catch(() => {});
    }
    // the picture under it, a little larger, so that its edge bends what is there
    const pen = glass.getContext("2d")!, side = glass.width = glass.height = Math.round(GLASS * dots), part = side / 1.3;
    pen.drawImage(this.picture, x * dots - part / 2, y * dots - part / 2, part, part, 0, 0, side, side);
    const at = `translate(${x - GLASS / 2}px, ${y - GLASS / 2}px)`, by = this.given.near?.by ?? 1;
    void this.#move(glass, [{ transform: `${at} scale(${.3 / by})`, opacity: 0 }, { transform: `${at} scale(${.62 / by})`, opacity: 1, offset: .25 }, { transform: `${at} scale(${1.1 / by})`, opacity: 0 }], 460).catch(() => {});
  }

  #leavesDot({ x, y, width, height }: Spot): void {
    if (this.given.manner() !== "full") return;
    const dot = this.parts.dots[this.#dot++ % this.parts.dots.length]!;
    dot.style.transform = `translate(${x + width / 2 - 4}px, ${y + height - 4}px)`;
    void this.#move(dot, [{ opacity: .9 }, { opacity: .6, offset: .5 }, { opacity: 0 }], 1_400).catch(() => {});
  }

  #frames({ x, y, width, height }: Spot): void {
    Object.assign(this.parts.looks.style, { width: `${width + 10}px`, height: `${height + 6}px`, transform: `translate(${x - 5}px, ${y - 3}px)`, opacity: "1" });
  }

  /** Where nothing is in the picture as it is now, `by` so much smaller. `also`: what counts as full. */
  #look(also: readonly Spot[] = []): { quiet: Quiet; by: number } {
    const { width, height } = this.#size(), by = Math.min(1, LOOKS_AT / width), small = new OffscreenCanvas(Math.max(1, Math.round(width * by)), Math.max(1, Math.round(height * by))), pen = small.getContext("2d", { willReadFrequently: true })!;
    pen.drawImage(this.picture, 0, 0, small.width, small.height);
    pen.fillStyle = "#000";
    for (const one of also) for (let line = 0; line < one.height * by; line += 2) pen.fillRect(one.x * by, one.y * by + line, one.width * by, 1);
    return { quiet: new Quiet(pen.getImageData(0, 0, small.width, small.height).data, small.width, small.height), by };
  }

  /** What it does stands beside that, where nothing is written; where there is no such place the row over the page says it alone. `also`: what it goes to next. */
  async #speaks(act: PageAct, spot: Spot | null, also: readonly Spot[] = []): Promise<void> {
    if (this.given.near) return;
    const { says, words } = this.parts, { width } = this.#size(), isFull = this.given.manner() === "full", said = ++this.#said, isSame = this.#spoke === act.n;
    this.#spoke = act.n;
    if (Number(getComputedStyle(says).opacity) > 0) await this.#fades(says, 0, 70);
    const rests = act.ends === "failed" ? 0 : this.#came + SOON_MS - performance.now();
    if (this.#gap < SOON_MS && rests > 0) await this.#wait(rests);
    if (!spot || !width || said !== this.#said || ((act.box || act.seen) && !this.#isHere(act))) return;
    words.textContent = this.given.says(act);
    says.dataset["failed"] = `${act.ends === "failed"}`;
    const { quiet, by } = this.#look(also);
    const size = { width: Math.ceil(says.offsetWidth * by), height: Math.ceil(says.offsetHeight * by) }, tip = act.box ? tipIn(spot) : this.#at ?? tipIn(spot);
    const around = { x: Math.min(spot.x, tip.x) * by, y: spot.y * by, width: Math.max(spot.width, tip.x + 38 - spot.x) * by, height: Math.max(spot.height, tip.y + 40 - spot.y) * by };
    const place = quiet.near(around, size, Math.ceil(6 * by), Math.max(quiet.width, quiet.height) * .5);
    if (!place) return;
    const to = { x: place.x / by, y: place.y / by }, stands = `translate(${to.x}px, ${to.y}px)`;
    this.#stands = { spot: { ...to, width: says.offsetWidth, height: says.offsetHeight }, document: this.given.drawn()?.document };
    Object.assign(says.style, { transform: stands, opacity: "1" });
    if (!isFull || isSame) return this.#move(says, [{ opacity: 0 }, { opacity: 1 }], 140);
    const drop = `translate(${tip.x - says.offsetWidth / 2}px, ${tip.y - says.offsetHeight / 2}px) scale(.18, .5)`;
    void this.#move(words, [{ opacity: 0 }, { opacity: 0, offset: .3 }, { opacity: 1, offset: .7 }, { opacity: 1 }], 280, "linear").catch(() => {});
    await this.#move(says, [{ transform: drop, opacity: 0 }, { opacity: .5, offset: .3 }, { opacity: 1, offset: .6 }, { transform: stands, opacity: 1 }], 280, OVER);
  }
}
