// Level 2: classify every gr4vy transaction outcome so the retry decision depends on
// why it failed, not just that it failed.
//
// gr4vy normalises connector responses into `error_code`, and passes the scheme's own
// signals through as `iso_response_code` and `merchant_advice_code`. The scheme signals
// win: gr4vy's docs say to check them before retrying, even when the error_code looks
// retriable (e.g. Visa R0/R1/R3 or Mastercard MAC 21 = the cardholder stopped payments).

export type DeclineCategory =
  | "approved"
  | "pending"            // still processing; reconcile later, don't retry
  | "insufficient_funds" // valid card, no money right now → retry around payday
  | "soft"               // temporary issuer condition → spaced retries
  | "velocity"           // card velocity limit hit → slow retries, counts toward the circuit breaker
  | "processor"          // the MID/connection failed, the issuer never decided → another MID may work
  | "hard"               // the card must not be charged again → stop, ask for a new card
  | "fraud"              // suspected fraud → stop, counts toward the circuit breaker
  | "customer_action";   // needs the cardholder present (3DS, CVV, address) → stop MIT retries

export interface TransactionOutcome {
  status?: string | null;
  errorCode?: string | null;
  rawResponseCode?: string | null;
  rawResponseDescription?: string | null;
  isoResponseCode?: string | null;
  merchantAdviceCode?: string | null;
}

export interface Classification {
  category: DeclineCategory;
  reason: string;
}

const SUCCESS = new Set(["authorization_succeeded", "capture_succeeded", "capture_pending"]);
const PENDING = new Set(["processing"]);

// Mastercard merchant advice codes (Visa sends equivalents through the ISO code).
const MAC_HARD = new Set(["01", "03", "21", "40", "41"]); // 01 new account info, 03 do not try again, 21 payment cancelled
const MAC_SOFT = new Set(["02", "24", "25", "26", "27", "28", "29", "30"]); // try again later

const ISO_STOP_PAYMENT = new Set(["R0", "R1", "R3"]);
const ISO_HARD = new Set(["04", "07", "12", "14", "15", "41", "43", "46", "54", "57", "62", "78"]);
const ISO_FRAUD = new Set(["34", "59"]);
const ISO_VELOCITY = new Set(["61", "65"]);
const ISO_INSUFFICIENT = new Set(["51"]);
const ISO_CUSTOMER = new Set(["1A", "55", "82", "N7"]);

const CODE_HARD = new Set([
  "canceled_payment_method", "expired_payment_method", "incorrect_expiry_date",
  "refused_transaction", "unknown_payment_method", "unrecognised_payment_method",
  "unsupported_payment_method", "invalid_payment_method", "unsupported_transaction",
  "unsupported_scheme", "unrecognised_scheme",
]);
const CODE_CUSTOMER = new Set([
  "requires_buyer_authentication", "incorrect_cvv", "missing_cvv",
  "incorrect_billing_address", "missing_billing_address", "invalid_billing_address",
  "failed_buyer_approval", "incomplete_buyer_approval",
]);
const CODE_PROCESSOR = new Set([
  "service_error", "service_network_error", "service_rate_limit", "internal_error",
  "invalid_service_configuration", "invalid_service_credentials", "invalid_service_response",
  "invalid_service_request", "insufficient_service_permissions", "unknown_service_resource",
  "service_resource_conflict", "unexpected_state", "invalid_operation",
  "unsupported_country", "unsupported_currency", "incorrect_country", "incorrect_currency",
  "invalid_amount", "all_attempts_skipped", "flow_decline",
]);

const VELOCITY_TEXT = /velocity|frequency limit|exceeds? (withdrawal|activity)|too many/i;

export function classify(o: TransactionOutcome): Classification {
  const status = o.status ?? "";
  if (SUCCESS.has(status)) return { category: "approved", reason: status };
  if (PENDING.has(status)) return { category: "pending", reason: status };
  // A merchant-initiated charge can't complete a 3DS challenge.
  if (status === "buyer_approval_pending") return { category: "customer_action", reason: "buyer_approval_pending" };

  const mac = (o.merchantAdviceCode ?? "").trim();
  const iso = (o.isoResponseCode ?? "").trim().toUpperCase();
  const code = (o.errorCode ?? "").trim();

  if (MAC_HARD.has(mac)) return { category: "hard", reason: `merchant_advice_code ${mac}` };
  if (ISO_STOP_PAYMENT.has(iso)) return { category: "hard", reason: `iso ${iso} (stop payment)` };
  if (code === "suspected_fraud" || ISO_FRAUD.has(iso)) return { category: "fraud", reason: code || `iso ${iso}` };
  if (ISO_VELOCITY.has(iso) || VELOCITY_TEXT.test(o.rawResponseDescription ?? "")) {
    return { category: "velocity", reason: iso ? `iso ${iso}` : "velocity" };
  }
  if (code === "insufficient_funds" || ISO_INSUFFICIENT.has(iso)) return { category: "insufficient_funds", reason: code || `iso ${iso}` };
  if (ISO_HARD.has(iso)) return { category: "hard", reason: `iso ${iso}` };
  if (CODE_HARD.has(code)) return { category: "hard", reason: code };
  if (ISO_CUSTOMER.has(iso) || CODE_CUSTOMER.has(code)) return { category: "customer_action", reason: code || `iso ${iso}` };
  if (CODE_PROCESSOR.has(code)) return { category: "processor", reason: code };
  if (code === "timeout") {
    // The PSP may have charged the card. Never fail over to another MID on a timeout.
    return { category: "soft", reason: "timeout" };
  }
  if (MAC_SOFT.has(mac)) return { category: "soft", reason: `merchant_advice_code ${mac}` };
  return { category: "soft", reason: code || iso || status || "declined" };
}

/** Categories after which the card itself must never be charged again by the engine. */
export function blocksPaymentMethod(c: DeclineCategory): boolean {
  return c === "hard" || c === "fraud" || c === "customer_action";
}

/** Responses that count toward the per-MID circuit breaker. */
export function isRiskSignal(c: DeclineCategory): boolean {
  return c === "fraud" || c === "velocity";
}
