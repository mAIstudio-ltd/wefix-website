# Stripe test-mode acceptance on the website

The first WeFix website release uses the actual website runtime and Google sign-in with the dedicated **Stripe test account**. Hosting is production; payments are test. This is not permission to accept live payments or publish the native processing bridge. Test purchases create isolated synthetic receipts, not spendable processing credits. The existing photo application remains on its incumbent route.

## Deployment and configuration

Follow [tagged deployment](tagged-deployment.md). Use a new reviewed release tag containing the merged commerce implementation and this runbook; complete host enrolment, private candidate checks and the approved DNS/TLS/route admission separately. Do not expose private readiness or metrics endpoints.

The protected GitHub production environment supplies:

| Setting | Required value or location |
| --- | --- |
| STRIPE_MODE | test |
| STRIPE_ACCOUNT_ID | acct_1UmxSAPYrEcG2Oxt |
| STRIPE_PUBLISHABLE_KEY | test publishable key, protected variable |
| STRIPE_SECRET_KEY | test secret/restricted key, protected secret |
| STRIPE_WEBHOOK_SECRET | signing secret of the test endpoint, protected secret |
| WEFIX_CREDIT_PACKAGES | JSON catalogue below, protected variable |

Approved test fixtures (not approved commercial pricing):

| Package | Credits | Amount | Stripe Price |
| --- | ---: | ---: | --- |
| small | 10 | EUR 1.00 | price_1UmxkhPYrEcG2OxtuRDj160J |
| medium | 50 | EUR 5.00 | price_1UmxknPYrEcG2Oxt8WlJ0ouj |
| large | 100 | EUR 10.00 | price_1UmxkoPYrEcG2OxtufSjrlhO |

Catalogue entries have exactly the keys id, price, credits, amount and currency, with EUR amounts in minor units (100, 500, 1000), currency eur. The deployed key must permit account and Price reads; Customer create/read/search/update (update sets the receipt language); Checkout Session create/read/list/expire and line-item reads; PaymentIntent and charge reads; refund read/list and dispute list reads. Do not grant refund/dispute mutation merely to satisfy the application. The operator's Stripe Dashboard test access is separate. A catalogue probe alone does not establish all permissions.

