/** One metric's samples reduced to what a result file keeps. */
export interface Summary {
  readonly n: number;
  readonly median: number;
  readonly p95: number;
  readonly min: number;
  readonly max: number;
  /** median absolute deviation: how far a typical sample sits from the median */
  readonly mad: number;
}

/** To two decimals: finer than any metric here is repeatable. */
export const round = (value: number): number => Math.round(value * 100) / 100;

function sorted(values: readonly number[]): number[] {
  return [...values].sort((a, b) => a - b);
}

/** The middle sample, or the mean of the two middle ones. Throws on no samples: an empty metric has no median. */
export function median(values: readonly number[]): number {
  const order = sorted(values);
  if (order.length === 0) throw new Error("median of no samples");
  const middle = Math.floor(order.length / 2);
  return order.length % 2 === 1 ? order[middle]! : (order[middle - 1]! + order[middle]!) / 2;
}

/** The nearest-rank percentile: the smallest sample with at least `percent` of the samples at or below it. */
export function percentile(values: readonly number[], percent: number): number {
  const order = sorted(values);
  if (order.length === 0) throw new Error("percentile of no samples");
  const rank = Math.min(order.length, Math.max(1, Math.ceil((percent / 100) * order.length)));
  return order[rank - 1]!;
}

export function summarize(values: readonly number[]): Summary {
  const middle = median(values);
  const order = sorted(values);
  return {
    n: order.length,
    median: round(middle),
    p95: round(percentile(order, 95)),
    min: round(order[0]!),
    max: round(order[order.length - 1]!),
    mad: round(median(order.map((value) => Math.abs(value - middle)))),
  };
}

/** A count, a share or one reading: a metric that has one value per run and no distribution inside it. */
export function single(value: number): Summary {
  return summarize([value]);
}

/**
 * How far apart repeated runs landed: the range of their medians as a percentage of the middle one. Zero medians (a
 * count that must stay at zero) spread by their absolute range instead, which the caller reads through `absolute`.
 */
export function spread(medians: readonly number[]): { readonly percent: number | null; readonly absolute: number } {
  const order = sorted(medians);
  const absolute = round(order[order.length - 1]! - order[0]!);
  const middle = median(order);
  return { percent: middle === 0 ? null : round((100 * absolute) / Math.abs(middle)), absolute };
}
