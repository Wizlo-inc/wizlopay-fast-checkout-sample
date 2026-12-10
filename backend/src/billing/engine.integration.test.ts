// Engine integration tests: real engine, real PostgreSQL, stubbed gr4vy call.
//
//   createdb wizlopay_billing_test && psql wizlopay_billing_test -f ../schema.sql
//   TEST_DATABASE_URL=postgresql://localhost/wizlopay_billing_test npm test
//
// Skipped when TEST_DATABASE_URL is not set. Never point it at a database the dev server uses:
// the tests truncate the billing tables.

import { test, beforeEach, after } from "node:test";
import assert from "node:assert/strict";

const TEST_DB = process.env.TEST_DATABASE_URL;
if (TEST_DB) {
  process.env.DATABASE_URL = TEST_DB;
  process.env.BILLING_MIDS = "mid-a,mid-b,mid-c";
  process.env.BILLING_SUBMIT_SPACING_MIN_MS = "0";
  process.env.BILLING_SUBMIT_SPACING_MAX_MS = "0";
  process.env.BILLING_MAX_ATTEMPTS_PER_5MIN = "1000";
  process.env.GR4VY_ENVIRONMENT = "sandbox";
  delete process.env.GR4VY_PRIVATE_KEY; // nothing may reach gr4vy except through the stub
}

import pool from "../db";
import { tick } from "./engine";
import { setTransactionCreatorForTests } from "./charge";
import { adoptPaymentMethod } from "./subscriptions";
import { billingMetrics } from "./metrics";
import { isDaytime, localParts } from "./schedule";

const opts = { skip: !TEST_DB && "TEST_DATABASE_URL not set" };

// ── Stub gateway: the card (gr4vy payment method id) decides the outcome ──
const calls: any[] = [];
const OUTCOMES: Record<string, any> = {
  "pm-ok":    { status: "capture_succeeded" },
  "pm-if":    { status: "authorization_declined", errorCode: "insufficient_funds", isoResponseCode: "51" },
  "pm-lost":  { status: "authorization_declined", errorCode: "canceled_payment_method", isoResponseCode: "41" },
  "pm-soft":  { status: "authorization_declined", errorCode: "issuer_decline", isoResponseCode: "05" },
  "pm-fraud": { status: "authorization_declined", errorCode: "suspected_fraud", isoResponseCode: "59" },
  "pm-stop":  { status: "authorization_declined", errorCode: "issuer_decline", merchantAdviceCode: "21" },
};
setTransactionCreatorForTests(async (body) => {
  calls.push(body);
  const pm = body.paymentMethod.id as string;
  if (pm === "pm-down-a" && body.paymentServiceId === "mid-a") {
    return { id: `tx-${calls.length}`, status: "authorization_failed", errorCode: "service_network_error" };
  }
  const outcome = pm === "pm-down-a" ? OUTCOMES["pm-ok"] : OUTCOMES[pm];
  return { id: `tx-${calls.length}`, ...outcome, paymentService: { id: body.paymentServiceId } };
});

// A timezone where it is comfortably daytime right now, so attempts aren't deferred.
const TZ = ["America/New_York", "Pacific/Honolulu", "Europe/London", "Asia/Kolkata", "Asia/Tokyo", "Australia/Sydney", "America/Los_Angeles"]
  .find((tz) => isDaytime(new Date(), tz) && isDaytime(new Date(Date.now() + 2 * 3600_000), tz)) ?? "UTC";

async function createSub(gr4vyPmId: string, { mobile = "+15550100", amount = 1999, tier = "monthly", interval = "month", recurring = false } = {}) {
  const buyer = `${gr4vyPmId}-${Math.random().toString(36).slice(2)}@test`;
  const { rows: [pm] } = await pool.query(
    `INSERT INTO billing_payment_methods (buyer_external_id, gr4vy_payment_method_id, label, recurring_established)
     VALUES ($1, $2, $3, $4) RETURNING id`, [buyer, gr4vyPmId, gr4vyPmId, recurring]);
  const { rows: [sub] } = await pool.query(
    `INSERT INTO subscriptions (buyer_external_id, email, mobile, timezone, plan_id, plan_name, billing_interval, tier,
       amount, currency, payment_method_id, current_period_start, current_period_end)
     VALUES ($1, $1, $2, $3, 'plan', 'Test Plan', $4, $5, $6, 'USD', $7, NOW() - INTERVAL '1 month', NOW() - INTERVAL '1 minute')
     RETURNING *`, [buyer, mobile, TZ, interval, tier, amount, pm.id]);
  return sub;
}