Verify the existing test-only endpoint in the [WeFix Stripe Dashboard](https://dashboard.stripe.com/acct_1UmxSAPYrEcG2Oxt/test/webhooks/we_1Umy34PYrEcG2OxtO4YKbhQR):

- URL: https://wefix.pics/api/stripe/webhook
- Endpoint: we_1Umy34PYrEcG2OxtO4YKbhQR
- API version: 2026-06-24.dahlia; account-only snapshot events.
- Events: checkout.session.completed, checkout.session.async_payment_succeeded, checkout.session.expired, charge.refunded, refund.created, refund.updated, refund.failed, charge.dispute.created, charge.dispute.updated, charge.dispute.closed, charge.dispute.funds_withdrawn, charge.dispute.funds_reinstated.

No real card data, live-mode keys, real credit grants, automatic refund or dispute actions. Keep secret values, session client secrets, receipt URLs, customer emails and raw webhook bodies out of tickets and logs.

## Read-only evidence

Run the following on the accepted website host as an authorised operator, not as the restricted deployment account. The existing release is identified by the root-only current.json record, not by an arbitrary container name. Use the reviewed running container and avoid displaying its environment. With Bash in an authorised root shell:

~~~bash
set -euo pipefail
read -r SHA IMAGE < <(python3 -c 'import json; r=json.load(open("/opt/apps/wefix/current.json")); print(r["sha"], r["image"])')
export WEFIX_IMAGE="$IMAGE" WEFIX_WEBSITE_ENV_FILE=/etc/wefix/website.env
compose=(docker compose --project-name wefix-website --env-file "$WEFIX_WEBSITE_ENV_FILE" -f "/opt/apps/wefix/releases/$SHA/deploy/website/compose.yaml")
"${compose[@]}" exec -T website node server/billing-acceptance.mjs --catalogue
~~~

Compare the verified catalogue to the approved fixture list. For each completed UAT scenario, run the following using the actual local purchase UUID taken from the authenticated purchase history API (do not use a Stripe Session ID):

~~~bash
"${compose[@]}" exec -T website node server/billing-acceptance.mjs "$PURCHASE_UUID"
~~~

The command refuses live or foreign accounts and uses only provider reads and a read-only database connection. It prints a bounded JSON record of purchase state, receipt count/match, independent paid proof, binding, risk evidence, observation timestamps and inconsistencies; it never prints provider identifiers, keys or customer details. Exit 0 means evidence was read with no flagged inconsistency, not that every UAT requirement passed. Exit 1 means evidence unavailable, exit 2 means investigate a contradiction or an outstanding risk hold. A local and provider observation are not an atomic snapshot; repeat after reconciliation settles. Do not use the command to repair rows or retry a payment.

### Durable delivery and queue evidence

Use the same authorised running-container command to inspect the local inbox and purchase queues:

~~~bash
"${compose[@]}" exec -T website node server/billing-acceptance.mjs --queues
"${compose[@]}" exec -T website node server/billing-acceptance.mjs --event "$STRIPE_EVENT_ID"
~~~

Set STRIPE_EVENT_ID to the actual event ID from the dedicated test-account Stripe Dashboard delivery record. These two modes use a single read-only PostgreSQL statement each and do not call Stripe. They refuse live and foreign accounts. Neither mode repairs or replays events.

The queue report shows aggregate purchase counts, unbound pending purchases older than the 23-hour safe-create window, overdue risk checks, the ten oldest unresolved purchase references, and the ten oldest pending webhook summaries. Paid age is based on the original verified timestamp; review age reflects last update. A never-started reservation is distinguished from an unresolved remote create. The samples are bounded; counts include every matching row. Exit 0 means the report was read successfully, not that the queues are empty.

For an individual event, admitted=true confirms a matching scoped durable inbox record. processed=true confirms completion of the worker's reconciliation check; it does not prove a charge or credit grant. The report includes attempts, receipt/processing timestamps, and a linked local purchase reference when one is known. A processed event may legitimately have no linked purchase (for example an unrelated account event). For refunds/disputes, riskRecorded indicates a matching durable review receipt. An absent or pending event returns exit 2; recheck after normal reconciliation, and investigate delivery or worker backlog if it remains unresolved. Exit 1 means evidence unavailable. Provider event, Session, Charge, PaymentIntent and Customer IDs are not printed.

Capture delivery evidence and the independent purchase report for the same UAT case. An HTTP 200 from Stripe Dashboard, an inbox processed marker, and a matching paid/fulfilled purchase are three different observations.

## Browser and provider acceptance

Use two approved Google test identities in separate browser profiles on the admitted canonical origin. Begin at /billing/checkout; /billing/history lists the signed-in user's purchases. Confirm the test-mode notice and exact package/amount before confirming. Verify the effective edge CSP, Stripe.js Dahlia load, embedded Elements UI, no provider secrets in logs and normal Google sign-in. Follow [Stripe's test card guidance](https://docs.stripe.com/testing): use only test card data, a future expiry and a test CVC.

| Case | Expected outcome and evidence |
| --- | --- |
| Successful card 4242 4242 4242 4242 | Complete a small package; Stripe payment in test mode; local fulfilled state, paymentProof true, one matching synthetic receipt |
| 3DS challenge 4000 0027 6000 3184 | Complete challenge; return or webhook reconciles same purchase; one matching receipt |
| Declined card 4000 0000 0000 0002 | No verified payment or receipt; user can resume or safely cancel; no false success |
| Cancelled challenge / browser refresh | Recover same reservation and Session, or verify unpaid expiry; do not generate a second charge |
| Open unpaid checkout cancellation | Cancel from checkout or history; provider confirms expiry; no receipt; fresh package becomes available |
| Cross-tab and repeated checkout | One outstanding purchase per identity; existing reservation recovered; same provider reference and at most one charge |
| Browser closes after payment | Verified webhook or independent reconciliation advances the existing purchase without browser return |
| Duplicate webhook | Resend the actual test event from Stripe Dashboard once; delivery succeeds, the durable event is processed once logically, receipt count remains one and purchase does not regress |
| Account isolation | Second identity cannot read, resume, cancel or download the first user's purchase/receipt; authenticated foreign references return 404 |
| Receipt | For a fulfilled purchase, authorised receipt redirects only to the validated Stripe HTTPS receipt URL; no invoice/tax-document claim |
| Refund after fulfilment | Operator refunds a deliberate test purchase in the test Dashboard; local review state, risk evidence recorded, original synthetic receipt preserved |
| Dispute | Use an appropriate documented Stripe test dispute scenario; review state and risk evidence; no automatic dispute response or credit reversal |
| Expiry | Leave a test Session to expire or use verified unpaid cancellation; expired state, no synthetic receipt |
| Worker and monitoring | Healthy heartbeat and snapshot; paid age reflects the first verified payment; risk checks clear or become review; webhook admission and processing counters correspond to test mode, and inbox backlog drains |
| Real credit isolation | Incumbent processing balance is not increased by any test purchase; test receipts are not spendable credits |

Record release tag/SHA, time, test purchase reference, expected and actual results, relevant test delivery success, completed reconciliation and sanitised evidence in restricted acceptance records. Never record test card details together with personal identity. Do not deliberately break the production-hosted database, switch its keys, disable the webhook or inject failures on the admitted host: response loss, malformed evidence, concurrent expiry/payment, worker interruption and outage cases are covered by CI and may be exercised further in a disposable local environment.

## Monitoring and go/no-go

Use the [WeFix billing dashboard](https://maistudio.grafana.net/d/wefix-billing) with environment=production and payment_mode=test. Confirm private scrape admission, healthy snapshot, recent worker heartbeat, successful checkout/reconciliation/fulfilment, no unexpected pending/paid/review or webhook backlog and overdue risk checks. Expected deliberate test refund/dispute reviews should be recorded, not silently cleared. Read back the twelve configured alert rules and verify evaluation/routing. Keep rules paused until real metric ingestion, expected test signals, and alert routing have been accepted; activate only as a separate reviewed operational step. Never treat missing data as zero.

Record every applicable case as PASS, FAIL or NOT RUN. CI success and a catalogue probe are not deployed payment acceptance. Stripe Dashboard HTTP 200 confirms durable admission of an allowlisted valid event (or an already admitted duplicate), not completed reconciliation, successful payment or credit fulfilment. Live payment activation remains blocked on commercial package/tax/refund/dispute and retention decisions, native credit integration and identity cutover, actual live account and provider configuration, reviewed deployment admission and operational approval. No test receipt may be converted into live credits.

## Optional local developer runtime

The earlier disposable Compose candidate remains useful for local failure testing, not as a second public deployment. It binds only 127.0.0.1:3080 and uses a separate database/volume and synthetic Basic-auth identities alice and bob. Do not expose it through a public proxy or tunnel. Copy deploy/sandbox/sandbox.env.example to a private file outside Git and supply independent credentials and the actual test account/Prices. Use Stripe CLI authenticated to the intended test account with test webhook forwarding only to http://localhost:3080/api/stripe/webhook; its signing secret differs from the website endpoint. Start from the repository root:

~~~bash
docker compose --env-file "$HOME/.wefix-sandbox.env" -f deploy/sandbox/compose.yaml up --build -d
~~~

The two Basic passwords are the lowercase hex HMAC-SHA256 of wefix-sandbox:alice or wefix-sandbox:bob keyed by WEFIX_SANDBOX_ACCESS_TOKEN. Derive locally without logging credentials. Separate browser profiles provide isolation. Stop with the same Compose arguments and down; do not add -v unless intentionally discarding test evidence. The local candidate does not test real Google sign-in, public ingress or live credit allocation.
