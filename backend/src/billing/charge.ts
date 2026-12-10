// One authorization request to gr4vy, recorded in payment_attempts.

import pool from "../db";
import { createGr4vyClient, getMerchantAccountId } from "../gr4vy";
import { Classification, classify, isRiskSignal } from "./declines";
import { recordRiskSignal } from "./mids";
import { ScriptedAnswer, scriptedTransaction } from "./simulation";
import { inspect, txSummary } from "../inspector";

export type AttemptKind = "cit" | "initial_mit" | "dunning_mit";

export interface AttemptInput {
  kind: AttemptKind;
  /** null for a $0 card verification (no invoice is being paid). */
  invoiceId: string | null;
  subscriptionId: string;
  paymentMethodId: string;       // billing_payment_methods.id
  gr4vyPaymentMethodId: string;
  amount: number;
  currency: string;
  attemptNumber: number;
  mid: string | null;
  /** Whether a recurring series exists on this card (see billing_payment_methods.recurring_established). */
  recurringEstablished: boolean;
  runId?: string | null;
  redirectUrl?: string;
  /** Sandbox scenario lab: answer with this scripted issuer response instead of calling gr4vy. */
  simulate?: ScriptedAnswer | null;
  /** When the engine had scheduled this attempt (before any sandbox skip-ahead). */
  plannedFor?: Date | null;
}

export interface AttemptResult extends Classification {
  attemptId: string;
  transactionId: string | null;
  approvalUrl: string | null;
  errorCode: string | null;
}

type CreateTransaction = (body: any) => Promise<any>;
let createTransaction: CreateTransaction = (body) =>
  createGr4vyClient().transactions.create(body, getMerchantAccountId());

/** Integration tests swap the gr4vy call for a stub; nothing else in the engine is faked. */
export function setTransactionCreatorForTests(fn: CreateTransaction | null) {
  createTransaction = fn ?? ((body) => createGr4vyClient().transactions.create(body, getMerchantAccountId()));
}

export async function submitAttempt(a: AttemptInput): Promise<AttemptResult> {
  const merchantInitiated = a.kind !== "cit";
  let tx: any = null;
  let classification: Classification;
  const simulated = !!a.simulate;
  const request = {
        amount: a.amount,
        currency: a.currency,
        // amount 0 = card verification: authorizes nothing, but starts the stored-credential series.
        intent: a.amount === 0 ? "authorize" : "capture",
        paymentMethod: {
          method: "id",
          id: a.gr4vyPaymentMethodId,
          ...(a.redirectUrl ? { redirectUrl: a.redirectUrl } : {}),
        },
        // Stored-credential flags. A customer-present payment starts (or restarts) the
        // recurring series; renewals and retries are merchant-initiated subsequent payments
        // in that series. Without a series on this card, present the MIT as card-on-file.
        paymentSource: !merchantInitiated || a.recurringEstablished ? "recurring" : "card_on_file",
        merchantInitiated,
        isSubsequentPayment: merchantInitiated,
        ...(a.mid ? { paymentServiceId: a.mid } : {}),
        externalIdentifier: a.invoiceId ? `inv-${a.invoiceId}-${a.kind}-${a.attemptNumber}` : `verify-${a.paymentMethodId}`,
        metadata: {
          subscription_id: a.subscriptionId,
          invoice_id: a.invoiceId ?? "",
          attempt_kind: a.kind,
          attempt_number: String(a.attemptNumber),
        },
      };

  try {
    if (a.simulate === "mid_down") throw new Error(`Simulated: payment service ${a.mid} is unavailable`);
    tx = a.simulate
      ? scriptedTransaction(a.simulate, a.amount, a.currency, a.mid)
      : await createTransaction(request);
    classification = classify(tx);
  } catch (err: any) {
    // API-level failure (e.g. connection unavailable). The issuer never saw it.
    let detail = err?.message ?? String(err);
    try { detail = JSON.parse(err.body).details?.[0]?.message ?? detail; } catch { /* not JSON */ }
    console.error(`[billing] transaction create failed (${a.kind}, mid ${a.mid ?? "flow"}): ${detail}`);
    classification = { category: "processor", reason: String(detail).slice(0, 160) };
  }

  const status =
    classification.category === "approved" ? "approved" :
    classification.category === "pending" ? "pending" :
    classification.category === "processor" ? "failed" : "declined";

  const { rows } = await pool.query(
    `INSERT INTO payment_attempts
       (invoice_id, subscription_id, payment_method_id, kind, attempt_number, mid, amount, status,
        decline_category, error_code, raw_response_code, iso_response_code, merchant_advice_code,
        gr4vy_transaction_id, run_id, simulated, planned_for)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)
     RETURNING id`,
    [
      a.invoiceId, a.subscriptionId, a.paymentMethodId, a.kind, a.attemptNumber, a.mid, a.amount, status,
      classification.category === "approved" ? null : classification.category,
      tx?.errorCode ?? null, tx?.rawResponseCode ?? null, tx?.isoResponseCode ?? null, tx?.merchantAdviceCode ?? null,
      tx?.id ?? null, a.runId ?? null, simulated, a.plannedFor ?? null,
    ]
  );

  const label = { cit: "Customer payment", initial_mit: "Renewal", dunning_mit: `Dunning retry ${a.attemptNumber}` }[a.kind];
  inspect({
    kind: "request",
    title: `${label} · ${a.amount === 0 ? "$0 card check" : new Intl.NumberFormat("en-US", { style: "currency", currency: a.currency }).format(a.amount / 100)}`,
    summary: simulated
      ? `Scripted issuer answer "${a.simulate}" (gr4vy not called) → ${classification.category}`
      : `POST /transactions → ${tx?.status ?? "error"} → ${classification.category}`,
    highlights: {
      paymentSource: request.paymentSource, merchantInitiated: request.merchantInitiated,
      isSubsequentPayment: request.isSubsequentPayment, paymentServiceId: a.mid ?? "gr4vy Flow decides",
      category: classification.category, reason: classification.reason,
    },
    request, response: simulated ? tx : (txSummary(tx) ?? { error: classification.reason }),
    rule: "Level 2 · classify the response before deciding",
    code: "backend/src/billing/charge.ts → declines.ts classify()",
    outcome: classification.category === "approved" ? "ok" : classification.category === "processor" ? "failed" : "declined",
    simulated, subscriptionId: a.subscriptionId,
  });

  if (isRiskSignal(classification.category)) await recordRiskSignal(a.mid);
  if (classification.category === "approved" && !merchantInitiated) {
    await pool.query(`UPDATE billing_payment_methods SET recurring_established = TRUE WHERE id = $1`, [a.paymentMethodId]);
  }

  return {
    ...classification,
    attemptId: rows[0].id,
    transactionId: tx?.id ?? null,
    approvalUrl: tx?.paymentMethod?.approvalUrl ?? null,
    errorCode: tx?.errorCode ?? null,
  };
}