/** Make every pending retry due now (stands in for waiting days). */
async function dueNow(subId?: string) {
  await pool.query(
    `UPDATE invoices SET next_attempt_at = NOW() - INTERVAL '1 second'
     WHERE status = 'open' AND next_attempt_at IS NOT NULL ${subId ? "AND subscription_id = $1" : ""}`, subId ? [subId] : []);
}

async function renewAndCharge() {
  await tick();   // opens renewal invoices (first attempt is jittered 0–30 min ahead)
  await dueNow();
  await tick();   // sends the renewal attempt
}

const invoiceOf = async (subId: string) => (await pool.query(`SELECT * FROM invoices WHERE subscription_id = $1`, [subId])).rows[0];
const attemptsOf = async (subId: string) =>
  (await pool.query(`SELECT * FROM payment_attempts WHERE subscription_id = $1 ORDER BY created_at`, [subId])).rows;

beforeEach(async () => {
  if (!TEST_DB) return;
  calls.length = 0;
  process.env.BILLING_MAX_ATTEMPTS_PER_5MIN = "1000";
  await pool.query(`TRUNCATE outreach_messages, payment_attempts, invoices, subscriptions, billing_payment_methods,
                    mid_circuit_breakers, billing_runs CASCADE`);
});

after(async () => { if (TEST_DB) await pool.end(); });

test("approved renewal pays the invoice and flags the MIT correctly", opts, async () => {
  const sub = await createSub("pm-ok", { recurring: true });
  const fresh = await createSub("pm-ok");
  await renewAndCharge();

  assert.equal((await invoiceOf(sub.id)).status, "paid");
  const [a] = await attemptsOf(sub.id);
  assert.equal(a.kind, "initial_mit");
  const body = calls.find((c) => c.metadata.subscription_id === sub.id);
  assert.equal(body.merchantInitiated, true);
  assert.equal(body.isSubsequentPayment, true);
  assert.equal(body.paymentSource, "recurring");
  const bodyFresh = calls.find((c) => c.metadata.subscription_id === fresh.id);
  assert.equal(bodyFresh.paymentSource, "card_on_file", "no recurring series yet → card_on_file");
  assert.equal(body.paymentServiceId, "mid-a", "renewal starts at the top of the waterfall");
});

test("insufficient funds: retry next Friday in local daytime; outreach scheduled on its own clock", opts, async () => {
  const sub = await createSub("pm-if");
  await renewAndCharge();
  const inv = await invoiceOf(sub.id);
  assert.equal(inv.dunning_state, "retrying");
  assert.equal(inv.last_decline, "insufficient_funds");
  assert.equal(localParts(inv.next_attempt_at, TZ).weekday, 5, "Friday");
  assert.ok(isDaytime(inv.next_attempt_at, TZ));
  const days = (inv.recovery_deadline - inv.created_at) / 86_400_000;
  assert.ok(days > 20.9 && days < 21.1, `monthly window is 21 days (${days})`);

  const { rows: sub2 } = await pool.query(`SELECT status FROM subscriptions WHERE id = $1`, [sub.id]);
  assert.equal(sub2[0].status, "past_due");
  const { rows: msgs } = await pool.query(`SELECT step, channel FROM outreach_messages WHERE invoice_id = $1`, [inv.id]);
  const steps = msgs.map((m) => `${m.step}/${m.channel}`);
  for (const s of ["day_0/email", "day_0/in_app", "day_1/sms", "day_7/email", "final_notice/email"]) assert.ok(steps.includes(s), s);
});

