// The billing engine: renews subscriptions, charges invoices, runs dunning, sends outreach.
//
// One tick (every BILLING_TICK_SECONDS):
//   1. open renewal invoices for subscriptions whose period ended
//   2. reconcile attempts gr4vy reported as still processing
//   3. charge invoices whose (jittered, daytime) attempt time has come, under a 5-minute cap
//   4. send due outreach messages (independent of step 3)
//   5. write off invoices whose recovery window has closed

import pool from "../db";
import { createGr4vyClient, getMerchantAccountId } from "../gr4vy";
import { TIER_POLICIES, billingConfig, Tier, tierFor } from "./config";
import { DeclineCategory, blocksPaymentMethod, classify } from "./declines";
import { AttemptKind, AttemptResult, submitAttempt } from "./charge";
import { pausedMids, pickDunningMid, waterfallOrder } from "./mids";
import { nextStep, recoveryDeadline } from "./policy";
import { cancelOutreach, scheduleOutreach, sendDueOutreach } from "./outreach";
import { isDaytime, randomBetween, safeTimezone, snapToDaytime } from "./schedule";
import { NextStep } from "./policy";
import { Simulation } from "./simulation";
import { inspect } from "../inspector";

const FLOW_KEY = "gr4vy-flow"; // breaker key when no MIDs are configured
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ── Explanations (shown in the dashboard plan and the inspector) ───────────────

