/**
 * Keeps this PC awake while an agent works there or somebody uses Ovis on a device, and lets go of it a minute after: a PC
 * that falls asleep in the middle of that is gone for every phone and browser. On battery only where somebody chose that too,
 * and never below 20 percent.
 *
 * Adapted from GOAT 2 (`goat-si/goat`, MIT), crates/goat2-host-kit/src/keep_awake.rs: the minute of grace, the pauses between
 * two tries that grow, that a system which refuses is not asked again until the next time, and the 20 percent. There a lease
 * of a device that looks counts like an agent that works; here the word of a page that somebody uses it is that lease.
 */
import type { AwakeHold } from "../../platform/awake-hold.ts";
import { type PowerSource, UNKNOWN_POWER } from "../../platform/power-source.ts";
import { awakeOf, type SharedPreferences } from "../../../../packages/protocol/preferences.ts";
import type { ServerMessage, SessionSnapshot } from "../../../../packages/protocol/protocol.ts";
import type { Awake } from "../../../../packages/wire/v1.ts";
import { agentsAtWork } from "./agents-at-work.ts";

/** An agent may go on at once, and nobody is to lose the PC between two turns. */
export const GRACE_MS = 60_000;
/** So often it is looked at whether a cable came or went, and how full the battery is. */
export const POWER_MS = 30_000;
/** So long after the hold ended by itself it is taken again, and each time twice as long after that. */
export const AGAIN_MS = 5_000, MOST_AGAIN_MS = 600_000;
export const LOW_PERCENT = 20;
/** A timer of a longer time would come at once. */
const LONGEST_MS = 2 ** 31 - 1;

export interface AwakeChoice { on: boolean; onBattery: boolean }
export interface AwakeClock { now(): number; /** Calls `act` once after so long, unless what it answers is called before. */ after(ms: number, act: () => void): () => void }
const CLOCK: AwakeClock = { now: Date.now, after(ms, act) { const timer = setTimeout(act, ms); timer.unref(); return () => clearTimeout(timer); } };

export class KeepAwake {
  #choice: AwakeChoice = { on: false, onBattery: false };
  #working = 0;
  /** When the last agent stopped, and until when somebody uses Ovis on a device. */
  #worked = -Infinity;
  #used = -Infinity;
  #hold: AwakeHold | undefined;
  #refused = false;
  /** It was written into the log, once: it is so each time on such a PC. */
  #isLogged = false;
  #again = { at: -Infinity, wait: AGAIN_MS };
  #is: Awake["is"] = "off";
  #next: (() => void) | undefined;
  /** One look at a time, and one more where something changed since it began. */
  #looking: Promise<void> | undefined;
  #more = false;
  #stopped = false;

  constructor(private readonly take: () => Promise<AwakeHold>, private readonly power: () => Promise<PowerSource>, private readonly clock: AwakeClock = CLOCK) {}

