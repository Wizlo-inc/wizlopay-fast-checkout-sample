// Scenario lab (sandbox only). A scenario creates subscriptions whose renewal is due now
// and, for most scenarios, scripts what the issuer answers. Everything after the answer is
// the real engine: classification, policy, MID routing, breaker, outreach, write-off.
//
// Scripted answers use the same fields gr4vy returns (error_code, ISO response code,
// merchant advice code), so they go through classify() exactly like real responses.
// They never reach gr4vy, are flagged `simulated`, and are left out of the health metrics.

export type ScriptedAnswer = "approved" | "insufficient_funds" | "soft" | "lost_card" | "do_not_retry" | "velocity" | "fraud" | "mid_down";

export interface Simulation {
  scenario: string;
  script: ScriptedAnswer[];
  cursor: number;
  /** Simulated MIDs, so waterfall and rotation are visible with any real MID setup. */
  mids: string[];
}

/** What a gr4vy transaction looks like for each scripted answer. */
export function scriptedTransaction(answer: ScriptedAnswer, amount: number, currency: string, mid: string | null) {
  const base = {
    id: null,
    amount, currency,
    paymentService: mid ? { id: mid, displayName: `Simulated ${mid}` } : null,
  };
  switch (answer) {
    case "approved":
      return { ...base, status: "capture_succeeded", errorCode: null, rawResponseCode: "approved", isoResponseCode: "00", merchantAdviceCode: null };
    case "insufficient_funds":
      return { ...base, status: "authorization_declined", errorCode: "insufficient_funds", rawResponseCode: "insufficient_funds", rawResponseDescription: "Insufficient funds", isoResponseCode: "51", merchantAdviceCode: "02" };
    case "soft":
      return { ...base, status: "authorization_declined", errorCode: "service_decline", rawResponseCode: "do_not_honor", rawResponseDescription: "Do not honor", isoResponseCode: "05", merchantAdviceCode: null };
    case "lost_card":
      return { ...base, status: "authorization_declined", errorCode: "canceled_payment_method", rawResponseCode: "lost_card", rawResponseDescription: "Lost card, pick up", isoResponseCode: "41", merchantAdviceCode: null };
    case "do_not_retry":
      return { ...base, status: "authorization_declined", errorCode: "service_decline", rawResponseCode: "stop_payment", rawResponseDescription: "Cardholder stopped recurring payments", isoResponseCode: "R1", merchantAdviceCode: "21" };
    case "velocity":
      return { ...base, status: "authorization_declined", errorCode: "service_decline", rawResponseCode: "exceeds_withdrawal_frequency", rawResponseDescription: "Exceeds withdrawal frequency limit", isoResponseCode: "65", merchantAdviceCode: null };
    case "fraud":
      return { ...base, status: "authorization_declined", errorCode: "suspected_fraud", rawResponseCode: "suspected_fraud", rawResponseDescription: "Suspected fraud", isoResponseCode: "59", merchantAdviceCode: null };
    case "mid_down":
      return null; // thrown as a connection error by the caller
  }
}

export interface ScenarioDef {
  key: string;
  title: string;
  /** What the developer will see, one sentence. */
  shows: string;
  rule: string;
  plan: "s-care-mo" | "s-care-yr" | "s-pro-yr";
  script: ScriptedAnswer[] | null;   // null = real gr4vy sandbox run
  mids?: string[];
  count?: number;
  /** The step where the developer acts as the customer. */
  customerStep?: string;
}

const SIM_MIDS = ["sim-mid-1", "sim-mid-2", "sim-mid-3"];

export const SCENARIOS: ScenarioDef[] = [
  {
    key: "insufficient_funds",
    title: "Insufficient funds",
    shows: "The renewal is declined for insufficient funds. The engine waits for the next Friday (payday), not the usual gap, and the retry is approved.",
    rule: "Level 2 · Insufficient funds → next Friday",
    plan: "s-care-mo", script: ["insufficient_funds", "approved"], mids: SIM_MIDS,
  },
  {
    key: "lost_card",
    title: "Lost card",
    shows: "A hard decline on the renewal. Retries stop at once, but outreach keeps its own clock until the customer saves a new card.",
    rule: "Level 2 · Hard declines → stop, outreach continues",
    plan: "s-care-mo", script: ["lost_card"], mids: SIM_MIDS,
    customerStep: "Open the customer page and save a new card (for example 4242 4242 4242 4242). That payment is real, on gr4vy.",
  },
  {
    key: "do_not_retry",
    title: "Cardholder stopped payments",
    shows: "Visa R1 with Mastercard advice code 21. The scheme signal wins over a retriable-looking error code, so nothing is retried.",
    rule: "Level 2 · Scheme stop signals beat the error code",
    plan: "s-care-yr", script: ["do_not_retry"], mids: SIM_MIDS,
  },
  {
    key: "soft_decline",
    title: "Soft declines, then recovery",
    shows: "Two soft declines spaced 3–5 days apart, each on a different MID, then an approval.",
    rule: "Level 2 · Soft declines → spaced retries · One MID per retry, rotated",
    plan: "s-care-mo", script: ["soft", "soft", "approved"], mids: SIM_MIDS,
  },
  {
    key: "exhausted",
    title: "Retries run out",
    shows: "A monthly plan that keeps soft-declining. After 4 retries the engine stops; outreach runs to the deadline, then the invoice is written off.",
    rule: "Level 1 · Monthly: 21-day window, at most 4 retries",
    plan: "s-care-mo", script: ["soft", "soft", "soft", "soft", "soft"], mids: SIM_MIDS,
  },
  {
    key: "mid_outage",
    title: "MID outage on renewal",
    shows: "The first MID fails before the issuer sees anything, so the renewal falls through to the next MID in the waterfall and is approved.",
    rule: "MID routing · Waterfall on the renewal only",
    plan: "s-care-yr", script: ["mid_down", "approved"], mids: SIM_MIDS,
  },
  {
    key: "velocity_breaker",
    title: "Velocity spike trips the breaker",
    shows: "Seven renewals on one MID. The sixth velocity response trips the circuit breaker, and the seventh renewal is held for 6 hours.",
    rule: "Level 4 · > 5 fraud/velocity on a MID in 1 h → pause 6 h",
    plan: "s-care-mo", script: ["velocity"], mids: ["sim-mid-breaker"], count: 7,
  },
  {
    key: "real_renewal",
    title: "Real renewal on gr4vy",
    shows: "A real test card, a real $0 card check, then a real recurring renewal sent to your first billing MID. Nothing is simulated.",
    rule: "Stored credentials · CIT starts the series, MIT renews",
    plan: "s-care-mo", script: null,
  },
];

export const findScenario = (key: string) => SCENARIOS.find((s) => s.key === key);
