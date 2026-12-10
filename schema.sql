-- Checkout application schema

CREATE TABLE IF NOT EXISTS buyers (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  external_id    TEXT UNIQUE NOT NULL,
  gr4vy_buyer_id TEXT,
  email          TEXT,
  created_at     TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS orders (
  id                       UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  first_name               TEXT NOT NULL,
  last_name                TEXT NOT NULL,
  email                    TEXT NOT NULL,
  mobile                   TEXT NOT NULL,
  product_id               TEXT NOT NULL,
  product_name             TEXT NOT NULL,
  amount                   INTEGER NOT NULL,  -- cents
  currency                 TEXT NOT NULL DEFAULT 'USD',
  status                   TEXT NOT NULL DEFAULT 'pending',
  shipping_address         JSONB,
  gr4vy_transaction_id     TEXT,
  gr4vy_checkout_session_id TEXT,
  gr4vy_payment_method_id  TEXT,
  buyer_external_id        TEXT,
  created_at               TIMESTAMPTZ DEFAULT NOW(),
  updated_at               TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_orders_transaction_id ON orders (gr4vy_transaction_id);
CREATE INDEX IF NOT EXISTS idx_orders_session_id     ON orders (gr4vy_checkout_session_id);

CREATE TABLE IF NOT EXISTS upsell_transactions (
  id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id             UUID REFERENCES orders(id),
  product_id           TEXT NOT NULL,
  product_name         TEXT NOT NULL,
  amount               INTEGER NOT NULL,
  gr4vy_transaction_id TEXT,
  status               TEXT NOT NULL DEFAULT 'pending',
  created_at           TIMESTAMPTZ DEFAULT NOW()
);

-- Idempotency store for webhooks
CREATE TABLE IF NOT EXISTS webhook_events (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id      TEXT UNIQUE NOT NULL,
  event_type    TEXT NOT NULL,
  payload       JSONB NOT NULL,
  processed_at  TIMESTAMPTZ DEFAULT NOW()
);

-- ─────────────────────────────────────────────────────────────────────────────
-- Subscription billing + dunning engine
-- See README "Subscription engine" for how these tables are used.
-- ─────────────────────────────────────────────────────────────────────────────

ALTER TABLE orders ADD COLUMN IF NOT EXISTS subscription_id UUID;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS timezone TEXT;

-- Stored payment methods we are allowed to charge. A method is never charged
-- again once it is hard_declined or replaced (the engine checks this on every attempt).
CREATE TABLE IF NOT EXISTS billing_payment_methods (
  id                      UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  buyer_external_id       TEXT NOT NULL,
  gr4vy_payment_method_id TEXT NOT NULL,
  label                   TEXT,
  scheme                  TEXT,
  expiration_date         TEXT,
  status                  TEXT NOT NULL DEFAULT 'active',  -- active | hard_declined | replaced
  network_token_status    TEXT,                            -- active | unavailable | failed | null (not tried)
  -- TRUE once a customer-initiated `recurring` payment succeeded on this card. Renewals are then
  -- sent as recurring MITs; before that they go out as card_on_file MITs (some connections
  -- refuse a recurring MIT with no recurring series behind it).
  recurring_established   BOOLEAN NOT NULL DEFAULT FALSE,
  deactivated_reason      TEXT,
  deactivated_at          TIMESTAMPTZ,
  created_at              TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_bpm_buyer ON billing_payment_methods (buyer_external_id, status);

CREATE TABLE IF NOT EXISTS subscriptions (
  id                    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  buyer_external_id     TEXT NOT NULL,
  email                 TEXT NOT NULL,
  first_name            TEXT,
  mobile                TEXT,
  timezone              TEXT NOT NULL DEFAULT 'America/New_York',
  plan_id               TEXT NOT NULL,
  plan_name             TEXT NOT NULL,
  billing_interval      TEXT NOT NULL,          -- month | year
  tier                  TEXT NOT NULL,          -- monthly | annual | high_value
  amount                INTEGER NOT NULL,       -- cents
  currency              TEXT NOT NULL DEFAULT 'USD',
  status                TEXT NOT NULL DEFAULT 'active', -- active | past_due | canceled
  payment_method_id     UUID REFERENCES billing_payment_methods(id),
  current_period_start  TIMESTAMPTZ NOT NULL,
  current_period_end    TIMESTAMPTZ NOT NULL,
  cancel_reason         TEXT,
  canceled_at           TIMESTAMPTZ,
  source_order_id       UUID,
  created_at            TIMESTAMPTZ DEFAULT NOW(),
  updated_at            TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_subs_renewal ON subscriptions (status, current_period_end);

-- One invoice per billing period. Dunning state lives here.
CREATE TABLE IF NOT EXISTS invoices (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  subscription_id     UUID NOT NULL REFERENCES subscriptions(id),
  period_start        TIMESTAMPTZ NOT NULL,
  period_end          TIMESTAMPTZ NOT NULL,
  amount              INTEGER NOT NULL,
  currency            TEXT NOT NULL,
  status              TEXT NOT NULL DEFAULT 'open',  -- open | paid | uncollectible
  dunning_state       TEXT NOT NULL DEFAULT 'none',  -- none | retrying | awaiting_payment_method | exhausted
  retry_count         INTEGER NOT NULL DEFAULT 0,    -- issuer-facing dunning attempts made
  next_attempt_at     TIMESTAMPTZ,
  recovery_deadline   TIMESTAMPTZ,
  last_decline        TEXT,                          -- decline category of the last attempt
  test_amount         INTEGER,                       -- sandbox only: charge this amount on the next attempt
  paid_at             TIMESTAMPTZ,
  created_at          TIMESTAMPTZ DEFAULT NOW(),
  updated_at          TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE (subscription_id, period_start)
);
CREATE INDEX IF NOT EXISTS idx_invoices_due ON invoices (status, next_attempt_at);

-- Every authorization request we send (or would have sent). kind:
--   cit         customer present (checkout, card update in the portal) — "fresh" traffic
--   initial_mit renewal on the billing clock (MID waterfall allowed)
--   dunning_mit retry of a declined renewal (single rotated MID)
CREATE TABLE IF NOT EXISTS payment_attempts (
  id                     UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_id             UUID REFERENCES invoices(id),
  subscription_id        UUID REFERENCES subscriptions(id),
  payment_method_id      UUID REFERENCES billing_payment_methods(id),
  kind                   TEXT NOT NULL,
  attempt_number         INTEGER NOT NULL DEFAULT 0,  -- 0 = renewal, 1..n = dunning retry
  mid                    TEXT,                         -- gr4vy payment_service_id (null = gr4vy Flow decides)
  amount                 INTEGER NOT NULL,
  status                 TEXT NOT NULL,                -- approved | declined | failed | pending
  decline_category       TEXT,
  error_code             TEXT,
  raw_response_code      TEXT,
  iso_response_code      TEXT,
  merchant_advice_code   TEXT,
  gr4vy_transaction_id   TEXT,
  run_id                 UUID,
  created_at             TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_attempts_time ON payment_attempts (created_at);
CREATE INDEX IF NOT EXISTS idx_attempts_mid  ON payment_attempts (mid, decline_category, created_at);

-- Customer outreach runs on its own clock, independent of payment retries.
CREATE TABLE IF NOT EXISTS outreach_messages (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  subscription_id  UUID NOT NULL REFERENCES subscriptions(id),
  invoice_id       UUID NOT NULL REFERENCES invoices(id),
  channel          TEXT NOT NULL,     -- email | sms | in_app
  step             TEXT NOT NULL,     -- schedule step name, e.g. day_0
  scheduled_for    TIMESTAMPTZ NOT NULL,
  status           TEXT NOT NULL DEFAULT 'scheduled',  -- scheduled | sent | canceled
  subject          TEXT,
  body             TEXT,
  sent_at          TIMESTAMPTZ,
  created_at       TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_outreach_due ON outreach_messages (status, scheduled_for);

-- Circuit breaker: retries pause on a MID while paused_until is in the future.
CREATE TABLE IF NOT EXISTS mid_circuit_breakers (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  mid           TEXT NOT NULL,
  reason        TEXT NOT NULL,
  tripped_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  paused_until  TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_breakers_mid ON mid_circuit_breakers (mid, paused_until);

-- One row per engine tick that submitted attempts (for batch-spike monitoring).
CREATE TABLE IF NOT EXISTS billing_runs (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  started_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  finished_at  TIMESTAMPTZ,
  attempts     INTEGER NOT NULL DEFAULT 0,
  deferred     INTEGER NOT NULL DEFAULT 0
);

-- ── Scenario lab and engine explanations ────────────────────────────────────
-- Sandbox scenarios can script the issuer's answers (gr4vy is not called for those
-- attempts). Simulated rows are labelled everywhere and left out of the health metrics.
ALTER TABLE subscriptions    ADD COLUMN IF NOT EXISTS simulation JSONB;            -- { scenario, script: [...], cursor, mids: [...] }
ALTER TABLE payment_attempts ADD COLUMN IF NOT EXISTS simulated BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE payment_attempts ADD COLUMN IF NOT EXISTS planned_for TIMESTAMPTZ;     -- when the engine had scheduled it
ALTER TABLE payment_attempts ADD COLUMN IF NOT EXISTS decision TEXT;              -- what the engine did next
ALTER TABLE payment_attempts ADD COLUMN IF NOT EXISTS decision_note TEXT;         -- why, in words
ALTER TABLE payment_attempts ADD COLUMN IF NOT EXISTS decision_ref TEXT;          -- guidance section + code
ALTER TABLE payment_attempts ADD COLUMN IF NOT EXISTS next_attempt_at TIMESTAMPTZ;
-- "Skip ahead" in the sandbox moves times to now; the original plan is kept here.
ALTER TABLE invoices          ADD COLUMN IF NOT EXISTS planned_attempt_at TIMESTAMPTZ;
ALTER TABLE invoices          ADD COLUMN IF NOT EXISTS planned_deadline TIMESTAMPTZ;
ALTER TABLE outreach_messages ADD COLUMN IF NOT EXISTS planned_for TIMESTAMPTZ;
