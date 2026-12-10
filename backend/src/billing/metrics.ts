// Level 4: what we watch. Every query reads payment_attempts, which holds one row per
// authorization request — the issuer's denominator, not just the recoveries.

import pool from "../db";
import { billingConfig } from "./config";

const MIT = `('initial_mit', 'dunning_mit')`;
// Scenario-lab attempts answer from a script, not an issuer: they stay out of health metrics.
const PA = `(SELECT * FROM payment_attempts WHERE NOT simulated)`;
const REAL_SUBS = `(SELECT * FROM subscriptions WHERE simulation IS NULL)`;

export async function billingMetrics(days = 7) {
  const p = [days];
  const since = `NOW() - make_interval(days => $1)`;

  const [waterfall, views, byKind, retryEvents, spikes, hardRetries, risk, hours, byMid, breakers, tokens, outreach, subs, dunning] =
    await Promise.all([
      // Retry waterfall: attempt 0 is the renewal, 1..n are dunning retries.
      pool.query(
        `SELECT attempt_number, COUNT(*)::int AS attempts, COUNT(*) FILTER (WHERE status = 'approved')::int AS approved
         FROM ${PA} pa WHERE kind IN ${MIT} AND created_at > ${since}
         GROUP BY attempt_number ORDER BY attempt_number`, p),

      // Merchant view (recoveries / invoices in dunning) vs issuer view (approvals / dunning attempts).
      pool.query(
        `WITH d AS (SELECT * FROM invoices WHERE recovery_deadline IS NOT NULL AND created_at > ${since}
                     AND subscription_id IN (SELECT id FROM ${REAL_SUBS} rs))
         SELECT (SELECT COUNT(*) FROM d)::int AS entered,
                (SELECT COUNT(*) FROM d WHERE status = 'paid')::int AS recovered,
                (SELECT COUNT(*) FROM ${PA} a JOIN d ON d.id = a.invoice_id WHERE a.kind = 'dunning_mit')::int AS dunning_attempts,
                (SELECT COUNT(*) FROM ${PA} a JOIN d ON d.id = a.invoice_id WHERE a.kind = 'dunning_mit' AND a.status = 'approved')::int AS dunning_approved`, p),

      // Approval by traffic type. "cit" is fresh, customer-present traffic.
      pool.query(
        `SELECT kind, COUNT(*)::int AS attempts, COUNT(*) FILTER (WHERE status = 'approved')::int AS approved
         FROM ${PA} pa WHERE created_at > ${since} GROUP BY kind`, p),

      // Retry events: every attempt on an invoice after its first failure.
      pool.query(
        `SELECT COUNT(*) FILTER (WHERE a.kind = 'dunning_mit')::int AS machine,
                COUNT(*) FILTER (WHERE a.kind = 'cit')::int AS customer
         FROM ${PA} a JOIN invoices i ON i.id = a.invoice_id
         WHERE i.recovery_deadline IS NOT NULL AND a.kind IN ('dunning_mit', 'cit') AND a.created_at > ${since}`, p),

      // Windows of 5 minutes holding more than the cap of merchant-initiated attempts (target: 0).
      pool.query(
        `SELECT COUNT(*)::int AS n FROM (
           SELECT COUNT(*) OVER (ORDER BY created_at RANGE BETWEEN CURRENT ROW AND INTERVAL '5 minutes' FOLLOWING) AS w
           FROM ${PA} pa WHERE kind IN ${MIT} AND created_at > ${since}) x
         WHERE w > ${billingConfig.maxAttemptsPer5Min}`, p),

      // Attempts sent to a card after it was hard-declined (target: 0).
      pool.query(
        `SELECT COUNT(*)::int AS n FROM ${PA} a
         WHERE a.kind IN ${MIT} AND a.created_at > ${since} AND EXISTS (
           SELECT 1 FROM ${PA} h WHERE h.payment_method_id = a.payment_method_id
             AND h.decline_category IN ('hard', 'fraud', 'customer_action') AND h.created_at < a.created_at)`, p),

      // Fraud / velocity responses per MID, last 24h, split fresh vs machine-initiated.
      pool.query(
        `SELECT COALESCE(mid, 'gr4vy-flow') AS mid,
                COUNT(*) FILTER (WHERE decline_category = 'fraud')::int AS fraud,
                COUNT(*) FILTER (WHERE decline_category = 'velocity')::int AS velocity,
                COUNT(*) FILTER (WHERE decline_category IN ('fraud','velocity') AND kind = 'cit')::int AS fresh
         FROM ${PA} pa WHERE created_at > NOW() - INTERVAL '24 hours'
           AND decline_category IN ('fraud', 'velocity')
         GROUP BY 1 ORDER BY 2 DESC`),

      // When MIT attempts go out (UTC hour) and how many land in the first minute of an hour.
      pool.query(
        `SELECT EXTRACT(HOUR FROM created_at AT TIME ZONE 'UTC')::int AS hour, COUNT(*)::int AS n,
                COUNT(*) FILTER (WHERE EXTRACT(MINUTE FROM created_at) = 0)::int AS on_the_hour
         FROM ${PA} pa WHERE kind IN ${MIT} AND created_at > ${since}
         GROUP BY 1 ORDER BY 1`, p),

      pool.query(
        `SELECT COALESCE(mid, 'gr4vy-flow') AS mid, kind, COUNT(*)::int AS attempts,
                COUNT(*) FILTER (WHERE status = 'approved')::int AS approved
         FROM ${PA} pa WHERE created_at > ${since} GROUP BY 1, 2 ORDER BY 1, 2`, p),

      pool.query(
        `SELECT mid, reason, tripped_at, paused_until, paused_until > NOW() AS active
         FROM mid_circuit_breakers WHERE mid NOT LIKE 'sim-%' ORDER BY tripped_at DESC LIMIT 20`),

      pool.query(
        `SELECT COUNT(*)::int AS total, COUNT(*) FILTER (WHERE network_token_status = 'active')::int AS tokenized
         FROM billing_payment_methods WHERE status = 'active' AND gr4vy_payment_method_id NOT LIKE 'sim-%'`),

      pool.query(
        `SELECT channel, status, COUNT(*)::int AS n FROM outreach_messages
         WHERE created_at > ${since} AND subscription_id IN (SELECT id FROM ${REAL_SUBS} rs) GROUP BY 1, 2 ORDER BY 1, 2`, p),

      pool.query(`SELECT status, COUNT(*)::int AS n FROM ${REAL_SUBS} rs GROUP BY 1`),
      pool.query(`SELECT dunning_state, COUNT(*)::int AS n FROM invoices WHERE status = 'open'
         AND subscription_id IN (SELECT id FROM ${REAL_SUBS} rs) GROUP BY 1`),
    ]);

  const v = views.rows[0];
  const rate = (a: number, b: number) => (b ? a / b : null);
  const kinds = Object.fromEntries(byKind.rows.map((r) => [r.kind, { ...r, rate: rate(r.approved, r.attempts) }]));
  const re = retryEvents.rows[0];

  return {
    windowDays: days,
    recovery: {
      enteredDunning: v.entered,
      recovered: v.recovered,
      merchantRecoveryRate: rate(v.recovered, v.entered),
      dunningAttempts: v.dunning_attempts,
      issuerSuccessRate: rate(v.dunning_approved, v.dunning_attempts),
    },
    retryWaterfall: waterfall.rows.map((r) => ({ ...r, rate: rate(r.approved, r.attempts) })),
    approvalByKind: kinds,
    machineInitiatedShareOfRetries: rate(re.machine, re.machine + re.customer),
    monitors: {
      batchWindowsOverCap: spikes.rows[0].n,
      retriesAfterHardDecline: hardRetries.rows[0].n,
      cap: billingConfig.maxAttemptsPer5Min,
    },
    riskByMid: risk.rows,
    attemptsByUtcHour: hours.rows,
    approvalByMid: byMid.rows.map((r) => ({ ...r, rate: rate(r.approved, r.attempts) })),
    circuitBreakers: breakers.rows,
    networkTokenCoverage: rate(tokens.rows[0].tokenized, tokens.rows[0].total),
    outreach: outreach.rows,
    subscriptions: Object.fromEntries(subs.rows.map((r) => [r.status, r.n])),
    openInvoices: Object.fromEntries(dunning.rows.map((r) => [r.dunning_state, r.n])),
  };
}
