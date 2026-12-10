// Customer outreach runs on its own clock.
//
// The whole schedule is written the moment a renewal first fails, and it keeps going
// whatever the retries do — including after a hard decline has stopped them, which is
// exactly when the customer most needs to hear from us. It ends only when the invoice
// is paid, written off, or the subscription is canceled.

import pool from "../db";
import { inspect } from "../inspector";
import { DAY_MS, daytimeAfterDays, randomDaytimeOn, snapToDaytime } from "./schedule";

type Channel = "email" | "sms" | "in_app";

interface Step { step: string; day: number; channels: Channel[] }

const STEPS: Step[] = [
  { step: "day_0",  day: 0,  channels: ["email", "in_app"] },
  { step: "day_1",  day: 1,  channels: ["sms"] },
  { step: "day_3",  day: 3,  channels: ["email"] },
  { step: "day_7",  day: 7,  channels: ["email", "sms"] },
  { step: "day_14", day: 14, channels: ["email"] },
];

export async function scheduleOutreach(invoiceId: string, subscriptionId: string, firstFailure: Date, deadline: Date, timezone: string, hasMobile: boolean) {
  const rows: [string, Channel, Date][] = [];
  for (const s of STEPS) {
    const at = s.day === 0 ? snapToDaytime(firstFailure, timezone) : daytimeAfterDays(firstFailure, s.day, timezone);
    if (at.getTime() > deadline.getTime() - 2 * DAY_MS) continue; // the final notice covers the end
    for (const ch of s.channels) if (ch !== "sms" || hasMobile) rows.push([s.step, ch, at]);
  }
  const finalAt = randomDaytimeOn(new Date(deadline.getTime() - 2 * DAY_MS), timezone);
  rows.push(["final_notice", "email", finalAt]);
  if (hasMobile) rows.push(["final_notice", "sms", finalAt]);

  for (const [step, channel, at] of rows) {
    await pool.query(
      `INSERT INTO outreach_messages (subscription_id, invoice_id, channel, step, scheduled_for)
       VALUES ($1, $2, $3, $4, $5)`,
      [subscriptionId, invoiceId, channel, step, at]
    );
  }
}

export async function cancelOutreach(invoiceId: string) {
  await pool.query(
    `UPDATE outreach_messages SET status = 'canceled' WHERE invoice_id = $1 AND status = 'scheduled'`,
    [invoiceId]
  );
}

function money(cents: number, currency: string) {
  return new Intl.NumberFormat("en-US", { style: "currency", currency }).format(cents / 100);
}

/** Content is decided at send time from the invoice's current state, not when it was scheduled. */
function render(m: any): { subject: string; body: string } {
  const amount = money(m.amount, m.currency);
  const link = `${process.env.APP_URL ?? "http://localhost:4000"}/account.html?subscription_id=${m.subscription_id}`;
  const deadline = new Date(m.recovery_deadline).toLocaleDateString("en-US", { month: "long", day: "numeric", timeZone: m.timezone });
  const name = m.first_name ? `Hi ${m.first_name}, ` : "";

  if (m.step === "final_notice") {
    return {
      subject: `Final notice: your ${m.plan_name} ends on ${deadline}`,
      body: `${name}we still couldn't collect ${amount} for ${m.plan_name}. Update your payment method by ${deadline} to keep it: ${link}`,
    };
  }
  if (m.dunning_state === "awaiting_payment_method") {
    return {
      subject: `Action needed: update your card for ${m.plan_name}`,
      body: `${name}your bank declined the card on file for ${m.plan_name} (${amount}), so we won't try it again. Add a new payment method by ${deadline}: ${link}`,
    };
  }
  return {
    subject: `We couldn't process your ${m.plan_name} payment`,
    body: `${name}your ${amount} payment for ${m.plan_name} didn't go through. We'll try again automatically, or you can update your payment method now: ${link}`,
  };
}

/** Delivery hook. Replace the console log with your email/SMS provider. In-app messages are read by the portal. */
async function deliver(channel: Channel, to: { email: string; mobile: string | null }, msg: { subject: string; body: string }) {
  if (channel === "in_app") return;
  const dest = channel === "email" ? to.email : to.mobile;
  console.log(`[outreach] ${channel} → ${dest}: ${msg.subject}`);
}

export async function sendDueOutreach(limit = 50): Promise<number> {
  // Stop anything whose invoice is no longer collectable.
  await pool.query(
    `UPDATE outreach_messages o SET status = 'canceled'
     FROM invoices i WHERE o.invoice_id = i.id AND o.status = 'scheduled' AND i.status <> 'open'`
  );

  const { rows } = await pool.query(
    `UPDATE outreach_messages SET status = 'sending'
     WHERE id IN (
       SELECT id FROM outreach_messages
       WHERE status = 'scheduled' AND scheduled_for <= NOW()
       ORDER BY scheduled_for LIMIT $1 FOR UPDATE SKIP LOCKED)
     RETURNING id`,
    [limit]
  );

  for (const { id } of rows) {
    const { rows: [m] } = await pool.query(
      `SELECT o.*, i.amount, i.currency, i.dunning_state, i.recovery_deadline,
              s.plan_name, s.first_name, s.email, s.mobile, s.timezone
       FROM outreach_messages o
       JOIN invoices i ON i.id = o.invoice_id
       JOIN subscriptions s ON s.id = o.subscription_id
       WHERE o.id = $1`,
      [id]
    );
    const msg = render(m);
    try {
      await deliver(m.channel, { email: m.email, mobile: m.mobile }, msg);
      await pool.query(
        `UPDATE outreach_messages SET status = 'sent', sent_at = NOW(), subject = $2, body = $3 WHERE id = $1`,
        [id, msg.subject, msg.body]
      );
      inspect({
        kind: "outreach", title: `Outreach · ${m.channel.replace("_", "-")} · ${m.step.replace("_", " ")}`,
        summary: msg.subject, outcome: "info", subscriptionId: m.subscription_id,
        highlights: { channel: m.channel, step: m.step, invoiceState: m.dunning_state },
        response: { subject: msg.subject, body: msg.body },
        rule: "Level 2 · Outreach on its own clock, decoupled from retries",
        code: "backend/src/billing/outreach.ts",
      });
    } catch (err) {
      console.error("[outreach] delivery failed:", err);
      await pool.query(`UPDATE outreach_messages SET status = 'scheduled', scheduled_for = NOW() + INTERVAL '1 hour' WHERE id = $1`, [id]);
    }
  }
  return rows.length;
}
