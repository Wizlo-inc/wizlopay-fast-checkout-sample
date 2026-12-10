# WizloPay Fast Checkout Sample

A sample three-step checkout (details → checkout → confirmation with card-on-file upsells) built on
[gr4vy](https://docs.gr4vy.com) with a Node.js / Express / TypeScript backend, a plain HTML/CSS/JS
frontend and PostgreSQL. It also includes a [subscription engine](#subscription-engine) that renews
plans and runs dunning designed to protect issuer authorization rates.

## Checkout layout

```
┌ Express checkout ──────────────────────────────┐
│  [ Apple Pay ]   [ Google Pay ]   [ PayPal ]   │  ← wallet supplies the shipping address
└────────────────────────────────────────────────┘
                ── or pay another way ──
┌ Shipping address ──────────────────────────────┐
└────────────────────────────────────────────────┘
┌ Payment ───────────────────────────────────────┐
│  [ Cards ]  [ Buy Now, Pay Later ]             │
│   Cards: card number / expiry / CVV            │
│   BNPL:  Affirm · Klarna · PayPal Pay Later ·  │
│          Sezzle                                │
└────────────────────────────────────────────────┘
```

Only the methods that gr4vy returns from the
[payment options API](https://docs.gr4vy.com/guides/payments/direct-api/quick-start/payment-options)
for the order are shown, so Flow rules and connection setup in the gr4vy dashboard control what appears.

### How each method works

| Method | Integration | Shipping address |
|---|---|---|
| Card | [Secure Fields](https://docs.gr4vy.com/guides/payments/secure-fields/quick-start/overview) (auto advance, scheme icons, masking, inline validation) vaults the card into a checkout session; the server creates the transaction (`store: true`, hosted 3DS via `redirect_url`) | Shipping form |
| Affirm, Klarna, PayPal Pay Later, Sezzle | Server creates a redirect transaction → buyer approves at the provider → `/api/payment/return` | Shipping form (required up front for eligibility checks) |
| PayPal | Redirect transaction; buyer picks their address on PayPal | Imported by gr4vy from PayPal (see setup below) |
| Apple Pay | [Apple Pay JS](https://docs.gr4vy.com/guides/features/apple-pay/web-without-sdk) with gr4vy merchant validation | `requiredShippingContactFields` in the Apple Pay sheet |
| Google Pay | [Google Pay API](https://docs.gr4vy.com/guides/features/google-pay/web-without-sdk) with the `gr4vy` gateway | `shippingAddressRequired` in the Google Pay sheet |

Wallet shipping and billing addresses are saved on the order, attached to the gr4vy buyer as
shipping details, and copied into the shipping form so the buyer sees what was captured.

Card payments store the card on the gr4vy buyer, which the confirmation page's one-click upsells
charge as `card_on_file`.

### Card form

The Cards tab uses Secure Fields' [UX options](https://docs.gr4vy.com/guides/payments/secure-fields/ux-options)
plus the app's own validation:

- **Auto advance:** focus moves from card number to expiry to CVV as each field becomes complete and valid.
- **Scheme icons:** the detected card brand (and co-badged brands) shows inside the number field.
- **Masking:** when a field loses focus, the number is masked to its last four digits and the CVV is hidden.
- **Inline validation:** each field is checked after the buyer leaves it, with specific messages:
  "Your card number is incomplete.", "This card has expired.", "Enter the CID." for Amex, and so on.
- **Validate on Pay:** clicking Pay on an incomplete form shows every error and moves the cursor to
  the first invalid field. The button stays enabled.
- **Accessible errors:** messages are announced through an `aria-live` region, and focused and invalid
  fields are styled from Secure Fields' `data-secure-fields-*` attributes.

[GR4VY_INTEGRATION_GUIDE.md](GR4VY_INTEGRATION_GUIDE.md) §16–§17 has the full option list, the field-state
rules and the message table.

## Requirements

- Node.js 20+
- PostgreSQL 14+
- A gr4vy instance with a private key, plus the connections you want to offer
- [ngrok](https://ngrok.com) (or another HTTPS tunnel) to test Apple Pay and Google Pay

## Setup

```bash
# 1. Database (macOS / Homebrew example)
brew install postgresql@16
brew services start postgresql@16
createdb checkout_db
psql -d checkout_db -f schema.sql

# 2. Environment
cp .env.example .env        # then fill in the gr4vy values

# 3. Run
cd backend
npm install
npm run dev                 # http://localhost:4000
```

### Environment variables

| Variable | Required | Description |
|---|---|---|
| `DATABASE_URL` | yes | PostgreSQL connection string |
| `GR4VY_ID` | yes | gr4vy instance ID |
| `GR4VY_ENVIRONMENT` | yes | `sandbox` or `production` |
| `GR4VY_PRIVATE_KEY` | yes | PEM private key on one line, newlines written as `\n` |
| `GR4VY_MERCHANT_ACCOUNT_ID` | multi-merchant instances | Passed to every gr4vy call |
| `GR4VY_WEBHOOK_SECRET` | for webhooks | Signing secret for `/api/webhooks` |
| `APP_URL` | no | Public base URL for redirect/3DS return URLs. Defaults to the request's host, which works behind ngrok |
| `APPLE_PAY_DOMAIN` | no | Domain sent for Apple Pay merchant validation. Defaults to the request hostname |
| `PORT` | no | Defaults to `4000` |
| `BILLING_MIDS` | for the subscription engine | gr4vy payment service IDs, in waterfall order. Other `BILLING_*` settings are in `.env.example`; see [Subscription engine](#subscription-engine) |

## Testing over HTTPS (Apple Pay / Google Pay)

Apple Pay never shows on plain `http://` pages, and Google Pay needs a real domain outside its TEST
mode. Use ngrok:

```bash
ngrok config add-authtoken <your-token>   # once
ngrok http 4000
```

The server trusts `X-Forwarded-*` headers, so redirect URLs and wallet domain validation use the
public `https://…ngrok…` host automatically.

On localhost, Google Pay runs in its TEST environment without a gr4vy session; on any other domain
the server fetches a session JWT from gr4vy for `merchantInfo`.

### gr4vy dashboard setup

- **Apple Pay:** under **Connections → Apple Pay → Domains**, register the exact host (for example your
  ngrok domain) and download the domain association file into
  `public/.well-known/apple-developer-merchantid-domain-association`. The server serves that folder.
- **PayPal shipping:** under **Connections → Configured → PayPal → Credentials**, enable
  **Import shipping details** (and optionally **Import billing details**). Without it, PayPal orders
  have no shipping address.
- **BNPL / wallets:** each method must have an active connection and must not be hidden by a Flow rule.

### Sandbox test data

- Card: `4111 1111 1111 1111`, any future expiry, any CVV
- Apple Pay: use an [Apple Pay sandbox test card](https://developer.apple.com/apple-pay/sandbox-testing/); real cards are rejected in sandbox
- Google Pay: Google's [test card suite](https://developers.google.com/pay/api/web/guides/resources/test-card-suite)

## Subscription engine

The three plans in the shop (Wizlo Care Monthly, Wizlo Care Annual, Wizlo Pro Annual) are
subscriptions. Their first payment goes through the normal card checkout. After that,
`backend/src/billing/` renews them and runs dunning when a renewal fails. The engine follows
Wizlo's *Dunning Strategy Best Practices* (v3). Its premise: every authorization trains the
issuer's risk model, so the aim is to recover revenue **without** sending authorizations that are
unlikely to succeed.

### How a subscription is billed

1. **Start.** A plan is card-only at checkout: no BNPL, PayPal or wallets, because the card has
   to be stored. The first payment is a customer-initiated `recurring` transaction, pinned to the
   first billing MID. It starts the stored-credential series that renewals reference.
2. **Renew.** When a period ends, the engine opens an invoice and charges the card as a
   merchant-initiated subsequent payment. That is `recurring` when the card has a recurring
   series, and `card_on_file` when it doesn't.
3. **Dunning.** If the renewal fails, the decline is classified and the policy decides what happens
   next. Customer outreach starts on its own schedule.
4. **End.** The invoice is paid, the customer replaces the card, or the recovery window closes. When
   the window closes, the invoice is written off and the subscription is canceled.

### What the engine does, by principle

| Principle | Implementation |
|---|---|
| **Level 1: windows by subscription type** | Monthly: 21-day window, retries every 3–5 days, at most 4 retries. Annual: 30 days, every 4–7 days, at most 5. High value (≥ $200, or the Pro plan): 45 days, at most 6. See `billing/config.ts`. |
| **MID waterfall on the renewal only** | The renewal tries `BILLING_MIDS` in order, moving on only after a MID-side failure (connection error, rate limit, misconfiguration). An issuer decline ends the waterfall, because every MID would get the same answer. |
| **One rotating MID per dunning retry** | Each retry uses exactly one MID (`payment_service_id`, so gr4vy Flow is skipped). Retries rotate through the inventory, with a per-invoice offset that spreads invoices across MIDs. |
| **Level 2: response codes** | `billing/declines.ts` maps gr4vy's `error_code` plus the scheme's `iso_response_code` and `merchant_advice_code` to a category. Scheme signals win: Visa R0/R1/R3 and Mastercard MAC 01/03/21 are hard declines even when the `error_code` looks retriable. |
| **Insufficient funds → payday** | The retry lands on the next Friday in the customer's local time. |
| **Soft declines → spaced retries** | The tier's gap. Velocity declines get the longest gap. |
| **Hard declines → stop** | The card is marked `hard_declined` and the invoice waits for a new card. A guard checks every attempt, so a blocked card is never charged again even if something marks the invoice due. Suspected fraud and "customer must be present" declines (3DS, CVV) stop retries the same way. |
| **Outreach on its own clock** | Email + in-app on day 0, then SMS on day 1, email on day 3, email + SMS on day 7, email on day 14, and a final notice 2 days before the deadline. The whole schedule is written at the first failure, so it keeps going after a hard decline stops retries. Each message is worded from the invoice's state when it's sent. Delivery is a hook in `billing/outreach.ts` that logs to the console until you connect an email/SMS provider. |
| **New card → old card off** | A card saved in the account page deactivates every other card for that customer at once (`replaced`). If money is owed, the new card is charged right away as a customer-initiated payment, with 3DS if the bank asks. If nothing is owed, a $0 customer-initiated verification starts its recurring series. |
| **Network tokens** | Every stored card gets a best-effort network token (`paymentMethods.networkTokens.create`). Coverage is shown on the dashboard. |
| **Level 3: jitter + local daytime** | Every merchant-initiated attempt is scheduled at a random second between 10:00 and 20:00 in the customer's timezone (taken from the browser at checkout). Work that slips outside the window waits for the next one, and submissions inside a tick are spaced 1.5–6 s apart. |
| **Level 4: monitoring** | `/billing.html` shows bursts over the cap (target 0), retries on hard-declined cards (target 0), fraud and velocity per MID (with fresh traffic split out), approval by traffic type and MID, the retry waterfall, merchant vs. issuer success rate, and attempts by UTC hour. |
| **Circuit breaker** | More than 5 fraud/velocity responses on one MID within an hour pauses that MID for 6 hours. A hard cap also stops more than 12 merchant-initiated attempts from going out in any 5 minutes. |

Every authorization request is a row in `payment_attempts`: `cit` is customer-present ("fresh"),
`initial_mit` is a renewal, and `dunning_mit` is a retry. The metrics are computed from those rows,
because that is what the issuer sees.

### Pages

- `/account.html?subscription_id=…`: the customer's page. It shows status, an overdue-payment
  notice, in-app messages, the card update form (Secure Fields), billing history and cancel. The
  confirmation page links to it.
- `/billing.html`: the operator dashboard, with metrics, subscriptions, a per-subscription timeline
  and, in the sandbox, test tools. Set `BILLING_ADMIN_TOKEN` to protect `/api/billing`.

### Engine settings

The settings are in `.env.example` under `BILLING_*`. The one you need to set is `BILLING_MIDS`: gr4vy
payment service IDs (Connections → the connection's ID), in waterfall order. Leave it empty and
gr4vy Flow routes every attempt, which turns the waterfall and rotation off.

### Testing

```bash
cd backend
npm test                                   # policy unit tests
createdb wizlopay_billing_test && psql wizlopay_billing_test -f ../schema.sql
TEST_DATABASE_URL=postgresql://localhost/wizlopay_billing_test npm test   # + engine integration tests
```

The integration tests run the real engine against PostgreSQL with only the gr4vy call stubbed.
They cover every rule in the table above.

In the sandbox, the dashboard can create a subscription on a test card with its renewal due now,
end the current period ("Renew now"), and skip the wait before the next retry or message
("Skip wait"). Then press **Run engine now**. Real issuer declines on renewals need a gr4vy
**Card simulator** connection: add it in the dashboard, list it in `BILLING_MIDS`, and use
`POST /api/billing/test/invoices/:id/test-amount` with an amount from gr4vy's simulator table (for
example `200011` = `insufficient_funds`).

Two sandbox findings that shaped the code:
- **Stripe** refuses a merchant-initiated charge on a card that never had a successful
  customer-initiated one ("There is no active payment service"). This is why checkout and card
  updates always run a customer-initiated `recurring` payment first, including the $0 verification.
- **gr4vy Flow** in this sandbox routes `recurring` payments to the Adyen connection, which declines
  them ("010 Not allowed"). That is why a plan's first payment is pinned to the first billing MID.

## API

| Route | Purpose |
|---|---|
| `POST /api/orders` | Create an order from the details form |
| `GET /api/orders/:id` | Order summary |
| `POST /api/payment/init` | Create a checkout session and list available card / BNPL / express methods |
| `POST /api/payment/card` | Charge the card vaulted by Secure Fields |
| `POST /api/payment/redirect` | Start Affirm, Klarna, PayPal Pay Later, Sezzle or PayPal |
| `GET /api/payment/return` | Return URL for redirects and 3DS; verifies the transaction and routes to confirmation |
| `POST /api/payment/applepay/session` | Apple Pay merchant validation through gr4vy |
| `POST /api/payment/googlepay/session` | Google Pay `merchantInfo` JWT (skipped on localhost) |
| `POST /api/payment/wallet` | Charge an Apple Pay / Google Pay token with the wallet's shipping address |
| `POST /api/upsell/charge` | Charge the stored card for an upsell product |
| `POST /api/webhooks` | gr4vy webhooks |
| `GET /api/subscriptions/:id` | Subscription, overdue invoice, in-app messages and history (account page) |
| `POST /api/subscriptions/:id/payment-method/session` | Checkout session for the card update form |
| `POST /api/subscriptions/:id/payment-method` | Swap in the new card; charges what's owed or runs a $0 verification |
| `GET /api/subscriptions/:id/return` | Return URL after 3DS during a card update |
| `POST /api/subscriptions/:id/cancel` | Cancel now |
| `GET /api/billing/metrics?days=7` | Dashboard metrics |
| `GET /api/billing/subscriptions[/:id]` | Subscriptions, and one subscription's attempts, messages and cards |
| `POST /api/billing/tick` | Run the engine once now |
| `POST /api/billing/test/…` | Sandbox only: create a test subscription, renew now, skip the wait, simulator amount |

Each payment route returns one of `{ approvalUrl }` (send the buyer there), `{ redirect }` (payment
succeeded) or `{ error }`.

## Project layout

```
backend/src/
  index.ts           Express app, static files, /api/config
  gr4vy.ts           gr4vy SDK client
  routes/payment.ts  Checkout: cards, BNPL, PayPal, Apple Pay, Google Pay
  routes/orders.ts   Orders
  routes/upsell.ts   Card-on-file upsells
  routes/webhooks.ts Webhooks
  routes/subscriptions.ts  Customer subscription API (account page)
  routes/billing.ts  Operator API (dashboard) and sandbox test tools
  billing/
    config.ts        Windows, gaps and caps per tier; BILLING_* settings
    declines.ts      Decline classification (error_code + ISO + merchant advice code)
    policy.ts        What happens after a decline
    schedule.ts      Local-daytime windows, jitter, next payday
    mids.ts          MID waterfall, rotation, circuit breaker
    charge.ts        One authorization request, recorded in payment_attempts
    engine.ts        The tick: renewals, retries, outreach, write-offs
    outreach.ts      Outreach schedule and messages
    subscriptions.ts Start from checkout, card update, cancel
    metrics.ts       Dashboard metrics
public/
  index.html         Step 1: details and product
  checkout.html      Step 2: express checkout, shipping, payment tabs
  confirmation.html  Step 3: confirmation and upsells
  account.html       Customer subscription page
  billing.html       Billing engine dashboard
schema.sql           Database schema
```

[GR4VY_INTEGRATION_GUIDE.md](GR4VY_INTEGRATION_GUIDE.md) is the detailed reference. Part 2 covers this
Secure Fields + direct API integration; Part 1 covers the earlier gr4vy Embed integration and its gotchas.
