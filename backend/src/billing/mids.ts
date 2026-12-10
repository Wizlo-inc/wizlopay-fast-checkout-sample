// MID routing and the circuit breaker.
//
// A "MID" here is a gr4vy payment service (connection) ID. Passing `payment_service_id`
// on a transaction makes gr4vy skip Flow routing and use that connection only, which is
// what keeps a dunning attempt on exactly one MID.
//
// - Renewal (initial MIT): waterfall mid1 → mid2 → mid3, but only past MID-side failures.
//   An issuer decline ends the waterfall: the issuer would say the same thing on every MID.
// - Dunning retry: one MID per attempt, rotated across the inventory so low-probability
//   retry volume isn't concentrated on a single MID.

import pool from "../db";
import { billingConfig } from "./config";

export function waterfallOrder(mids: string[], paused: Set<string>): string[] {
  return mids.filter((m) => !paused.has(m));
}

function hash(s: string): number {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return h;
}

/**
 * The MID for dunning retry `attemptNumber` (1-based) of an invoice.
 * Returns null when no MIDs are configured (gr4vy Flow routes), undefined when every MID is paused.
 */
export function pickDunningMid(mids: string[], paused: Set<string>, invoiceId: string, attemptNumber: number): string | null | undefined {
  if (!mids.length) return null;
  const start = hash(invoiceId) % mids.length; // spread invoices across MIDs
  for (let i = 0; i < mids.length; i++) {
    const mid = mids[(start + attemptNumber + i) % mids.length];
    if (!paused.has(mid)) return mid;
  }
  return undefined;
}

export async function pausedMids(): Promise<{ paused: Set<string>; resumesAt: Date | null }> {
  const { rows } = await pool.query(
    `SELECT mid, MAX(paused_until) AS until FROM mid_circuit_breakers
     WHERE paused_until > NOW() GROUP BY mid`
  );
  const paused = new Set<string>(rows.map((r) => r.mid));
  const resumesAt = rows.length ? new Date(Math.min(...rows.map((r) => new Date(r.until).getTime()))) : null;
  return { paused, resumesAt };
}

/** Called after a fraud/velocity response. Trips the breaker when the rolling count exceeds the threshold. */
export async function recordRiskSignal(mid: string | null): Promise<boolean> {
  const key = mid ?? "gr4vy-flow";
  const { rows } = await pool.query(
    `SELECT COUNT(*)::int AS n FROM payment_attempts
     WHERE COALESCE(mid, 'gr4vy-flow') = $1
       AND decline_category IN ('fraud', 'velocity')
       AND created_at > NOW() - make_interval(mins => $2)`,
    [key, billingConfig.breakerWindowMinutes]
  );
  if (rows[0].n <= billingConfig.breakerThreshold) return false;

  const { rowCount } = await pool.query(
    `INSERT INTO mid_circuit_breakers (mid, reason, paused_until)
     SELECT $1, $2, NOW() + make_interval(hours => $3)
     WHERE NOT EXISTS (SELECT 1 FROM mid_circuit_breakers WHERE mid = $1 AND paused_until > NOW())`,
    [key, `${rows[0].n} fraud/velocity responses in ${billingConfig.breakerWindowMinutes} min`, billingConfig.breakerPauseHours]
  );
  if (rowCount) console.warn(`[billing] circuit breaker tripped on ${key}: retries paused for ${billingConfig.breakerPauseHours}h`);
  return !!rowCount;
}
