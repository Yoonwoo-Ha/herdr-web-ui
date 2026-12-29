import { crc32, deflateSync } from "node:zlib";
import type { Plugin } from "vite";

/**
 * The ring that says that an agent works: a faint circle with a bright quarter that goes round (.turns in style.css). There
 * may be a hundred of them for hours, and an animation gives each a layer of its own, which makes a frame of a chat that is
 * scrolled three times as long; a timer has the page do more at rest than anything else on it. So it is a moving picture:
 * the browser shows its next step by itself, the same one in all of them, and none in a page that is out of sight. As a
 * mask it could take any colour, but that costs WebKit twice as much, so the build draws one for each theme, and own-theme.ts
 * puts the colour of one that somebody brought along into its palette, the first chunk behind the head.
 */
const STEPS = 8, TURN_S = .9;
/** Four times its 11px, which stays sharp on every screen: a circle through the middle of its line, half of that line, and how much of it is seen where it is faint. */
const SIZE = 44, RADIUS = 18, HALF = 4, FAINT = .27;
/** So many points of each pixel are looked at, in a row and in a column; and so many shades there are. */
const POINTS = 8, SHADES = 16;

const numbers = (size: 2 | 4, ...values: number[]): Buffer => { const out = Buffer.alloc(size * values.length); for (const [i, value] of values.entries()) out.writeUIntBE(value, i * size, size); return out; };
function chunk(name: string, ...data: Uint8Array[]): Buffer {
  const body = Buffer.concat([Buffer.from(name), ...data]);
  return Buffer.concat([numbers(4, body.length - 4), body, numbers(4, crc32(body))]);
}

/** How much is seen of the ring in a pixel, once it has turned so far. */
function shade(column: number, row: number, turned: number): number {
  let sum = 0;
  for (let i = 0; i < POINTS ** 2; i += 1) {
    const x = column + (i % POINTS + .5) / POINTS - SIZE / 2, y = row + (Math.floor(i / POINTS) + .5) / POINTS - SIZE / 2;
    if (Math.abs(Math.hypot(x, y) - RADIUS) > HALF) continue;
    const from = Math.abs(Math.atan2(x, -y) - turned) % (2 * Math.PI);
    sum += Math.min(from, 2 * Math.PI - from) <= Math.PI / 4 ? 1 : FAINT;
  }
  return Math.round(sum / POINTS ** 2 * (SHADES - 1));
}

/** One step: of each row the byte that says that it stands there as it is, and then two pixels in each. */
const drawn = (size: number, of: (column: number, row: number) => number): Buffer => deflateSync(Buffer.concat(Array.from({ length: size }, (_, row) =>
  Buffer.from([0, ...Array.from({ length: size / 2 }, (_, i) => of(2 * i, row) * 16 + of(2 * i + 1, row))]))), { level: 9 });

/** An animated PNG as wide as it is high, for how long each of its steps is seen, and the shades of its pixels. */
function moving(size: number, steps: readonly { s: number; of: (column: number, row: number) => number }[]): (colour: string) => Buffer {
  let all: Buffer[] | undefined;
  return (colour) => {
    all ??= steps.flatMap(({ s, of }, step) => [
      chunk("fcTL", numbers(4, Math.max(0, 2 * step - 1), size, size, 0, 0), numbers(2, Math.round(s * 10_000), 10_000), Buffer.from([0, 0])),
      step === 0 ? chunk("IDAT", drawn(size, of)) : chunk("fdAT", numbers(4, 2 * step), drawn(size, of)),
    ]);
    return Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", numbers(4, size, size), Buffer.from([4, 3, 0, 0, 0])),
      chunk("PLTE", Buffer.from(colour.slice(1).repeat(SHADES), "hex")), chunk("tRNS", Buffer.from(Array.from({ length: SHADES }, (_, i) => i * 255 / (SHADES - 1)))),
      chunk("acTL", numbers(4, steps.length, 0)), ...all, chunk("IEND"),
    ]);
  };
}
/** The ring, all of whose shades are of this colour (`#rrggbb`). */
export const ringOf = moving(SIZE, Array.from({ length: STEPS }, (_, step) => ({ s: TURN_S / STEPS, of: (column, row) => shade(column, row, 2 * Math.PI * step / STEPS) })));

/**
 * The point of "Earlier Ovis" (.breathes), 8px and four times as large here, with the time and the strength it has in today's screens
 * (`sidebar-breathe` in StatusMark.css there): two seconds, of which it is full and then `LOW` for 0.8 each, with six steps from one to the other.
 */
export const LOW = .68;
const POINT = 32, FADE = 6, FADE_S = .2, STAYS_S = .8;
const point = (strength: number) => (column: number, row: number): number => {
  let sum = 0;
  for (let i = 0; i < POINTS ** 2; i += 1) if (Math.hypot(column + (i % POINTS + .5) / POINTS - POINT / 2, row + (Math.floor(i / POINTS) + .5) / POINTS - POINT / 2) <= POINT / 2) sum += 1;
  return Math.round(sum / POINTS ** 2 * strength * (SHADES - 1));
};
export const breathOf = moving(POINT, Array.from({ length: 2 * FADE }, (_, step) => {
  const faded = step % FADE / FADE;
  // each half begins with where it stays, which the first step of the way to the other looks like too
  return { s: (step % FADE === 0 ? STAYS_S : 0) + FADE_S / FADE, of: point(step < FADE ? 1 - faded * (1 - LOW) : LOW + faded * (1 - LOW)) };
}));

const PICTURES = { working: ["ring", ringOf], behind: ["breath", breathOf] } as const;
/** Every theme that says what colour has an agent at work gets the ring in it, and the point in that of what goes on behind. It stands after Tailwind, which puts the styles together. */
export const turning: Plugin = {
  name: "next-turning-ring", enforce: "pre",
  transform: { filter: { id: /\.css(?:$|\?)/, code: /--working:\s*#/ }, handler: (code) => ({ code: code.replace(/--(working|behind):\s*(#[0-9a-f]{6})(?=\s*[;}])/g, (own, name: keyof typeof PICTURES, colour: string) => `${own}; --${PICTURES[name][0]}: url("data:image/png;base64,${PICTURES[name][1](colour).toString("base64")}")`), map: null }) },
};
