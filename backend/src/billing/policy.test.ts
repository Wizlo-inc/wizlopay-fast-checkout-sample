// Run with: npm test   (node:test through tsx)
import { test } from "node:test";
import assert from "node:assert/strict";
import { classify } from "./declines";
import { nextStep, recoveryDeadline } from "./policy";
import { isDaytime, localParts, nextPaydayRetry, snapToDaytime, zonedTime } from "./schedule";
import { pickDunningMid, waterfallOrder } from "./mids";

const TZ = "America/New_York";
const seeded = (seed = 1) => () => {
  seed = (seed * 16807) % 2147483647;
  return (seed - 1) / 2147483646;
};

test("scheme stop-payment signals beat a retriable error_code", () => {
  assert.equal(classify({ status: "authorization_declined", errorCode: "issuer_decline", isoResponseCode: "R1" }).category, "hard");
  assert.equal(classify({ status: "authorization_declined", errorCode: "issuer_decline", merchantAdviceCode: "21" }).category, "hard");
  assert.equal(classify({ status: "authorization_declined", errorCode: "issuer_decline", merchantAdviceCode: "03" }).category, "hard");
});

test("decline categories", () => {
  const c = (errorCode: string, extra = {}) => classify({ status: "authorization_declined", errorCode, ...extra }).category;
  assert.equal(c("insufficient_funds"), "insufficient_funds");
  assert.equal(c("issuer_decline", { isoResponseCode: "51" }), "insufficient_funds");
  assert.equal(c("canceled_payment_method"), "hard");
  assert.equal(c("expired_payment_method"), "hard");
  assert.equal(c("issuer_decline", { isoResponseCode: "43" }), "hard");
  assert.equal(c("suspected_fraud"), "fraud");
  assert.equal(c("issuer_decline", { isoResponseCode: "59" }), "fraud");
  assert.equal(c("issuer_decline", { isoResponseCode: "65" }), "velocity");
  assert.equal(c("requires_buyer_authentication"), "customer_action");
  assert.equal(c("service_network_error"), "processor");
  assert.equal(c("issuer_decline"), "soft");
  assert.equal(c("timeout"), "soft"); // never fail over on a timeout
  assert.equal(classify({ status: "capture_succeeded" }).category, "approved");
  assert.equal(classify({ status: "processing" }).category, "pending");
  assert.equal(classify({ status: "buyer_approval_pending" }).category, "customer_action");
});

test("hard, fraud and customer-action declines stop retries immediately", () => {
  const now = new Date("2026-12-08T15:00:00Z");
  for (const category of ["hard", "fraud", "customer_action"] as const) {
    const step = nextStep({ category, tier: "monthly", retriesSoFar: 0, now, deadline: recoveryDeadline(now, "monthly"), timezone: TZ });
    assert.equal(step.action, "await_payment_method");
  }
});

test("insufficient funds retries on the next Friday, in local daytime", () => {
  for (const iso of ["2026-12-07T15:00:00Z", "2026-12-10T23:00:00Z", "2026-12-11T15:00:00Z"]) { // Mon, Thu evening, Fri
    const now = new Date(iso);
    const at = nextPaydayRetry(now, TZ, seeded());
    assert.equal(localParts(at, TZ).weekday, 5, `${iso} → ${at.toISOString()}`);
    assert.ok(at.getTime() - now.getTime() > 12 * 3600_000, "at least half a day away");
    assert.ok(isDaytime(at, TZ));
  }
});

test("soft declines are spaced by the tier's gap and capped", () => {
  const now = new Date("2026-12-08T15:00:00Z");
  const deadline = recoveryDeadline(now, "monthly");
  for (let s = 1; s < 50; s++) {
    const step = nextStep({ category: "soft", tier: "monthly", retriesSoFar: 1, now, deadline, timezone: TZ, rng: seeded(s) });
    assert.equal(step.action, "retry");
    if (step.action !== "retry") return;
    const days = (step.at.getTime() - now.getTime()) / 86_400_000;
    assert.ok(days > 2.4 && days < 5.6, `gap ${days}`);
    assert.ok(isDaytime(step.at, TZ));
  }
  const capped = nextStep({ category: "soft", tier: "monthly", retriesSoFar: 4, now, deadline, timezone: TZ });
  assert.equal(capped.action, "exhausted");
});

test("no retry is scheduled past the recovery window", () => {
  const now = new Date("2026-12-08T15:00:00Z");
  const step = nextStep({ category: "soft", tier: "monthly", retriesSoFar: 1, now, deadline: new Date(now.getTime() + 86_400_000), timezone: TZ });
  assert.equal(step.action, "exhausted");
});

test("processor failures retry soon without spending a card retry", () => {
  const now = new Date("2026-12-08T15:00:00Z");
  const step = nextStep({ category: "processor", tier: "monthly", retriesSoFar: 4, now, deadline: recoveryDeadline(now, "monthly"), timezone: TZ });
  assert.equal(step.action, "retry");
  if (step.action === "retry") assert.equal(step.countsAsRetry, false);
});

test("overnight targets move into the daytime window with spread, not to 10:00 sharp", () => {
  const night = zonedTime(2026, 12, 8, 3, 0, 0, TZ);
  const times = new Set<number>();
  for (let s = 1; s < 30; s++) {
    const at = snapToDaytime(night, TZ, seeded(s));
    assert.ok(isDaytime(at, TZ));
    assert.equal(localParts(at, TZ).day, 8);
    times.add(at.getTime());
  }
  assert.ok(times.size > 25, "jittered");
  const late = zonedTime(2026, 12, 8, 21, 30, 0, TZ);
  assert.equal(localParts(snapToDaytime(late, TZ, seeded()), TZ).day, 9);
});

test("daytime survives DST changes", () => {
  const springForward = zonedTime(2026, 3, 8, 12, 0, 0, TZ);
  assert.equal(localParts(springForward, TZ).hour, 12);
  const fallBack = zonedTime(2026, 11, 1, 12, 0, 0, TZ);
  assert.equal(localParts(fallBack, TZ).hour, 12);
});

test("MID waterfall skips paused MIDs; dunning uses one rotating MID", () => {
  const mids = ["mid1", "mid2", "mid3"];
  assert.deepEqual(waterfallOrder(mids, new Set(["mid1"])), ["mid2", "mid3"]);
  const used = [1, 2, 3, 4].map((n) => pickDunningMid(mids, new Set(), "invoice-a", n));
  assert.equal(new Set(used).size, 3, `rotates: ${used}`);
  assert.notEqual(used[0], used[1]);
  assert.equal(pickDunningMid(mids, new Set(["mid1", "mid2", "mid3"]), "invoice-a", 1), undefined);
  assert.equal(pickDunningMid([], new Set(), "invoice-a", 1), null); // no MIDs configured → gr4vy Flow routes
});
