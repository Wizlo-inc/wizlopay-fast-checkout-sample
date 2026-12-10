// Subscription lifecycle: start from a paid checkout order, swap the card, cancel.

import pool from "../db";
import { createGr4vyClient, getMerchantAccountId } from "../gr4vy";
import { findPlan } from "../products";
import { safeTimezone } from "./schedule";
import { AttemptResult, submitAttempt } from "./charge";
import { applyOutcome } from "./engine";
import { cancelOutreach } from "./outreach";
import { billingConfig } from "./config";
import { pausedMids, waterfallOrder } from "./mids";

/** Best effort: a network token can turn raw-PAN hard declines into retryable soft declines. */
async function provisionNetworkToken(billingPmId: string, gr4vyPmId: string) {
  let status = "failed";
  try {
    const token = await createGr4vyClient().paymentMethods.networkTokens.create(
      { merchantInitiated: true, isSubsequentPayment: true }, gr4vyPmId, getMerchantAccountId());
    status = token.status ?? "active";
  } catch (err: any) {
    status = err?.statusCode === 400 || err?.statusCode === 404 ? "unavailable" : "failed";
  }
  await pool.query(`UPDATE billing_payment_methods SET network_token_status = $2 WHERE id = $1`, [billingPmId, status]);
}

export async function insertPaymentMethod(buyerExternalId: string, pm: any, recurringEstablished = false): Promise<string> {
  const { rows: [row] } = await pool.query(
    `INSERT INTO billing_payment_methods (buyer_external_id, gr4vy_payment_method_id, label, scheme, expiration_date, recurring_established)
     VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
    [buyerExternalId, pm.id, pm.label ?? null, pm.scheme ?? null, pm.expirationDate ?? null, recurringEstablished]
  );
  provisionNetworkToken(row.id, pm.id).catch(() => {});
  return row.id;
}

/**
 * Called once a checkout transaction for a plan succeeds. The checkout payment pays the
 * first period, and is recorded as a customer-initiated attempt ("fresh" traffic).
 * Idempotent per order.
 */
export async function startSubscriptionFromOrder(orderId: string, tx: any): Promise<string | null> {
  const { rows: [order] } = await pool.query(`SELECT * FROM orders WHERE id = $1`, [orderId]);
  if (!order || order.subscription_id) return order?.subscription_id ?? null;
  const plan = findPlan(order.product_id);
  if (!plan || !plan.interval || !plan.tier) return null;
  if (!tx.paymentMethod?.id) {
    console.warn(`[billing] order ${orderId} paid for ${plan.id} without a stored payment method — no subscription created`);
    return null;
  }

  // The checkout payment was a customer-initiated `recurring` payment: the series exists.
  const pmId = await insertPaymentMethod(order.buyer_external_id, tx.paymentMethod, true);
  const step = plan.interval === "year" ? "1 year" : "1 month";
  const { rows: [sub] } = await pool.query(
    `INSERT INTO subscriptions
       (buyer_external_id, email, first_name, mobile, timezone, plan_id, plan_name, billing_interval, tier,
        amount, currency, payment_method_id, current_period_start, current_period_end, source_order_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12, NOW(), NOW() + $13::interval, $14)
     RETURNING *`,
    [order.buyer_external_id, order.email, order.first_name, order.mobile, safeTimezone(order.timezone),
     plan.id, plan.name, plan.interval, plan.tier, plan.amount, plan.currency, pmId, step, orderId]
  );
  const { rows: [inv] } = await pool.query(
    `INSERT INTO invoices (subscription_id, period_start, period_end, amount, currency, status, paid_at)
     VALUES ($1, $2, $3, $4, $5, 'paid', NOW()) RETURNING id`,
    [sub.id, sub.current_period_start, sub.current_period_end, plan.amount, plan.currency]
  );
  await pool.query(
    `INSERT INTO payment_attempts (invoice_id, subscription_id, payment_method_id, kind, attempt_number, amount, status, gr4vy_transaction_id, mid)
     VALUES ($1, $2, $3, 'cit', 0, $4, 'approved', $5, $6)`,
    [inv.id, sub.id, pmId, plan.amount, tx.id, tx.paymentService?.id ?? null]
  );
  await pool.query(`UPDATE orders SET subscription_id = $2 WHERE id = $1`, [orderId, sub.id]);
  return sub.id;
}

export interface CardUpdateResult {
  status: "saved" | "paid" | "declined" | "requires_action";
  approvalUrl?: string;
  message?: string;
}

/**
 * The customer gave us a new card. The old card is treated like a hard decline: it is
 * deactivated at once so no scheduled job can pick it again. Any open invoice is then
 * charged on the new card right away, as a customer-initiated payment.
 */
export async function replacePaymentMethod(subscriptionId: string, checkoutSessionId: string, returnUrl: string): Promise<CardUpdateResult> {
  const { rows: [sub] } = await pool.query(`SELECT * FROM subscriptions WHERE id = $1`, [subscriptionId]);
  if (!sub) throw Object.assign(new Error("Subscription not found"), { status: 404 });
  if (sub.status === "canceled") throw Object.assign(new Error("Subscription is canceled"), { status: 409 });

  const gr4vy = createGr4vyClient();
  const pm: any = await gr4vy.paymentMethods.create(
    { method: "checkout-session", id: checkoutSessionId, buyerExternalIdentifier: sub.buyer_external_id },
    getMerchantAccountId()
  );
  return adoptPaymentMethod(sub, pm, returnUrl);
}

/** Swap in an already-vaulted gr4vy payment method (separate from vaulting so it can be tested). */
export async function adoptPaymentMethod(sub: any, pm: { id: string; label?: string; scheme?: string; expirationDate?: string }, returnUrl: string): Promise<CardUpdateResult> {
  const newPmId = await insertPaymentMethod(sub.buyer_external_id, pm);

  await pool.query(
    `UPDATE billing_payment_methods
     SET status = 'replaced', deactivated_reason = 'customer_updated', deactivated_at = NOW()
     WHERE buyer_external_id = $1 AND id <> $2 AND status = 'active'`,
    [sub.buyer_external_id, newPmId]
  );
  await pool.query(`UPDATE subscriptions SET payment_method_id = $2, updated_at = NOW() WHERE id = $1`, [sub.id, newPmId]);

  const { rows: [invoice] } = await pool.query(
    `SELECT * FROM invoices WHERE subscription_id = $1 AND status = 'open' ORDER BY period_start LIMIT 1`, [sub.id]);
  // Customer present: route like a fresh payment (first available MID, or gr4vy Flow).
  const { paused } = await pausedMids();
  const mid = waterfallOrder(billingConfig.mids, paused)[0] ?? null;

  // Pay what's owed now, or — with nothing owed — verify the card for $0. Either way the
  // customer-initiated `recurring` payment starts the series later renewals reference
  // (connections such as Stripe refuse a merchant-initiated charge on a card without one).
  const result: AttemptResult = await submitAttempt({
    kind: "cit", invoiceId: invoice?.id ?? null, subscriptionId: sub.id, paymentMethodId: newPmId,
    gr4vyPaymentMethodId: pm.id, amount: invoice?.amount ?? 0, currency: invoice?.currency ?? sub.currency,
    attemptNumber: invoice?.retry_count ?? 0, mid, redirectUrl: returnUrl, recurringEstablished: false,
  });

  const fresh = { ...sub, payment_method_id: newPmId };
  if (result.category === "customer_action" && result.approvalUrl) {
    // 3-D Secure: the customer is here, so send them through it.
    return { status: "requires_action", approvalUrl: result.approvalUrl };
  }
  if (!invoice) {
    if (result.category === "approved") return { status: "saved" };
    await pool.query(
      `UPDATE billing_payment_methods SET status = 'hard_declined', deactivated_reason = $2, deactivated_at = NOW() WHERE id = $1`,
      [newPmId, `verification_${result.category}: ${result.reason}`]);
    // Put the previous card back only if it was merely replaced (never a declined one).
    await pool.query(
      `UPDATE subscriptions SET payment_method_id = (
         SELECT id FROM billing_payment_methods WHERE id = $2 AND status = 'replaced' AND deactivated_reason = 'customer_updated')
       WHERE id = $1 AND EXISTS (SELECT 1 FROM billing_payment_methods WHERE id = $2 AND status = 'replaced')`,
      [sub.id, sub.payment_method_id]);
    await pool.query(
      `UPDATE billing_payment_methods SET status = 'active', deactivated_reason = NULL, deactivated_at = NULL
       WHERE id = $1 AND status = 'replaced' AND deactivated_reason = 'customer_updated'`, [sub.payment_method_id]);
    return { status: "declined", message: declineMessage(result.category) };
  }
  await applyOutcome(invoice, fresh, result, "cit");
  if (result.category === "approved") return { status: "paid" };
  return { status: "declined", message: declineMessage(result.category) };
}

/** After a 3-D Secure redirect from the portal. */
export async function completeCardUpdate(subscriptionId: string, transactionId: string): Promise<CardUpdateResult> {
  const { rows: [attempt] } = await pool.query(
    `SELECT * FROM payment_attempts WHERE subscription_id = $1 AND gr4vy_transaction_id = $2`, [subscriptionId, transactionId]);
  if (!attempt) throw Object.assign(new Error("Unknown transaction"), { status: 404 });
  const tx: any = await createGr4vyClient().transactions.get(transactionId, getMerchantAccountId());
  const { classify } = await import("./declines");
  const c = classify(tx);
  await pool.query(
    `UPDATE payment_attempts SET status = $2, decline_category = $3, error_code = $4 WHERE id = $1`,
    [attempt.id, c.category === "approved" ? "approved" : "declined", c.category === "approved" ? null : c.category, tx.errorCode ?? null]);
  if (c.category === "approved") {
    await pool.query(`UPDATE billing_payment_methods SET recurring_established = TRUE WHERE id = $1`, [attempt.payment_method_id]);
  }
  if (!attempt.invoice_id) {
    return c.category === "approved" ? { status: "saved" } : { status: "declined", message: declineMessage(c.category) };
  }
  const { rows: [invoice] } = await pool.query(`SELECT * FROM invoices WHERE id = $1`, [attempt.invoice_id]);
  const { rows: [sub] } = await pool.query(`SELECT * FROM subscriptions WHERE id = $1`, [subscriptionId]);
  if (invoice.status === "open") {
    await applyOutcome(invoice, sub, { ...c, attemptId: attempt.id, transactionId, approvalUrl: null, errorCode: tx.errorCode ?? null }, "cit");
  }
  return c.category === "approved" ? { status: "paid" } : { status: "declined", message: declineMessage(c.category) };
}

function declineMessage(category: string): string {
  switch (category) {
    case "insufficient_funds": return "Your bank declined this card for insufficient funds. We'll try it again around your next payday, or you can use another card.";
    case "hard":
    case "fraud": return "Your bank declined this card. Please use a different card.";
    case "customer_action": return "Your bank needs extra verification for this card. Please try again or use a different card.";
    default: return "Your bank declined this payment. We'll retry automatically, or you can use a different card.";
  }
}

export async function cancelSubscription(subscriptionId: string) {
  const { rows } = await pool.query(
    `UPDATE subscriptions SET status = 'canceled', cancel_reason = 'customer_request', canceled_at = NOW(), updated_at = NOW()
     WHERE id = $1 AND status <> 'canceled' RETURNING id`, [subscriptionId]);
  if (!rows.length) return false;
  const { rows: open } = await pool.query(
    `UPDATE invoices SET status = 'uncollectible', next_attempt_at = NULL, updated_at = NOW()
     WHERE subscription_id = $1 AND status = 'open' RETURNING id`, [subscriptionId]);
  for (const inv of open) await cancelOutreach(inv.id);
  return true;
}
