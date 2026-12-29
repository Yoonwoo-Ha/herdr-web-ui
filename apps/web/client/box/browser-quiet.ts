/** A part of a picture, in its pixels. */
export interface Spot { x: number; y: number; width: number; height: number }

/** Two neighbours that differ by so much of 255 are the edge of a letter, a line or a picture. */
const EDGE = 20;
/** Of a place where nothing is, so small a share may be edges. */
const MOST_BUSY = .004;
/** From one place that is tried to the next. */
const STEP = 4;

/** Where nothing stands in a picture. */
export class Quiet {
  /** How many edges there are above and left of each point. */
  readonly #edges: Uint32Array;

  constructor(pixels: Uint8ClampedArray, readonly width: number, readonly height: number) {
    const light = (at: number): number => (pixels[at]! * 3 + pixels[at + 1]! * 6 + pixels[at + 2]!) / 10, row = width + 1;
    this.#edges = new Uint32Array(row * (height + 1));
    for (let y = 0; y < height; y++) for (let x = 0, sum = 0; x < width; x++) {
      const at = (y * width + x) * 4, here = light(at);
      if ((x + 1 < width && Math.abs(here - light(at + 4)) > EDGE) || (y + 1 < height && Math.abs(here - light(at + width * 4)) > EDGE)) sum += 1;
      this.#edges[(y + 1) * row + x + 1] = this.#edges[y * row + x + 1]! + sum;
    }
  }

  isEmpty({ x, y, width, height }: Spot): boolean {
    const row = this.width + 1, at = (x: number, y: number): number => this.#edges[y * row + x]!;
    return at(x + width, y + height) - at(x, y + height) - at(x + width, y) + at(x, y) <= width * height * MOST_BUSY;
  }

  /** The empty place of that size that is nearest to `to`, at least `gap` away from it and no farther than `far`; null where there is none. */
  near(to: Spot, { width, height }: { width: number; height: number }, gap: number, far: number): Pick<Spot, "x" | "y"> | null {
    let best: Pick<Spot, "x" | "y"> | null = null, least = far;
    for (let y = gap; y + height + gap <= this.height; y += STEP) for (let x = gap; x + width + gap <= this.width; x += STEP) {
      const across = Math.max(to.x - x - width, x - to.x - to.width, 0), down = Math.max(to.y - y - height, y - to.y - to.height, 0), away = Math.hypot(across, down);
      // beside its middle rather than at an end of a long one
      const cost = away + Math.abs(x + width / 2 - to.x - to.width / 2) / 8;
      if (Math.max(across, down) < gap || cost >= least || !this.isEmpty({ x, y, width, height })) continue;
      least = cost;
      best = { x, y };
    }
    return best;
  }
}
