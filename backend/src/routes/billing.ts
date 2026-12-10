// Operator API for the billing dashboard (public/billing.html).
// Set BILLING_ADMIN_TOKEN to require an `x-admin-token` header. The /test routes exist
// only in the gr4vy sandbox.

import { Router, Request, Response, NextFunction } from "express";
import pool from "../db";
import { createGr4vyClient, getMerchantAccountId } from "../gr4vy";
import { findPlan } from "../products";
import { billingMetrics } from "../billing/metrics";
import { tick } from "../billing/engine";
import { billingConfig } from "../billing/config";
import { insertPaymentMethod } from "../billing/subscriptions";
import { submitAttempt } from "../billing/charge";
import { isDaytime } from "../billing/schedule";
import { SCENARIOS, findScenario } from "../billing/simulation";
import { TIER_POLICIES, tierFor } from "../billing/config";

const router = Router();

router.use((req: Request, res: Response, next: NextFunction) => {
  const token = process.env.BILLING_ADMIN_TOKEN;
  if (token && req.get("x-admin-token") !== token) return res.status(401).json({ error: "Admin token required" });
  next();
});

const sandboxOnly = (_req: Request, res: Response, next: NextFunction) =>
  billingConfig.isSandbox ? next() : res.status(404).json({ error: "Not found" });

router.get("/metrics", async (req, res) => {
  const days = Math.min(Math.max(Number(req.query.days) || 7, 1), 365);
  res.json(await billingMetrics(days));
});

router.get("/config", (_req, res) => {
  res.json({
    mids: billingConfig.mids,
    sandbox: billingConfig.isSandbox,
    tickSeconds: billingConfig.tickSeconds,
    maxAttemptsPer5Min: billingConfig.maxAttemptsPer5Min,
    daytime: [billingConfig.daytimeStartHour, billingConfig.daytimeEndHour],
    breaker: { threshold: billingConfig.breakerThreshold, windowMinutes: billingConfig.breakerWindowMinutes, pauseHours: billingConfig.breakerPauseHours },
  });
});

router.get("/subscriptions", async (_req, res) => {
  const { rows } = await pool.query(
    `SELECT s.id, s.email, s.plan_name, s.simulation->>'scenario' AS scenario, s.created_at, s.amount, s.currency, s.status, s.tier, s.timezone, s.current_period_end,
            pm.label AS card_label, pm.status AS card_status,
            i.id AS open_invoice_id, i.dunning_state, i.retry_count, i.next_attempt_at, i.recovery_deadline, i.last_decline
     FROM subscriptions s
     LEFT JOIN billing_payment_methods pm ON pm.id = s.payment_method_id
     LEFT JOIN LATERAL (SELECT * FROM invoices WHERE subscription_id = s.id AND status = 'open' ORDER BY period_start LIMIT 1) i ON TRUE
     ORDER BY s.created_at DESC LIMIT 200`);
  res.json(rows);
});

// Express 4 does not catch rejected async handlers, so a malformed id that reaches Postgres
// would crash the process. Reject anything that is not a UUID before any handler runs.
router.param("id", (req, res, next, id) =>
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id) ? next() : res.status(404).json({ error: "Not found" }));

router.get("/subscriptions/:id", async (req, res) => {
  const id = req.params.id;
  const [sub, invoices, attempts, outreach, cards] = await Promise.all([
    pool.query(`SELECT * FROM subscriptions WHERE id = $1`, [id]),
    pool.query(`SELECT * FROM invoices WHERE subscription_id = $1 ORDER BY period_start DESC`, [id]),
    pool.query(
      `SELECT a.*, pm.label AS card_label FROM payment_attempts a
       LEFT JOIN billing_payment_methods pm ON pm.id = a.payment_method_id
       WHERE a.subscription_id = $1 ORDER BY a.created_at DESC`, [id]),
    pool.query(`SELECT * FROM outreach_messages WHERE subscription_id = $1 ORDER BY scheduled_for`, [id]),
    pool.query(
      `SELECT pm.* FROM billing_payment_methods pm JOIN subscriptions s ON s.buyer_external_id = pm.buyer_external_id
       WHERE s.id = $1 ORDER BY pm.created_at DESC`, [id]),
  ]);
  if (!sub.rows.length) return res.status(404).json({ error: "Not found" });
  const s = sub.rows[0];
  const tier = tierFor(s.tier, s.amount);
  res.json({
    subscription: s, invoices: invoices.rows, attempts: attempts.rows, outreach: outreach.rows, paymentMethods: cards.rows,
    policy: { tier, ...TIER_POLICIES[tier] },
    breakers: (await pool.query(
      `SELECT mid, reason, tripped_at, paused_until FROM mid_circuit_breakers WHERE paused_until > NOW() ORDER BY tripped_at DESC`)).rows,
  });
});

