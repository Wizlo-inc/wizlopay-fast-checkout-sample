---
version: 1
slug: "public-billing-html"
primary_target: "public/billing.html"
related_targets: ["public/account.html","public/index.html","public/checkout.html","public/confirmation.html"]
---

Scope: subscription experience — billing.html (scenario lab), inspector drawer on every page, account.html, plan purchase (shop plans section, checkout consent, confirmation). One-time checkout: consistency only.
Modes: billing.html Operate (learning by operating); account/checkout Operate (customer task).
Audience: developers integrating gr4vy, playing subscriber, customer and operator.
Task: start a scenario, watch the engine decide, see which dunning rule fired, jump to the code.
Direction: Scenario lab first (scenario cards → day-axis plan with Retries / Outreach / Window lanes, each mark naming its rule); Health and Subscriptions as tabs. Inspector drawer: right-edge tab, request/response/decision/file per event, bottom sheet on mobile.
Memorable moment: outreach lane carrying on after the retry lane stops at a hard decline.
Truth: simulated issuer responses are labelled; real sandbox runs are marked real; no invented metrics.
Constraints: keep --wz-* Wizlo purple tokens; plain HTML/CSS/JS; Secure Fields for card entry.
Open: none.
