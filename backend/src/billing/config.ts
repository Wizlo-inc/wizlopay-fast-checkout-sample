// Dunning engine settings. Defaults follow "Dunning Strategy Best Practices"
// (Wizlo, v3); every number can be overridden from .env.

export type Tier = "monthly" | "annual" | "high_value";

export interface TierPolicy {
  /** Days from the first failed renewal until the invoice is written off. */
  windowDays: number;
  /** Spacing between soft-decline retries, in days. */
  minGapDays: number;
  maxGapDays: number;
  /** Most issuer-facing dunning retries (the renewal attempt itself is not counted). */
  maxRetries: number;
}

// Level 1 table: monthly 14–21 days every 3–5 days, annual 30 days every 4–7 days,
// high value 30–45 days. Retry caps stop well before the long tail of the waterfall
// (attempts 3+ recover ~1% or less but still count against issuer approval rates).
export const TIER_POLICIES: Record<Tier, TierPolicy> = {
  monthly:    { windowDays: 21, minGapDays: 3, maxGapDays: 5, maxRetries: 4 },
  annual:     { windowDays: 30, minGapDays: 4, maxGapDays: 7, maxRetries: 5 },
  high_value: { windowDays: 45, minGapDays: 4, maxGapDays: 7, maxRetries: 6 },
};

function num(name: string, fallback: number): number {
  const v = process.env[name];
  const n = v === undefined || v === "" ? NaN : Number(v);
  return Number.isFinite(n) ? n : fallback;
}

export const billingConfig = {
  get enabled() { return process.env.BILLING_ENGINE_ENABLED !== "false"; },
  /** How often the engine wakes up. Attempts are spread out by their own jittered times. */
  get tickSeconds() { return num("BILLING_TICK_SECONDS", 60); },
  /** Renewals at or above this amount (cents) use the high-value policy. */
  get highValueCents() { return num("BILLING_HIGH_VALUE_CENTS", 20000); },
  /** Cardholder-local daytime window for merchant-initiated attempts. */
  get daytimeStartHour() { return num("BILLING_DAYTIME_START_HOUR", 10); },
  get daytimeEndHour() { return num("BILLING_DAYTIME_END_HOUR", 20); },
  get defaultTimezone() { return process.env.BILLING_DEFAULT_TIMEZONE || "America/New_York"; },
  /** Hard cap on merchant-initiated attempts in any 5-minute window (monitoring target: never above 12). */
  get maxAttemptsPer5Min() { return num("BILLING_MAX_ATTEMPTS_PER_5MIN", 12); },
  /** Pause between submissions inside one tick, so a tick never arrives as a burst. */
  get submitSpacingMinMs() { return num("BILLING_SUBMIT_SPACING_MIN_MS", 1500); },
  get submitSpacingMaxMs() { return num("BILLING_SUBMIT_SPACING_MAX_MS", 6000); },
  /** Circuit breaker: more than `threshold` fraud/velocity responses on one MID within `windowMinutes` pauses it. */
  get breakerThreshold() { return num("BILLING_BREAKER_THRESHOLD", 5); },
  get breakerWindowMinutes() { return num("BILLING_BREAKER_WINDOW_MINUTES", 60); },
  get breakerPauseHours() { return num("BILLING_BREAKER_PAUSE_HOURS", 6); },
  /** gr4vy payment service IDs that act as MIDs, in waterfall order. Empty = let gr4vy Flow route. */
  get mids(): string[] {
    return (process.env.BILLING_MIDS ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  },
  get isSandbox() { return (process.env.GR4VY_ENVIRONMENT ?? "sandbox") === "sandbox"; },
};

export function tierFor(planTier: Tier, amountCents: number): Tier {
  return amountCents >= billingConfig.highValueCents ? "high_value" : planTier;
}
