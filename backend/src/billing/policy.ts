// What happens after a declined attempt. Pure function: easy to test, no I/O.

import { TIER_POLICIES, Tier } from "./config";
import { DeclineCategory, blocksPaymentMethod } from "./declines";
import { DAY_MS, HOUR_MS, Rng, daytimeAfterDays, nextPaydayRetry, randomBetween, snapToDaytime } from "./schedule";

export type NextStep =
  | { action: "retry"; at: Date; countsAsRetry: boolean }
  | { action: "await_payment_method"; reason: string }  // stop retrying this card; outreach keeps going
  | { action: "exhausted"; reason: string }             // no more retries; outreach runs until the deadline
  | { action: "reconcile" };                            // pending: re-check the transaction, don't charge again

export interface PolicyInput {
  category: DeclineCategory;
  tier: Tier;
  /** Issuer-facing dunning retries already made for this invoice (renewal attempt excluded). */
  retriesSoFar: number;
  now: Date;
  deadline: Date;
  timezone: string;
  rng?: Rng;
}

export function nextStep(input: PolicyInput): NextStep {
  const { category, tier, retriesSoFar, now, deadline, timezone } = input;
  const rng = input.rng ?? Math.random;
  const policy = TIER_POLICIES[tier];

  if (category === "approved") throw new Error("nextStep called for an approved attempt");
  if (category === "pending") return { action: "reconcile" };
  if (blocksPaymentMethod(category)) {
    return { action: "await_payment_method", reason: category };
  }

  // A MID/connection failure never reached the issuer: try again soon on the next MID,
  // without spending one of the card's retries.
  if (category === "processor") {
    const at = snapToDaytime(new Date(now.getTime() + randomBetween(4, 12, rng) * HOUR_MS), timezone, rng);
    return at > deadline ? { action: "exhausted", reason: "deadline" } : { action: "retry", at, countsAsRetry: false };
  }

  if (retriesSoFar >= policy.maxRetries) return { action: "exhausted", reason: "max_retries" };

  let at: Date;
  if (category === "insufficient_funds") {
    at = nextPaydayRetry(now, timezone, rng);
  } else if (category === "velocity") {
    // The card hit a velocity limit; give it the longest gap.
    at = daytimeAfterDays(now, policy.maxGapDays, timezone, rng);
  } else {
    const gap = Math.round(randomBetween(policy.minGapDays, policy.maxGapDays, rng));
    at = daytimeAfterDays(now, gap, timezone, rng);
  }

  if (at > deadline) return { action: "exhausted", reason: "deadline" };
  return { action: "retry", at, countsAsRetry: true };
}

export function recoveryDeadline(firstFailure: Date, tier: Tier): Date {
  return new Date(firstFailure.getTime() + TIER_POLICIES[tier].windowDays * DAY_MS);
}
