import { DAY, HOUR, language, MINUTE, t } from "./words.ts";

// Times and shares as they are written: words.ts comes with the first picture of the page, and this with what says them.

/** How long something has lasted: `8m`, `3h`, `2d`; null under a minute. */
export const lasted = (ms: number): string | null =>
  ms < MINUTE ? null : ms < HOUR ? t.minutes(Math.floor(ms / MINUTE)) : ms < DAY ? t.hours(Math.floor(ms / HOUR)) : t.days(Math.floor(ms / DAY));
/** How long ago something was read, which is good for two minutes. */
export const since = (at: number, now: number): string => now - at < 2 * MINUTE ? t.justNow : t.ago(lasted(now - at)!);
/** How long until then, in two steps: `2h 5m`, `3d 4h`. */
export function until(at: number, now: number): string {
  const minutes = Math.ceil((at - now) / MINUTE), hours = Math.floor(minutes / 60);
  return minutes < 60 ? t.minutes(minutes) : hours < 24 ? `${t.hours(hours)} ${t.minutes(minutes % 60)}` : `${t.days(Math.floor(hours / 24))} ${t.hours(hours % 24)}`;
}
/** Under one percent the first place after the point counts: it is not nothing. */
export const percent = (value: number): string => `${value > 0 && value < 1 ? value.toFixed(1) : Math.round(value)}%`;
/** The clock's time today, with the day before that. */
export const clock = (at: number): string => new Intl.DateTimeFormat(language,
  Date.now() - at < DAY / 2 ? { hour: "numeric", minute: "2-digit" } : { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(at);
