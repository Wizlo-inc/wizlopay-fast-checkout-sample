# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

Developers at Wizlo merchants who are integrating payments on gr4vy (confirmed). They run this sample locally against the gr4vy sandbox to learn how a production checkout and subscription engine should be built, then copy the patterns into their own stack. They play every role in the demo themselves: the shopper, the subscriber updating a card, and the operator watching the billing engine.

## Product Purpose

A reference implementation, not a shop (confirmed). It shows merchants how to build on gr4vy:

- a one-time checkout with express wallets, cards (Secure Fields) and BNPL;
- card-on-file upsells;
- a subscription engine whose renewals and dunning follow Wizlo's *Dunning Strategy Best Practices*: recover revenue without sending authorizations that damage issuer approval rates.

Success: a developer can run it, watch each mechanism work against the real sandbox, understand why it behaves that way, and find the code that does it.

## Positioning

Most payment samples stop at "charge a card". This one also demonstrates the parts merchants usually get wrong: decline-aware dunning, MID waterfall vs. rotation, local-daytime jittered scheduling, outreach decoupled from retries, and the merchant-vs-issuer view of success. Its authority comes from Wizlo's dunning guidance and from running against real gr4vy sandbox connections.

## Operating Context

- Runs on localhost (or ngrok for Apple Pay / Google Pay) with PostgreSQL and gr4vy sandbox credentials.
- Developers move between the browser, the terminal (server logs, where outreach messages print) and the code.
- The engine ticks every 60 s; sandbox tools (create test subscription, renew now, skip wait, run engine now) compress weeks of dunning into minutes.
- Sandbox limits shape what can be shown: Stripe needs a customer-initiated payment before recurring charges, real renewal declines need a gr4vy Card simulator connection, and network tokens are unavailable on the sandbox Stripe connection.

## Capabilities and Constraints

- Express/TypeScript backend, plain HTML/CSS/JS frontend (no framework, no build step), PostgreSQL.
- Pages: `index.html` (details + product), `checkout.html`, `confirmation.html`, `account.html` (customer subscription page), `billing.html` (engine dashboard).
- Card entry must stay inside gr4vy Secure Fields iframes.
- Terminology used in code and docs: CIT / MIT, renewal (`initial_mit`), dunning retry (`dunning_mit`), MID, waterfall, circuit breaker, outreach, recovery window, tier (monthly / annual / high value).
- Open: whether the sample should carry merchant branding beyond "WizloShop" / "WizloPay".

## Brand Commitments

- Names in use: WizloShop (the demo store), WizloPay (the payments layer), Wizlo (the company).
- Existing `--wz-*` tokens in `public/css/main.css` (Wizlo purple brand ramp, gray ramp, error/success) are the incumbent visual system.

## Evidence on Hand

- Wizlo *Dunning Strategy Best Practices* PDF (principles, thresholds, success targets: fresh approval ≥ 62%, MIT approval trending from ~25% toward 40%+).
- Live sandbox data produced by the app itself. No real customers, merchants, testimonials or production metrics exist; none may be fabricated.
- README.md and GR4VY_INTEGRATION_GUIDE.md.

## Product Principles

1. Show the mechanism, not just the result: every screen should make what the payments layer did legible.
2. Real sandbox behavior over mocks; label anything simulated.
3. Teach the why next to the what: each rule ties back to the dunning guidance.
4. Code-adjacent: a developer should be able to go from something on screen to the code or API call behind it.
5. Customer-facing pages stay realistic so the demo doubles as a pattern merchants can ship.