test("hard decline: card blocked, never retried, outreach keeps going", opts, async () => {
  const sub = await createSub("pm-lost");
  await renewAndCharge();
  const inv = await invoiceOf(sub.id);
  assert.equal(inv.dunning_state, "awaiting_payment_method");
  assert.equal(inv.next_attempt_at, null);
  const { rows: [pm] } = await pool.query(`SELECT status FROM billing_payment_methods WHERE id = $1`, [sub.payment_method_id]);
  assert.equal(pm.status, "hard_declined");

  // Even if something makes the invoice due again, the guard sends nothing.
  await pool.query(`UPDATE invoices SET next_attempt_at = NOW() - INTERVAL '1 second', dunning_state = 'retrying' WHERE id = $1`, [inv.id]);
  await tick();
  assert.equal((await attemptsOf(sub.id)).length, 1, "only the original renewal attempt");

  // Outreach is not tied to attempts: the next messages still go out.
  await pool.query(`UPDATE outreach_messages SET scheduled_for = NOW() - INTERVAL '1 second' WHERE invoice_id = $1 AND step IN ('day_0', 'day_3')`, [inv.id]);
  await tick();
  const { rows: sent } = await pool.query(`SELECT step, body FROM outreach_messages WHERE invoice_id = $1 AND status = 'sent'`, [inv.id]);
  assert.ok(sent.length >= 3, `sent ${sent.length}`);
  assert.ok(sent.every((m) => /won't try it again/.test(m.body)), "message asks for a new card");

  const m = await billingMetrics(7);
  assert.equal(m.monitors.retriesAfterHardDecline, 0);
});

test("Mastercard MAC 21 (stop recurring) is treated as a hard decline", opts, async () => {
  const sub = await createSub("pm-stop");
  await renewAndCharge();
  assert.equal((await invoiceOf(sub.id)).dunning_state, "awaiting_payment_method");
});

test("soft declines: one rotating MID per retry, capped retries, then exhausted", opts, async () => {
  const sub = await createSub("pm-soft");
  await renewAndCharge();
  for (let i = 0; i < 6; i++) { await dueNow(sub.id); await tick(); }

  const attempts = await attemptsOf(sub.id);
  const dunning = attempts.filter((a) => a.kind === "dunning_mit");
  assert.equal(dunning.length, 4, "monthly tier: at most 4 retries");
  assert.deepEqual(dunning.map((a) => a.attempt_number), [1, 2, 3, 4]);
  for (let i = 1; i < dunning.length; i++) assert.notEqual(dunning[i].mid, dunning[i - 1].mid, "MID rotates");
  assert.equal(new Set(dunning.map((a) => a.mid)).size, 3, "spread over the whole inventory");
  const inv = await invoiceOf(sub.id);
  assert.equal(inv.dunning_state, "exhausted");
  assert.equal(inv.status, "open", "still collectable by the customer until the deadline");
});

test("renewal waterfall moves past a MID outage, but not past an issuer decline", opts, async () => {
  const down = await createSub("pm-down-a");
  const declined = await createSub("pm-soft");
  await renewAndCharge();

  const a = await attemptsOf(down.id);
  assert.deepEqual(a.map((x) => [x.mid, x.status]), [["mid-a", "failed"], ["mid-b", "approved"]]);
  assert.equal((await invoiceOf(down.id)).status, "paid");
  assert.equal((await attemptsOf(declined.id)).length, 1, "issuer decline ends the waterfall");
});

test("customer card update: old card deactivated, open invoice charged as CIT, outreach stops", opts, async () => {
  const sub = await createSub("pm-lost");
  await renewAndCharge();
  const result = await adoptPaymentMethod(sub, { id: "pm-ok", label: "4242" }, "http://localhost/return");
  assert.equal(result.status, "paid");

  const { rows: cards } = await pool.query(
    `SELECT gr4vy_payment_method_id AS id, status FROM billing_payment_methods WHERE buyer_external_id = $1`, [sub.buyer_external_id]);
  assert.equal(cards.find((c) => c.id === "pm-lost").status, "hard_declined");
  assert.equal(cards.find((c) => c.id === "pm-ok").status, "active");
  const cit = calls.at(-1);
  assert.equal(cit.merchantInitiated, false);
  assert.equal(cit.paymentSource, "recurring", "the customer-present payment starts the recurring series");

  const inv = await invoiceOf(sub.id);
  assert.equal(inv.status, "paid");
  const { rows: [{ n }] } = await pool.query(
    `SELECT COUNT(*)::int AS n FROM outreach_messages WHERE invoice_id = $1 AND status = 'scheduled'`, [inv.id]);
  assert.equal(n, 0);
  const { rows: [s] } = await pool.query(`SELECT status FROM subscriptions WHERE id = $1`, [sub.id]);
  assert.equal(s.status, "active");
  const { rows: [pm] } = await pool.query(`SELECT recurring_established FROM billing_payment_methods WHERE gr4vy_payment_method_id = 'pm-ok'`);
  assert.equal(pm.recurring_established, true);
});

test("card update replaces a card that was still active", opts, async () => {
  const sub = await createSub("pm-soft");
  await renewAndCharge();
  await adoptPaymentMethod(sub, { id: "pm-ok" }, "http://localhost/return");
  const { rows } = await pool.query(
    `SELECT status, deactivated_reason FROM billing_payment_methods WHERE gr4vy_payment_method_id = 'pm-soft'`);
  assert.deepEqual(rows[0], { status: "replaced", deactivated_reason: "customer_updated" });
});

test("circuit breaker: >5 fraud/velocity on a MID within an hour pauses it", opts, async () => {
  for (let i = 0; i < 6; i++) await createSub("pm-fraud");
  await renewAndCharge();
  const { rows: breakers } = await pool.query(`SELECT mid, paused_until FROM mid_circuit_breakers`);
  assert.equal(breakers.length, 1);
  assert.equal(breakers[0].mid, "mid-a");
  const hours = (new Date(breakers[0].paused_until).getTime() - Date.now()) / 3600_000;
  assert.ok(hours > 5.9 && hours <= 6, `paused ${hours}h`);

  const next = await createSub("pm-ok");
  await renewAndCharge();
  assert.equal((await attemptsOf(next.id))[0].mid, "mid-b", "paused MID skipped");
});

test("never more than the cap of MIT attempts in 5 minutes", opts, async () => {
  process.env.BILLING_MAX_ATTEMPTS_PER_5MIN = "12";
  for (let i = 0; i < 15; i++) await createSub("pm-ok");
  await renewAndCharge();
  await dueNow();
  await tick();
  const { rows: [{ n }] } = await pool.query(`SELECT COUNT(*)::int AS n FROM payment_attempts`);
  assert.equal(n, 12);
  const m = await billingMetrics(1);
  assert.equal(m.monitors.batchWindowsOverCap, 0);
});

test("recovery window closes: invoice written off, subscription canceled, outreach stopped", opts, async () => {
  const sub = await createSub("pm-if");
  await renewAndCharge();
  const inv = await invoiceOf(sub.id);
  await pool.query(`UPDATE invoices SET recovery_deadline = NOW() - INTERVAL '1 second' WHERE id = $1`, [inv.id]);
  await tick();
  assert.equal((await invoiceOf(sub.id)).status, "uncollectible");
  const { rows: [s] } = await pool.query(`SELECT status, cancel_reason FROM subscriptions WHERE id = $1`, [sub.id]);
  assert.deepEqual(s, { status: "canceled", cancel_reason: "payment_failed" });
  const { rows: [{ n }] } = await pool.query(
    `SELECT COUNT(*)::int AS n FROM outreach_messages WHERE invoice_id = $1 AND status = 'scheduled'`, [inv.id]);
  assert.equal(n, 0);
});

test("high-value tier gets the longer window", opts, async () => {
  const sub = await createSub("pm-soft", { amount: 49900, tier: "annual", interval: "year" });
  await renewAndCharge();
  const inv = await invoiceOf(sub.id);
  const days = (inv.recovery_deadline - inv.created_at) / 86_400_000;
  assert.ok(days > 44.9 && days < 45.1, `high value: 45 days (${days})`);
});

test("metrics compute the merchant and issuer views", opts, async () => {
  const sub = await createSub("pm-soft");
  await renewAndCharge();
  for (let i = 0; i < 2; i++) { await dueNow(sub.id); await tick(); }
  await adoptPaymentMethod(sub, { id: "pm-ok" }, "http://localhost/return");
  const m = await billingMetrics(7);
  assert.equal(m.recovery.enteredDunning, 1);
  assert.equal(m.recovery.recovered, 1);
  assert.equal(m.recovery.merchantRecoveryRate, 1);
  assert.equal(m.recovery.dunningAttempts, 2);
  assert.equal(m.recovery.issuerSuccessRate, 0);
  assert.equal(m.machineInitiatedShareOfRetries, 2 / 3);
});

test("card saved with nothing owed: $0 recurring verification starts the series", opts, async () => {
  const sub = await createSub("pm-soft");
  await pool.query(`UPDATE subscriptions SET current_period_end = NOW() + INTERVAL '20 days' WHERE id = $1`, [sub.id]);
  const ok = await adoptPaymentMethod(sub, { id: "pm-ok" }, "http://localhost/return");
  assert.equal(ok.status, "saved");
  const v = calls.at(-1);
  assert.equal(v.amount, 0);
  assert.equal(v.intent, "authorize");
  assert.equal(v.paymentSource, "recurring");
  assert.equal(v.merchantInitiated, false);
  const { rows: [pm] } = await pool.query(
    `SELECT recurring_established, status FROM billing_payment_methods WHERE gr4vy_payment_method_id = 'pm-ok'`);
  assert.deepEqual(pm, { recurring_established: true, status: "active" });
});

test("failed verification keeps the previous card", opts, async () => {
  const sub = await createSub("pm-ok");
  await pool.query(`UPDATE subscriptions SET current_period_end = NOW() + INTERVAL '20 days' WHERE id = $1`, [sub.id]);
  const res = await adoptPaymentMethod(sub, { id: "pm-lost" }, "http://localhost/return");
  assert.equal(res.status, "declined");
  const { rows: [s] } = await pool.query(`SELECT payment_method_id FROM subscriptions WHERE id = $1`, [sub.id]);
  assert.equal(s.payment_method_id, sub.payment_method_id);
  const { rows } = await pool.query(
    `SELECT gr4vy_payment_method_id AS id, status FROM billing_payment_methods WHERE buyer_external_id = $1 ORDER BY id`, [sub.buyer_external_id]);
  assert.deepEqual(Object.fromEntries(rows.map((r) => [r.id, r.status])), { "pm-ok": "active", "pm-lost": "hard_declined" });
});