router.post("/tick", async (_req, res) => {
  try {
    res.json(await tick());
  } catch (err: any) {
    console.error("[billing] manual tick failed:", err);
    res.status(500).json({ error: err?.message ?? "tick failed" });
  }
});

// ── Sandbox test tools ───────────────────────────────────────────────────────

const DAYTIME_ZONES = ["America/New_York", "America/Los_Angeles", "Pacific/Honolulu", "Europe/London", "Asia/Kolkata", "Asia/Tokyo", "Australia/Sydney"];

/**
 * A subscription whose renewal is due now, on a vaulted test card. The card gets the same
 * $0 customer-initiated verification a portal card update gets, so connections that need a
 * stored-credential series (Stripe) accept the renewal MIT.
 */
const daytimeZone = () => DAYTIME_ZONES.find((tz) => isDaytime(new Date(), tz)) ?? DAYTIME_ZONES[0];

async function createTestSubscription(opts: { planId?: string; card?: string; email?: string; mobile?: string; timezone?: string }) {
  const { planId = "s-care-mo", card = "4242424242424242", email, mobile = "+15555550100" } = opts;
  const plan = findPlan(planId);
  if (!plan?.interval || !plan.tier) throw Object.assign(new Error("Unknown plan"), { status: 400 });

  // Renewals only go out in local daytime; pick a zone where it is daytime now so the test runs immediately.
  const timezone = opts.timezone ?? daytimeZone();
  const buyerExternalId = (email ?? `dunning-test+${Date.now()}@example.com`).toLowerCase();

  const gr4vy = createGr4vyClient();
  const merchantAccountId = getMerchantAccountId();
  await gr4vy.buyers.create({ externalIdentifier: buyerExternalId, displayName: "Dunning test" }, merchantAccountId).catch(() => {});
  const pm: any = await gr4vy.paymentMethods.create(
    { method: "card", number: String(card).replace(/\s/g, ""), expirationDate: "12/30", securityCode: "123", buyerExternalIdentifier: buyerExternalId },
    merchantAccountId);
  const pmId = await insertPaymentMethod(buyerExternalId, pm);
  const { rows: [sub] } = await pool.query(
    `INSERT INTO subscriptions
       (buyer_external_id, email, first_name, mobile, timezone, plan_id, plan_name, billing_interval, tier,
        amount, currency, payment_method_id, current_period_start, current_period_end)
     VALUES ($1,$1,'Test',$2,$3,$4,$5,$6,$7,$8,$9,$10, NOW() - $11::interval, NOW())
     RETURNING id`,
    [buyerExternalId, mobile, timezone, plan.id, plan.name, plan.interval, plan.tier, plan.amount, plan.currency, pmId,
     plan.interval === "year" ? "1 year" : "1 month"]);
  const verification = await submitAttempt({
    kind: "cit", invoiceId: null, subscriptionId: sub.id, paymentMethodId: pmId, gr4vyPaymentMethodId: pm.id,
    amount: 0, currency: plan.currency, attemptNumber: 0, mid: billingConfig.mids[0] ?? null, recurringEstablished: false,
  });
  return { subscriptionId: sub.id as string, timezone, card: pm.label as string, verification: verification.category };
}

router.post("/test/subscriptions", sandboxOnly, async (req, res) => {
  try {
    res.json(await createTestSubscription(req.body ?? {}));
  } catch (err: any) {
    console.error("Test subscription failed:", err);
    res.status(err?.status ?? 502).json({ error: err?.message ?? "Could not create test subscription" });
  }
});