  choose(choice: AwakeChoice): void {
    if (choice.on === this.#choice.on && choice.onBattery === this.#choice.onBattery) return;
    this.#choice = { ...choice };
    this.#look();
  }

  /** So many agents of this PC are at work. */
  works(panes: number): void {
    if (panes === this.#working) return;
    if (panes === 0) this.#worked = this.clock.now();
    this.#working = panes;
    this.#look();
  }

  /** Somebody uses Ovis on a device, `until` then if nothing more is heard: later than was told before, or sooner, as they left it. */
  used(until: number): void {
    const before = this.#until();
    this.#used = until;
    const after = this.#until();
    // what holds it already looks at the time again before a later end
    if (after < before || (after > before && before <= this.clock.now())) this.#look();
  }

  /** As it is once what changed before this was acted on. */
  async status(): Promise<Awake> {
    await this.#looking;
    return { battery: (await this.#source()).battery, is: this.#is, working: this.#working };
  }

  stop(): void {
    this.#stopped = true;
    this.#next?.();
    this.#letGo();
    this.#is = "off";
  }

  /** So long it is wanted. */
  #until = (): number => this.#working > 0 ? Infinity : Math.max(this.#worked, this.#used) + GRACE_MS;
  #source = (): Promise<PowerSource> => this.power().catch(() => UNKNOWN_POWER);

  #letGo(): void {
    const hold = this.#hold;
    this.#hold = undefined;
    this.#refused = false;
    this.#again = { at: -Infinity, wait: AGAIN_MS };
    hold?.release();
  }

  #look(): void {
    if (this.#stopped) return;
    this.#more = true;
    this.#looking ??= (async () => {
      // over in the same moment as the last look: what changes a moment later begins another one
      try { while (this.#more && !this.#stopped) {
        this.#more = false;
        this.#next?.();
        this.#next = undefined;
        await this.#see().catch((error: unknown) => { console.warn(`keep awake: ${error instanceof Error ? error.message : String(error)}`); });
      } } finally { this.#looking = undefined; }
    })();
  }

  async #see(): Promise<void> {
    const wanted = this.#choice.on && this.clock.now() < this.#until(), source = wanted ? await this.#source() : UNKNOWN_POWER;
    if (this.#stopped) return;
    // a battery that does not say how full it is may be used as somebody chose
    const isLow = source.onBattery === true && (!this.#choice.onBattery || (source.percent ?? 100) < LOW_PERCENT);
    if (!wanted || isLow) this.#letGo();
    else if (!this.#hold && !this.#refused && this.clock.now() >= this.#again.at) await this.#takes();
    if (this.#stopped) return this.#letGo();
    this.#is = !this.#choice.on ? "off" : !wanted ? "rests" : isLow ? "battery" : this.#refused ? "refused" : this.#hold ? "holds" : "rests";
    if (!wanted) return;
    const now = this.clock.now(), waits = !isLow && !this.#hold && !this.#refused;
    const next = Math.min(this.#until() - now, source.battery || source.onBattery === null ? POWER_MS : Infinity, waits ? this.#again.at - now : Infinity);
    if (next < Infinity) this.#next = this.clock.after(Math.min(LONGEST_MS, Math.max(0, next)), () => this.#look());
  }

  async #takes(): Promise<void> {
    let hold: AwakeHold;
    try { hold = await this.take(); } catch (error) {
      console.warn(`keep awake: ${error instanceof Error ? error.message : String(error)}`);
      return this.#tryLater();
    }
    this.#hold = hold;
    void hold.ended.then(({ refused }) => {
      // it was let go of, or another one took its place
      if (this.#hold !== hold) return;
      this.#hold = undefined;
      this.#refused = refused;
      if (!refused) this.#tryLater();
      else if (!this.#isLogged) { this.#isLogged = true; console.log("keep awake: this PC's system does not let Ovis hold off sleep"); }
      this.#look();
    });
  }

  #tryLater(): void {
    const { wait } = this.#again;
    this.#again = { at: this.clock.now() + wait, wait: Math.min(wait * 2, MOST_AGAIN_MS) };
  }
}

interface Told {
  subscribe(listener: (preferences: SharedPreferences) => void): unknown;
  get(): SharedPreferences;
}
interface Hub {
  onTold(hear: (message: ServerMessage) => void): void;
  passiveSnapshot(): Promise<Pick<SessionSnapshot, "panes">>;
}

/** Does that for this server, as the settings of its PC have it and with what its status hub tells. */
export function keepsAwake({ take, power }: { take: () => Promise<AwakeHold>; power: () => Promise<PowerSource> }, settings: Told, hub: Hub): Pick<KeepAwake, "used" | "status" | "stop"> {
  const awake = new KeepAwake(take, power), agents = agentsAtWork(() => hub.passiveSnapshot(), (count) => awake.works(count));
  awake.choose(awakeOf(settings.get().settings));
  settings.subscribe((now) => awake.choose(awakeOf(now.settings)));
  hub.onTold((message) => agents.hear(message));
  void agents.look();
  return { used: (until) => awake.used(until), status: () => awake.status(), stop() { agents.stop(); awake.stop(); } };
}