function localTime(d: Date, tz: string) {
  return new Intl.DateTimeFormat("en-US", { timeZone: tz, weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(d);
}

const CATEGORY_WORDS: Record<string, string> = {
  insufficient_funds: "Insufficient funds", soft: "Soft decline", velocity: "Velocity limit", processor: "MID failure",
  hard: "Hard decline", fraud: "Suspected fraud", customer_action: "Customer action needed",
};

export function explainStep(cat: DeclineCategory, step: NextStep, tier: Tier, tz: string, retries: number) {
  const words = CATEGORY_WORDS[cat] ?? cat;
  const p = TIER_POLICIES[tier];
  if (step.action === "await_payment_method") {
    return {
      decision: "stop",
      note: `${words}: this card is never charged again. Outreach keeps its own schedule until a new card or the deadline.`,
      ref: "Level 2 · Hard declines → stop · backend/src/billing/policy.ts",
    };
  }
  if (step.action === "exhausted") {
    return {
      decision: "exhausted",
      note: step.reason === "max_retries"
        ? `${words}, and ${retries} of ${p.maxRetries} retries are used: no more retries. Outreach runs to the deadline.`
        : `${words}, and the next retry would land after the recovery deadline: no more retries.`,
      ref: `Level 1 · ${tier.replace("_", " ")} window ${p.windowDays} days, max ${p.maxRetries} retries · backend/src/billing/config.ts`,
    };
  }
  if (step.action === "reconcile") return { decision: "reconcile", note: "Still processing at gr4vy; checked again later, not charged again.", ref: "backend/src/billing/engine.ts reconcilePending()" };
  const when = localTime(step.at, tz);
  if (cat === "processor") {
    return { decision: "retry", note: `${words} before the issuer saw it. Tried again ${when} (customer time), not counted as a retry.`, ref: "MID routing · backend/src/billing/policy.ts" };
  }
  if (cat === "insufficient_funds") {
    return { decision: "retry", note: `Insufficient funds → retry on the next Friday (payday): ${when}, customer time.`, ref: "Level 2 · Insufficient funds · backend/src/billing/schedule.ts nextPaydayRetry()" };
  }
  if (cat === "velocity") {
    return { decision: "retry", note: `Velocity limit → the longest gap for this tier (${p.maxGapDays} days): ${when}.`, ref: "Level 2 · backend/src/billing/policy.ts" };
  }
  return {
    decision: "retry",
    note: `${words} → retry after a ${p.minGapDays}–${p.maxGapDays} day gap: ${when}, customer time, on one MID.`,
    ref: "Level 2 · Soft declines → spaced retries · Level 3 · jitter + 10:00–20:00 local",
  };
}

async function recordDecision(attemptId: string, d: { decision: string; note: string; ref: string }, nextAt: Date | null, subId: string, simulated: boolean) {
  await pool.query(
    `UPDATE payment_attempts SET decision = $2, decision_note = $3, decision_ref = $4, next_attempt_at = $5 WHERE id = $1`,
    [attemptId, d.decision, d.note, d.ref, nextAt]);
  const [rule, code] = d.ref.split(" · backend/");
  inspect({
    kind: "decision", title: `Engine decision: ${d.decision.replace("_", " ")}`, summary: d.note,
    rule, code: code ? `backend/${code}` : undefined,
    outcome: d.decision === "paid" ? "ok" : d.decision === "retry" ? "info" : "declined",
    simulated, subscriptionId: subId,
  });
}

// ── Outcome handling (shared by renewals, dunning retries and customer card updates) ──

export async function applyOutcome(invoice: any, sub: any, result: AttemptResult, kind: AttemptKind, plannedFor: Date | null = null) {
  const cat: DeclineCategory = result.category;

  const simulated = !!sub.simulation;
  if (cat === "approved") {
    await recordDecision(result.attemptId, {
      decision: "paid",
      note: kind === "cit" ? "Approved while the customer was present. Invoice paid, remaining outreach canceled."
        : "Approved. Invoice paid, remaining outreach canceled.",
      ref: "backend/src/billing/engine.ts applyOutcome()",
    }, null, sub.id, simulated);
    await pool.query(
      `UPDATE invoices SET status = 'paid', paid_at = NOW(), next_attempt_at = NULL, planned_attempt_at = NULL, last_decline = NULL, updated_at = NOW()
       WHERE id = $1`, [invoice.id]);
    await pool.query(
      `UPDATE subscriptions SET status = 'active', updated_at = NOW() WHERE id = $1 AND status <> 'canceled'`, [sub.id]);
    await cancelOutreach(invoice.id);
    return;
  }

  if (cat === "pending") {
    await pool.query(
      `UPDATE invoices SET next_attempt_at = NULL, last_decline = 'pending', updated_at = NOW() WHERE id = $1`, [invoice.id]);
    await recordDecision(result.attemptId, explainStep(cat, { action: "reconcile" }, tierFor(sub.tier, invoice.amount), safeTimezone(sub.timezone), invoice.retry_count), null, sub.id, simulated);
    return;
  }

  // Scenario-lab runs skip ahead in time; plan from when this attempt was meant to go,
  // so the schedule reads as it would in production.
  const now = simulated && plannedFor ? new Date(plannedFor) : new Date();
  const tz = safeTimezone(sub.timezone);
  const tier: Tier = tierFor(sub.tier, invoice.amount);
  let deadline: Date = invoice.recovery_deadline ? new Date(invoice.recovery_deadline) : recoveryDeadline(now, tier);

  if (!invoice.recovery_deadline) {
    // First failure for this invoice: dunning starts, and so does the outreach clock.
    await pool.query(`UPDATE invoices SET recovery_deadline = $2 WHERE id = $1`, [invoice.id, deadline]);
    await pool.query(`UPDATE subscriptions SET status = 'past_due', updated_at = NOW() WHERE id = $1 AND status = 'active'`, [sub.id]);
    await scheduleOutreach(invoice.id, sub.id, now, deadline, tz, !!sub.mobile);
  }

  if (blocksPaymentMethod(cat)) {
    await pool.query(
      `UPDATE billing_payment_methods
       SET status = $2, deactivated_reason = $3, deactivated_at = NOW()
       WHERE id = $1 AND status = 'active'`,
      [sub.payment_method_id, cat === "customer_action" ? "requires_customer" : "hard_declined", `${cat}: ${result.reason}`]
    );
  }

  const spent = kind === "dunning_mit" && cat !== "processor" ? 1 : 0;
  const retries = invoice.retry_count + spent;
  const step = nextStep({ category: cat, tier, retriesSoFar: retries, now, deadline, timezone: tz });

  const state =
    step.action === "retry" ? "retrying" :
    step.action === "await_payment_method" ? "awaiting_payment_method" :
    step.action === "exhausted" ? "exhausted" : invoice.dunning_state;

  await pool.query(
    `UPDATE invoices
     SET retry_count = $2, dunning_state = $3, next_attempt_at = $4, last_decline = $5, planned_attempt_at = NULL, updated_at = NOW()
     WHERE id = $1`,
    [invoice.id, retries, state, step.action === "retry" ? step.at : null, cat]
  );
  await recordDecision(result.attemptId, explainStep(cat, step, tier, tz, retries), step.action === "retry" ? step.at : null, sub.id, simulated);
}

// ── Charging one invoice ──────────────────────────────────────────────────────

async function loadContext(invoiceId: string) {
  const { rows: [invoice] } = await pool.query(`SELECT * FROM invoices WHERE id = $1`, [invoiceId]);
  const { rows: [sub] } = await pool.query(`SELECT * FROM subscriptions WHERE id = $1`, [invoice.subscription_id]);
  const { rows: [pm] } = sub.payment_method_id
    ? await pool.query(`SELECT * FROM billing_payment_methods WHERE id = $1`, [sub.payment_method_id])
    : { rows: [null] };
  return { invoice, sub, pm };
}

async function reschedule(invoiceId: string, at: Date) {
  await pool.query(`UPDATE invoices SET next_attempt_at = $2, updated_at = NOW() WHERE id = $1`, [invoiceId, at]);
}

/** Returns how many authorization requests were sent. */
async function chargeInvoice(invoiceId: string, runId: string, budget: { left: number }, due: Date | null = null): Promise<number> {
  const { invoice, sub, pm } = await loadContext(invoiceId);
  const tz = safeTimezone(sub.timezone);
  const sim: Simulation | null = billingConfig.isSandbox ? sub.simulation : null;

  if (sub.status === "canceled") {
    await pool.query(`UPDATE invoices SET status = 'uncollectible', next_attempt_at = NULL WHERE id = $1`, [invoice.id]);
    return 0;
  }

  // Guard: never send an authorization for a card that was hard-declined or replaced.
  if (!pm || pm.status !== "active") {
    inspect({
      kind: "decision", title: "Guard: card not charged", outcome: "info", simulated: !!sim, subscriptionId: sub.id,
      summary: `The card on file is ${pm?.status ?? "missing"}, so no authorization is sent. The invoice waits for a new card.`,
      rule: "Level 2 · Hard declines → stop", code: "backend/src/billing/engine.ts chargeInvoice()",
    });
    await pool.query(
      `UPDATE invoices SET dunning_state = 'awaiting_payment_method', next_attempt_at = NULL, updated_at = NOW() WHERE id = $1`,
      [invoice.id]);
    return 0;
  }

  // Due work that slipped past the daytime window (e.g. after a rate-cap deferral) waits for tomorrow.
  if (!isDaytime(new Date(), tz)) {
    const at = snapToDaytime(new Date(), tz);
    await reschedule(invoice.id, at);
    inspect({
      kind: "decision", title: "Waiting for the customer's daytime", outcome: "info", simulated: !!sim, subscriptionId: sub.id,
      summary: `It is outside 10:00–20:00 in ${tz}. Moved to ${localTime(at, tz)}.`,
      rule: "Level 3 · Local daytime window", code: "backend/src/billing/schedule.ts snapToDaytime()",
    });
    return 0;
  }

  let amount = invoice.amount;
  if (invoice.test_amount && billingConfig.isSandbox) {
    amount = invoice.test_amount;
    await pool.query(`UPDATE invoices SET test_amount = NULL WHERE id = $1`, [invoice.id]);
  }

  const { paused, resumesAt } = await pausedMids();
  const mids = sim?.mids?.length ? sim.mids : billingConfig.mids;
  const isRenewal = invoice.dunning_state === "none";
  const kind: AttemptKind = isRenewal ? "initial_mit" : "dunning_mit";
  const attemptNumber = isRenewal ? 0 : invoice.retry_count + 1;

  let route: (string | null)[];
  if (!mids.length) {
    route = paused.has(FLOW_KEY) ? [] : [null];
  } else if (isRenewal) {
    route = waterfallOrder(mids, paused);
  } else {
    const mid = pickDunningMid(mids, paused, invoice.id, attemptNumber);
    route = mid === undefined ? [] : [mid];
  }

  if (!route.length) {
    // Every MID is behind an open circuit breaker.
    const at = snapToDaytime(resumesAt ?? new Date(Date.now() + 6 * 3_600_000), tz);
    await reschedule(invoice.id, at);
    inspect({
      kind: "decision", title: "Held by the circuit breaker", outcome: "declined", simulated: !!sim, subscriptionId: sub.id,
      summary: `Every MID this invoice could use is paused. Nothing is sent until ${localTime(at, tz)}.`,
      rule: "Level 4 · Circuit breaker", code: "backend/src/billing/mids.ts pausedMids()",
    });
    return 0;
  }

  let sent = 0;
  let result: AttemptResult | null = null;
  const plannedFor = invoice.planned_attempt_at ?? due;
  for (const mid of route) {
    if (budget.left <= 0) break;
    if (sent > 0) await sleep(randomBetween(billingConfig.submitSpacingMinMs, billingConfig.submitSpacingMaxMs));
    budget.left--;
    sent++;
    let simulate = null;
    if (sim) {
      simulate = sim.script[Math.min(sim.cursor, sim.script.length - 1)];
      sim.cursor++;
      await pool.query(`UPDATE subscriptions SET simulation = $2 WHERE id = $1`, [sub.id, sim]);
    }
    if (result?.category === "processor") {
      await recordDecision(result.attemptId, {
        decision: "next_mid", note: "MID failure before the issuer saw it → the renewal moves to the next MID in the waterfall.",
        ref: "MID routing · Waterfall on the renewal only · backend/src/billing/engine.ts chargeInvoice()",
      }, null, sub.id, !!sim);
    }
    result = await submitAttempt({
      kind, invoiceId: invoice.id, subscriptionId: sub.id, paymentMethodId: pm.id,
      gr4vyPaymentMethodId: pm.gr4vy_payment_method_id, amount, currency: invoice.currency,
      attemptNumber, mid, runId, recurringEstablished: pm.recurring_established, simulate, plannedFor,
    });
    // Waterfall only past MID-side failures. An issuer decline would repeat on every MID.
    if (result.category !== "processor") break;
  }

  if (!result) {
    await reschedule(invoice.id, snapToDaytime(new Date(Date.now() + 10 * 60_000), tz));
    return 0;
  }
  await applyOutcome(invoice, sub, result, kind, plannedFor);
  return sent;
}

// ── Tick steps ────────────────────────────────────────────────────────────────

export async function createRenewalInvoices(): Promise<number> {
  const client = await pool.connect();
  let created = 0;
  try {
    await client.query("BEGIN");
    const { rows } = await client.query(
      `SELECT * FROM subscriptions WHERE status = 'active' AND current_period_end <= NOW()
       ORDER BY current_period_end LIMIT 200 FOR UPDATE SKIP LOCKED`
    );
    for (const sub of rows) {
      const step = sub.billing_interval === "year" ? "1 year" : "1 month";
      const periodStart = new Date(sub.current_period_end);
      const firstTry = snapToDaytime(new Date(Math.max(periodStart.getTime(), Date.now())), safeTimezone(sub.timezone));
      const { rowCount } = await client.query(
        `INSERT INTO invoices (subscription_id, period_start, period_end, amount, currency, next_attempt_at)
         VALUES ($1, $2, $2::timestamptz + $3::interval, $4, $5, $6)
         ON CONFLICT (subscription_id, period_start) DO NOTHING`,
        [sub.id, periodStart, step, sub.amount, sub.currency, firstTry]
      );
      await client.query(
        `UPDATE subscriptions
         SET current_period_start = current_period_end,
             current_period_end = current_period_end + $2::interval, updated_at = NOW()
         WHERE id = $1`,
        [sub.id, step]
      );
      created += rowCount ?? 0;
    }
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
  return created;
}

async function reconcilePending() {
  const { rows } = await pool.query(
    `SELECT a.*, i.id AS inv_id FROM payment_attempts a JOIN invoices i ON i.id = a.invoice_id
     WHERE a.status = 'pending' AND a.created_at < NOW() - INTERVAL '10 minutes' AND i.status = 'open'
     LIMIT 20`
  );
  if (!rows.length) return;
  const gr4vy = createGr4vyClient();
  for (const a of rows) {
    if (!a.gr4vy_transaction_id) continue;
    const tx: any = await gr4vy.transactions.get(a.gr4vy_transaction_id, getMerchantAccountId());
    const c = classify(tx);
    if (c.category === "pending") continue;
    await pool.query(
      `UPDATE payment_attempts SET status = $2, decline_category = $3, error_code = $4 WHERE id = $1`,
      [a.id, c.category === "approved" ? "approved" : "declined", c.category === "approved" ? null : c.category, tx.errorCode ?? null]
    );
    const { invoice, sub } = await loadContext(a.inv_id);
    await applyOutcome(invoice, sub, { ...c, attemptId: a.id, transactionId: tx.id, approvalUrl: null, errorCode: tx.errorCode ?? null }, a.kind);
  }
}

async function runDueAttempts(): Promise<{ attempts: number; stillDue: number }> {
  const { rows: [{ n: recent }] } = await pool.query(
    `SELECT COUNT(*)::int AS n FROM payment_attempts
     WHERE kind IN ('initial_mit', 'dunning_mit') AND created_at > NOW() - INTERVAL '5 minutes' AND NOT simulated`
  );
  // The cap protects issuers, so scenario-lab attempts (which never reach one) don't count toward it.
  const budget = { left: Math.max(0, billingConfig.maxAttemptsPer5Min - recent) };
  if (budget.left === 0) {
    inspect({
      kind: "decision", title: "Rate cap reached", outcome: "info",
      summary: `${recent} merchant-initiated attempts in the last 5 minutes (cap ${billingConfig.maxAttemptsPer5Min}). Due work waits for the next tick.`,
      rule: "Level 4 · No more than 12 attempts in 5 minutes", code: "backend/src/billing/engine.ts runDueAttempts()",
    });
    return { attempts: 0, stillDue: 0 };
  }

  // Claim due invoices with a short lease so a crashed tick doesn't strand them.
  const { rows: claimed } = await pool.query(
    `WITH due AS (
       SELECT id, next_attempt_at FROM invoices
       WHERE status = 'open' AND dunning_state IN ('none', 'retrying') AND next_attempt_at <= NOW()
       ORDER BY next_attempt_at LIMIT $1 FOR UPDATE SKIP LOCKED)
     UPDATE invoices i SET next_attempt_at = NOW() + INTERVAL '15 minutes', updated_at = NOW()
     FROM due WHERE i.id = due.id
     RETURNING i.id, due.next_attempt_at AS due`,
    [budget.left]
  );
  if (!claimed.length) return { attempts: 0, stillDue: 0 };

  const { rows: [run] } = await pool.query(`INSERT INTO billing_runs DEFAULT VALUES RETURNING id`);
  let attempts = 0;
  for (const [i, { id, due }] of claimed.entries()) {
    if (i > 0) await sleep(randomBetween(billingConfig.submitSpacingMinMs, billingConfig.submitSpacingMaxMs));
    try {
      attempts += await chargeInvoice(id, run.id, budget, due);
    } catch (err) {
      console.error(`[billing] invoice ${id} failed to process:`, err);
    }
  }
  const { rows: [{ n: stillDue }] } = await pool.query(
    `SELECT COUNT(*)::int AS n FROM invoices
     WHERE status = 'open' AND dunning_state IN ('none', 'retrying') AND next_attempt_at <= NOW()`
  );
  await pool.query(`UPDATE billing_runs SET finished_at = NOW(), attempts = $2, deferred = $3 WHERE id = $1`, [run.id, attempts, stillDue]);
  return { attempts, stillDue };
}

async function expireInvoices(): Promise<number> {
  const { rows } = await pool.query(
    `UPDATE invoices SET status = 'uncollectible', dunning_state = 'exhausted', next_attempt_at = NULL, updated_at = NOW()
     WHERE status = 'open' AND recovery_deadline < NOW()
     RETURNING id, subscription_id`
  );
  for (const r of rows) {
    await pool.query(
      `UPDATE subscriptions SET status = 'canceled', cancel_reason = 'payment_failed', canceled_at = NOW(), updated_at = NOW()
       WHERE id = $1 AND status <> 'canceled'`, [r.subscription_id]);
    await cancelOutreach(r.id);
    inspect({
      kind: "decision", title: "Written off", outcome: "declined", subscriptionId: r.subscription_id,
      summary: "The recovery window closed. The invoice is uncollectible and the subscription is canceled.",
      rule: "Level 1 · Recovery window", code: "backend/src/billing/engine.ts expireInvoices()",
    });
  }
  return rows.length;
}

// ── Loop ──────────────────────────────────────────────────────────────────────

let running = false;

export async function tick() {
  if (running) return { skipped: true };
  running = true;
  const client = await pool.connect();
  try {
    // One engine at a time across processes.
    const { rows: [{ locked }] } = await client.query(`SELECT pg_try_advisory_lock(727274) AS locked`);
    if (!locked) return { skipped: true };
    try {
      const renewals = await createRenewalInvoices();
      await reconcilePending();
      const { attempts, stillDue } = await runDueAttempts();
      const outreach = await sendDueOutreach();
      const expired = await expireInvoices();
      if (renewals || attempts || outreach || expired) {
        console.log(`[billing] tick: ${renewals} renewals, ${attempts} attempts, ${stillDue} deferred, ${outreach} messages, ${expired} written off`);
      }
      return { renewals, attempts, stillDue, outreach, expired };
    } finally {
      await client.query(`SELECT pg_advisory_unlock(727274)`);
    }
  } finally {
    client.release();
    running = false;
  }
}

let timer: NodeJS.Timeout | null = null;

export function startBillingEngine() {
  if (!billingConfig.enabled || timer) return;
  const every = billingConfig.tickSeconds * 1000;
  timer = setInterval(() => tick().catch((e) => console.error("[billing] tick failed:", e)), every);
  console.log(`  billing engine: every ${billingConfig.tickSeconds}s, MIDs: ${billingConfig.mids.join(", ") || "gr4vy Flow routing"}`);
}