// Make the current period end now, so the next tick bills the renewal.
router.post("/test/subscriptions/:id/renew-now", sandboxOnly, async (req, res) => {
  const { rowCount } = await pool.query(
    `UPDATE subscriptions SET current_period_end = NOW(), updated_at = NOW() WHERE id = $1 AND status = 'active'`, [req.params.id]);
  res.json({ ok: !!rowCount });
});

// Skip the wait: the invoice's next retry and next outreach message become due now.
// The original times are kept (planned_*) so the plan still shows when they were meant to go.
router.post("/test/invoices/:id/fast-forward", sandboxOnly, async (req, res) => {
  const { rows: [inv] } = await pool.query(
    `UPDATE invoices SET planned_attempt_at = COALESCE(planned_attempt_at, next_attempt_at), next_attempt_at = NOW()
     WHERE id = $1 AND status = 'open' AND next_attempt_at IS NOT NULL
     RETURNING next_attempt_at`, [req.params.id]);
  const { rowCount } = await pool.query(
    `UPDATE outreach_messages SET planned_for = COALESCE(planned_for, scheduled_for), scheduled_for = NOW()
     WHERE id = (SELECT id FROM outreach_messages WHERE invoice_id = $1 AND status = 'scheduled' ORDER BY scheduled_for LIMIT 1)`,
    [req.params.id]);
  res.json({ retryDue: !!inv, messageDue: !!rowCount });
});

// ── Scenario lab ─────────────────────────────────────────────────────────────

router.get("/scenarios", (_req, res) => {
  res.json({
    sandbox: billingConfig.isSandbox,
    realMid: billingConfig.mids[0] ?? null,
    scenarios: SCENARIOS.map(({ key, title, shows, rule, plan, script, count, customerStep, mids }) => ({
      key, title, shows, rule, plan, count: count ?? 1, customerStep: customerStep ?? null,
      simulated: !!script, script, mids: mids ?? null,
      plays: script ? script.length : 1,
    })),
  });
});

/** Start a scenario: subscriptions whose renewal is due now. The client then advances it step by step. */
router.post("/test/scenarios/:key", sandboxOnly, async (req, res) => {
  const def = findScenario(req.params.key);
  if (!def) return res.status(404).json({ error: "Unknown scenario" });
  const plan = findPlan(def.plan)!;
  const timezone = daytimeZone();

  if (!def.script) {
    // Real run: a real test card, $0 card check and renewal on gr4vy.
    try {
      const r = await createTestSubscription({ planId: def.plan, timezone });
      return res.json({ scenario: def.key, subscriptionIds: [r.subscriptionId], timezone, verification: r.verification });
    } catch (err: any) {
      return res.status(502).json({ error: err?.message ?? "Could not start the real run" });
    }
  }

  const runTag = Date.now().toString(36);
  const ids: string[] = [];
  for (let n = 0; n < (def.count ?? 1); n++) {
    const buyer = `lab-${def.key.replace(/_/g, "-")}-${runTag}${def.count ? `-${n + 1}` : ""}@example.com`;
    const { rows: [pm] } = await pool.query(
      `INSERT INTO billing_payment_methods (buyer_external_id, gr4vy_payment_method_id, label, scheme, expiration_date, recurring_established, network_token_status)
       VALUES ($1, $2, '4242', 'visa', '12/30', TRUE, 'simulated') RETURNING id`,
      [buyer, `sim-pm-${runTag}-${n}`]);
    const { rows: [sub] } = await pool.query(
      `INSERT INTO subscriptions
         (buyer_external_id, email, first_name, mobile, timezone, plan_id, plan_name, billing_interval, tier,
          amount, currency, payment_method_id, current_period_start, current_period_end, simulation)
       VALUES ($1,$1,'Lab','+15555550100',$2,$3,$4,$5,$6,$7,$8,$9, NOW() - $10::interval, NOW(), $11)
       RETURNING id`,
      [buyer, timezone, plan.id, plan.name, plan.interval, plan.tier, plan.amount, plan.currency, pm.id,
       plan.interval === "year" ? "1 year" : "1 month",
       // A breaker trips for 6 hours, so each breaker run gets its own simulated MID.
       { scenario: def.key, script: def.script, cursor: 0, mids: (def.mids ?? []).map((m) => def.count ? `${m}-${runTag}` : m) }]);
    ids.push(sub.id);
  }
  res.json({ scenario: def.key, subscriptionIds: ids, timezone });
});

