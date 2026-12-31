import { commit, run } from "./kept.ts";
import { settings } from "./settings.ts";

type Kind = "question" | "done";

/** The old client's two notes: up where somebody is asked, down where work ended. */
const NOTES = { question: [660, 880], done: [880, 660] } as const, GAP_S = .16, LENGTH_S = .3;
/** So long a window waits for what the others say of the same thing. The store answers at once, but for a PC that has very much to do. */
const TURN_MS = 1_000, STORE_MS = 5_000;
/** So long it is known that something was told. In the background a window may hear of it a minute late; and what does not say when it was may be another one by then. */
const KEPT_MS = 3_600_000, SOON_MS = 60_000;

let audio: AudioContext | undefined;
/** Until when it sounds, and whether that asks something. */
let ends = 0, asks = false;
/** By what is told, the numbers that the windows named for it: they go in that order where their store does not answer. Below them all is one where it sounded or somebody looks at it. */
const named = new Map<string, number[]>(), DONE = -1;
const windows = "BroadcastChannel" in window ? new BroadcastChannel("ovis-next-sound") : null;
const hear = ([key, number]: readonly [string, number]): void => {
  if (!named.has(key)) setTimeout(() => named.delete(key), SOON_MS);
  named.set(key, [...named.get(key) ?? [], number]);
};
if (windows) windows.onmessage = ({ data }: MessageEvent<[string, number]>) => { hear(data); };
/** Whether another window took this before, as the store they share knows, and undefined where that does not answer: what one says to the other comes too late where a PC has much to do, and the browser's locks are only for a page with https. */
async function isTaken(key: string, forMs: number): Promise<boolean | undefined> {
  let taken: boolean | undefined;
  const asked = run("readwrite", (all) => {
    const before: IDBRequest<[key: string, until: number][] | undefined> = all.get("sounded");
    before.onsuccess = () => {
      const now = Date.now(), still = before.result?.filter(([, until]) => until > now) ?? [];
      taken = still.some(([one]) => one === key);
      if (!taken) all.put([...still, [key, now + forMs]], "sounded");
      commit(all);
    };
    return before;
  });
  // where it does not answer the others were heard at least
  await Promise.race([asked.catch((error: unknown) => { console.warn(error); }), new Promise((go) => { setTimeout(go, STORE_MS); })]);
  return taken;
}

/** A page may sound only after a press on it, which an iPhone's call or another app undoes. */
const wake = (): AudioContext | undefined => {
  if (!("AudioContext" in window)) return undefined;
  if (!audio || audio.state === "closed") audio = new AudioContext();
  if (audio.state !== "running") void audio.resume().catch(() => {});
  return audio;
};
if ("AudioContext" in window) for (const kind of ["pointerdown", "pointerup", "keydown"]) window.addEventListener(kind, () => { if (settings.sound) wake(); }, { capture: true, passive: true });

/** Plays one chime right away when somebody turns sounds on. */
export function previewSound(): void {
  const ctx = wake();
  if (ctx) void ctx.resume().then(() => { if (settings.sound) play(ctx, "question"); }, () => {});
}

/** Sounds for what `key` names, in one of the windows that are open; in none where somebody `looks` at it. `dated`: the key says when it was. */
export function sound(kind: Kind, key: string, looks: boolean, dated: boolean): void {
  if (!settings.sound || (!looks && audio?.state !== "running")) return;
  const say = (number: number): void => { hear([key, number]); windows?.postMessage([key, number]); };
  const mine = looks ? DONE : Math.random(), take = (): Promise<boolean | undefined> => isTaken(key, dated ? KEPT_MS : SOON_MS);
  say(mine);
  if (looks) { void take(); return; }
  const isOver = (): boolean => named.get(key)?.includes(DONE) === true || audio?.state !== "running", turn = async (): Promise<void> => {
    if (isOver()) return;
    // whichever takes it sounds: one with a lesser number may be closed by now, or its sound be taken from it
    const taken = await take(), before = named.get(key)?.filter((number) => number < mine).length ?? 0;
    // then only their own word can say that one of those has sounded, and it may be long on its way
    if (taken === undefined && before > 0) await new Promise((go) => { setTimeout(go, before * STORE_MS); });
    // another one may have said so meanwhile
    if (taken || isOver()) return;
    say(DONE);
    play(audio!, kind);
  };
  setTimeout(() => void turn(), windows ? TURN_MS : 0);
}

/** Of several at once one is heard, but a question also after work that ended. */
function play(audio: AudioContext, kind: Kind): void {
  const now = audio.currentTime, busy = ends > now;
  if (busy && (kind === "done" || asks)) return;
  const start = busy ? ends : now;
  NOTES[kind].forEach((frequency, i) => {
    const tone = audio.createOscillator(), loud = audio.createGain(), at = start + i * GAP_S;
    tone.frequency.value = frequency;
    // from near silence and back: a note that begins or ends at once clicks
    loud.gain.setValueAtTime(.0001, at);
    loud.gain.exponentialRampToValueAtTime(.25, at + .015);
    loud.gain.exponentialRampToValueAtTime(.0001, at + LENGTH_S);
    tone.connect(loud).connect(audio.destination);
    tone.start(at);
    tone.stop(at + LENGTH_S);
  });
  [ends, asks] = [start + GAP_S + LENGTH_S, kind === "question"];
}
