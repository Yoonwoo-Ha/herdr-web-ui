import * as z from "zod/mini";
import type { Limit } from "../wire/v1.ts";

/** Some makers write a number as one, and some as text. */
export const Num = z.nullish(z.union([z.number(), z.string()]));

export function numberOf(value: unknown): number | null {
  const number = typeof value === "string" && value.trim() ? Number(value) : value;
  return typeof number === "number" && Number.isFinite(number) ? number : null;
}

/** A moment in seconds, in milliseconds or as a date, in milliseconds. */
export function momentOf(value: unknown): number | null {
  const number = numberOf(value);
  return number === null ? Date.parse(typeof value === "string" ? value : "") || null : number <= 0 ? null : number < 1e12 ? number * 1000 : number;
}

/** What is used, from 0 to 1. */
export const shareOf = (percent: number): number => Math.min(1, Math.max(0, percent / 100));

const HOUR = 3600;
/** What so many seconds are called. */
export const spanOf = (seconds: number): Limit["windows"][number]["span"] => seconds <= 6 * HOUR ? "session" : seconds <= 36 * HOUR ? "day" : seconds <= 8 * 24 * HOUR ? "week" : "month";
