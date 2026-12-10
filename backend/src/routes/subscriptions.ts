// Customer-facing subscription API, used by the account portal (public/account.html).
// The subscription ID in the link acts as the access key, like order IDs elsewhere in
// this sample. Put real customer authentication in front of this in production.

import { Router, Request, Response } from "express";
import pool from "../db";
import { createGr4vyClient, getMerchantAccountId } from "../gr4vy";
import { SUBSCRIPTION_PLANS } from "../products";
import { cancelSubscription, completeCardUpdate, replacePaymentMethod } from "../billing/subscriptions";

const router = Router();

const UUID = /^[0-9a-f-]{36}$/i;

function appUrl(req: Request) {
  return process.env.APP_URL || `${req.protocol}://${req.get("host")}`;
}

function fail(res: Response, err: any, fallback: string) {
  console.error(fallback, err);
  return res.status(err?.status ?? 502).json({ error: err?.status ? err.message : fallback });
}

router.get("/plans", (_req, res) => res.json(SUBSCRIPTION_PLANS));

router.get("/:id", async (req: Request, res: Response) => {
  if (!UUID.test(req.params.id)) return res.status(404).json({ error: "Not found" });
  const { rows: [sub] } = await pool.query(
    `SELECT s.id, s.plan_name, s.billing_interval, s.amount, s.currency, s.status, s.first_name, s.email,
            s.current_period_start, s.current_period_end, s.canceled_at, s.cancel_reason, s.timezone,
            pm.label AS card_label, pm.scheme AS card_scheme, pm.expiration_date AS card_expiry, pm.status AS card_status
     FROM subscriptions s LEFT JOIN billing_payment_methods pm ON pm.id = s.payment_method_id
     WHERE s.id = $1`, [req.params.id]);
  if (!sub) return res.status(404).json({ error: "Not found" });

  const { rows: [invoice] } = await pool.query(
    `SELECT id, amount, currency, period_start, dunning_state, recovery_deadline, last_decline, next_attempt_at, retry_count
     FROM invoices WHERE subscription_id = $1 AND status = 'open' ORDER BY period_start LIMIT 1`, [sub.id]);
  const { rows: messages } = await pool.query(
    `SELECT invoice_id, subject, body, sent_at FROM outreach_messages
     WHERE subscription_id = $1 AND channel = 'in_app' AND status = 'sent' ORDER BY sent_at DESC LIMIT 5`, [sub.id]);
  const { rows: invoices } = await pool.query(
    `SELECT id, period_start, period_end, amount, currency, status, paid_at
     FROM invoices WHERE subscription_id = $1 ORDER BY period_start DESC LIMIT 12`, [sub.id]);
  // Each charge the customer would see on a statement or in their banking app.
  const { rows: attempts } = await pool.query(
    `SELECT a.invoice_id, a.kind, a.status, a.decline_category, a.amount, COALESCE(a.planned_for, a.created_at) AS at, pm.label AS card_label
     FROM payment_attempts a LEFT JOIN billing_payment_methods pm ON pm.id = a.payment_method_id
     WHERE a.subscription_id = $1 AND a.invoice_id IS NOT NULL AND a.status <> 'failed'
     ORDER BY a.created_at`, [sub.id]);

  return res.json({ subscription: sub, openInvoice: invoice ?? null, messages, invoices, attempts });
});

// A fresh checkout session for Secure Fields on the "update card" form.
router.post("/:id/payment-method/session", async (req: Request, res: Response) => {
  if (!UUID.test(req.params.id)) return res.status(404).json({ error: "Not found" });
  try {
    const session = await createGr4vyClient().checkoutSessions.create(undefined, getMerchantAccountId());
    return res.json({ sessionId: session.id });
  } catch (err) {
    return fail(res, err, "Could not start card update");
  }
});

router.post("/:id/payment-method", async (req: Request, res: Response) => {
  const { checkoutSessionId } = req.body as { checkoutSessionId?: string };
  if (!UUID.test(req.params.id) || !checkoutSessionId) return res.status(400).json({ error: "checkoutSessionId is required" });
  try {
    const returnUrl = `${appUrl(req)}/api/subscriptions/${req.params.id}/return`;
    return res.json(await replacePaymentMethod(req.params.id, checkoutSessionId, returnUrl));
  } catch (err) {
    return fail(res, err, "Could not update the payment method");
  }
});

// Back from 3-D Secure during a card update.
router.get("/:id/return", async (req: Request, res: Response) => {
  const txId = String(req.query.transaction_id ?? "");
  const back = `/account.html?subscription_id=${encodeURIComponent(req.params.id)}`;
  if (!txId) return res.redirect(`${back}&card_update=declined`);
  try {
    const result = await completeCardUpdate(req.params.id, txId);
    return res.redirect(`${back}&card_update=${result.status}`);
  } catch (err) {
    console.error("Card update return failed:", err);
    return res.redirect(`${back}&card_update=declined`);
  }
});

router.post("/:id/cancel", async (req: Request, res: Response) => {
  if (!UUID.test(req.params.id)) return res.status(404).json({ error: "Not found" });
  const ok = await cancelSubscription(req.params.id);
  return ok ? res.json({ ok: true }) : res.status(409).json({ error: "Already canceled" });
});

export default router;