/**
 * Play the next thing the engine has planned for this subscription, whatever it is: the
 * renewal, the next retry, the next outreach message, or the end of the recovery window.
 * Planned times are kept, so the plan still shows the real schedule.
 */
router.post("/test/subscriptions/:id/advance", sandboxOnly, async (req, res) => {
  const id = req.params.id;
  const { rows: [sub] } = await pool.query(`SELECT * FROM subscriptions WHERE id = $1`, [id]);
  if (!sub) return res.status(404).json({ error: "Not found" });
  const { rows: [inv] } = await pool.query(
    `SELECT * FROM invoices WHERE subscription_id = $1 AND status = 'open' ORDER BY period_start LIMIT 1`, [id]);

  let step: string;
  if (!inv) {
    if (sub.status !== "active") return res.json({ step: "none", done: true });
    if (new Date(sub.current_period_end) > new Date()) {
      await pool.query(`UPDATE subscriptions SET current_period_end = NOW() WHERE id = $1`, [id]);
    }
    // Open the renewal invoice, then send it now rather than at its jittered minute.
    await tick();
    await pool.query(
      `UPDATE invoices SET planned_attempt_at = COALESCE(planned_attempt_at, next_attempt_at), next_attempt_at = NOW()
       WHERE subscription_id = $1 AND status = 'open' AND dunning_state = 'none'`, [id]);
    step = "renewal";
  } else {
    const { rows: [msg] } = await pool.query(
      `SELECT id, scheduled_for FROM outreach_messages WHERE invoice_id = $1 AND status = 'scheduled' ORDER BY scheduled_for LIMIT 1`, [inv.id]);
    const retryAt = inv.next_attempt_at && ["none", "retrying"].includes(inv.dunning_state) ? new Date(inv.next_attempt_at) : null;
    const msgAt = msg ? new Date(msg.scheduled_for) : null;
    if (retryAt && (!msgAt || retryAt <= msgAt)) {
      await pool.query(
        `UPDATE invoices SET planned_attempt_at = COALESCE(planned_attempt_at, next_attempt_at), next_attempt_at = NOW() WHERE id = $1`, [inv.id]);
      step = inv.dunning_state === "none" ? "renewal" : "retry";
    } else if (msgAt) {
      // Every message due at that same moment goes together (email + SMS of one step).
      await pool.query(
        `UPDATE outreach_messages SET planned_for = COALESCE(planned_for, scheduled_for), scheduled_for = NOW()
         WHERE invoice_id = $1 AND status = 'scheduled' AND scheduled_for <= $2`, [inv.id, msg.scheduled_for]);
      step = "outreach";
    } else if (inv.recovery_deadline) {
      await pool.query(
        `UPDATE invoices SET planned_deadline = COALESCE(planned_deadline, recovery_deadline), recovery_deadline = NOW() - INTERVAL '1 second' WHERE id = $1`, [inv.id]);
      step = "deadline";
    } else {
      step = "waiting";
    }
  }
  const result = await tick();
  res.json({ step, result });
});

// With a gr4vy Card simulator connection: charge this amount on the next attempt to
// simulate a specific error_code (e.g. 200011 = insufficient_funds).
router.post("/test/invoices/:id/test-amount", sandboxOnly, async (req, res) => {
  const amount = Number(req.body?.amount);
  if (!Number.isInteger(amount) || amount <= 0) return res.status(400).json({ error: "amount must be a positive integer" });
  await pool.query(`UPDATE invoices SET test_amount = $2 WHERE id = $1`, [req.params.id, amount]);
  res.json({ ok: true });
});

export default router;
