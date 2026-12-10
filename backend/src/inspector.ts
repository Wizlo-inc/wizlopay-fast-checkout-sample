// The inspector feed behind the "Inspect" drawer on every page: what this server just sent
// to gr4vy, what came back, what the billing engine decided and which code did it.
//
// In-memory and capped, because it is a teaching aid for local runs, not an audit log.
// Only on in the gr4vy sandbox, or when INSPECTOR_ENABLED=true.

export type InspectorKind = "request" | "decision" | "outreach" | "note";

export interface InspectorEvent {
  seq: number;
  at: string;
  kind: InspectorKind;
  title: string;
  /** One line in plain words. */
  summary?: string;
  /** Field → value pairs shown first; the rest lives in request/response. */
  highlights?: Record<string, unknown>;
  request?: unknown;
  response?: unknown;
  /** Rule from the dunning guidance, e.g. "Level 2 · Insufficient funds". */
  rule?: string;
  /** Source location, e.g. "backend/src/billing/policy.ts". */
  code?: string;
  outcome?: "ok" | "declined" | "failed" | "info";
  simulated?: boolean;
  subscriptionId?: string;
}

const MAX = 300;
const events: InspectorEvent[] = [];
let seq = 0;

export function inspectorEnabled() {
  return process.env.INSPECTOR_ENABLED === "true" || (process.env.GR4VY_ENVIRONMENT ?? "sandbox") === "sandbox";
}

export function inspect(e: Omit<InspectorEvent, "seq" | "at">) {
  if (!inspectorEnabled()) return;
  events.push({ ...e, seq: ++seq, at: new Date().toISOString() });
  if (events.length > MAX) events.splice(0, events.length - MAX);
}

export function inspectorEvents(after = 0, subscriptionId?: string) {
  return events.filter((e) => e.seq > after && (!subscriptionId || e.subscriptionId === subscriptionId));
}

/** The fields of a gr4vy transaction a developer reads first. */
export function txSummary(tx: any) {
  if (!tx) return undefined;
  return {
    id: tx.id,
    status: tx.status,
    amount: tx.amount,
    currency: tx.currency,
    paymentService: tx.paymentService ? { id: tx.paymentService.id, displayName: tx.paymentService.displayName } : undefined,
    paymentSource: tx.paymentSource,
    merchantInitiated: tx.merchantInitiated,
    isSubsequentPayment: tx.isSubsequentPayment,
    errorCode: tx.errorCode,
    rawResponseCode: tx.rawResponseCode,
    rawResponseDescription: tx.rawResponseDescription,
    isoResponseCode: tx.isoResponseCode,
    merchantAdviceCode: tx.merchantAdviceCode,
    approvalUrl: tx.paymentMethod?.approvalUrl ?? undefined,
  };
}
