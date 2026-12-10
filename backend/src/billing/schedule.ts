// Level 3: when an attempt is sent. Every merchant-initiated attempt lands at a random
// second inside the cardholder's local daytime (10:00–20:00 by default), so retries
// never line up into cron-shaped bursts and never go out overnight.

import { billingConfig } from "./config";

export type Rng = () => number; // [0, 1)

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;

interface LocalParts { year: number; month: number; day: number; hour: number; minute: number; second: number; weekday: number }

const WEEKDAYS: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

export function safeTimezone(tz: string | null | undefined): string {
  if (!tz) return billingConfig.defaultTimezone;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return tz;
  } catch {
    return billingConfig.defaultTimezone;
  }
}

export function localParts(date: Date, tz: string): LocalParts {
  const fmt = new Intl.DateTimeFormat("en-US", {
    timeZone: tz, hourCycle: "h23", weekday: "short",
    year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
  });
  const p: Record<string, string> = {};
  for (const part of fmt.formatToParts(date)) p[part.type] = part.value;
  return {
    year: +p.year, month: +p.month, day: +p.day,
    hour: +p.hour, minute: +p.minute, second: +p.second,
    weekday: WEEKDAYS[p.weekday],
  };
}

/** UTC instant for a wall-clock time in `tz` (handles DST by re-checking the offset). */
export function zonedTime(year: number, month: number, day: number, hour: number, minute: number, second: number, tz: string): Date {
  const asUtc = Date.UTC(year, month - 1, day, hour, minute, second);
  let guess = asUtc;
  for (let i = 0; i < 2; i++) {
    const p = localParts(new Date(guess), tz);
    const shown = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
    guess += asUtc - shown;
  }
  return new Date(guess);
}

function addLocalDays(date: Date, days: number, tz: string): LocalParts {
  // Noon avoids DST edges when stepping whole days.
  const p = localParts(date, tz);
  const noon = zonedTime(p.year, p.month, p.day, 12, 0, 0, tz);
  return localParts(new Date(noon.getTime() + days * DAY_MS), tz);
}

/** A uniformly random second inside the daytime window on the local day of `date`. */
export function randomDaytimeOn(date: Date, tz: string, rng: Rng = Math.random): Date {
  const p = localParts(date, tz);
  const start = zonedTime(p.year, p.month, p.day, billingConfig.daytimeStartHour, 0, 0, tz).getTime();
  const end = zonedTime(p.year, p.month, p.day, billingConfig.daytimeEndHour, 0, 0, tz).getTime();
  return new Date(start + Math.floor(rng() * (end - start)));
}

export function isDaytime(date: Date, tz: string): boolean {
  const h = localParts(date, tz).hour;
  return h >= billingConfig.daytimeStartHour && h < billingConfig.daytimeEndHour;
}

/**
 * The earliest sensible daytime moment at or after `target`, plus jitter.
 * Inside the window: target + 0–30 min. Outside: a random time in the next window
 * (spread over the whole window so deferred work doesn't pile up at 10:00).
 */
export function snapToDaytime(target: Date, tz: string, rng: Rng = Math.random): Date {
  if (isDaytime(target, tz)) {
    const jittered = new Date(target.getTime() + Math.floor(rng() * 30 * 60_000));
    if (isDaytime(jittered, tz)) return jittered;
  }
  const p = localParts(target, tz);
  const beforeWindow = p.hour < billingConfig.daytimeStartHour;
  const day = beforeWindow ? p : addLocalDays(target, 1, tz);
  return randomDaytimeOn(zonedTime(day.year, day.month, day.day, 12, 0, 0, tz), tz, rng);
}

/** Random daytime moment `days` local days after `from`. */
export function daytimeAfterDays(from: Date, days: number, tz: string, rng: Rng = Math.random): Date {
  const d = addLocalDays(from, days, tz);
  return randomDaytimeOn(zonedTime(d.year, d.month, d.day, 12, 0, 0, tz), tz, rng);
}

/**
 * Insufficient funds: the next Friday (US payroll), at least one day out.
 * If the decline happened on a Friday, that means the following Friday.
 */
export function nextPaydayRetry(from: Date, tz: string, rng: Rng = Math.random): Date {
  const weekday = localParts(from, tz).weekday;
  let days = (5 - weekday + 7) % 7;
  if (days === 0) days = 7;
  return daytimeAfterDays(from, days, tz, rng);
}

/** Small delay for re-queuing work that hit the rate cap, kept inside daytime. */
export function deferBriefly(now: Date, tz: string, rng: Rng = Math.random): Date {
  return snapToDaytime(new Date(now.getTime() + (5 + rng() * 10) * 60_000), tz, rng);
}

export function randomBetween(min: number, max: number, rng: Rng = Math.random): number {
  return min + rng() * (max - min);
}

export { DAY_MS, HOUR_MS };
