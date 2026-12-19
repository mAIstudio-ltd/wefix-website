# Customer behaviour analytics

Two layers, so decisions don't rest only on the visitors who accept cookies.

| Layer | Who it covers | Where to read it | Consent |
| --- | --- | --- | --- |
| GA4 events through GTM | Visitors who accept analytics | GA4 (UAT 571014347, PROD 570064928) | Required. Nothing loads before "Accept" |
| First-party counters | Every visitor | Grafana Cloud (`/metrics` scrape) | Not needed: plain totals, no cookies, no identifiers |

Use Grafana for the true totals (sign-ups, purchases, revenue, consent rate) and
GA4 for journeys, funnels and drop-off among people who opted in. The
`analytics_consent` label on the page-view counter tells you what share of
traffic GA4 can see, so you can scale GA4 numbers up.

## Where tags load

Google code loads only with an accepted preference, on these pages:

- Public: `/`, `/help`, Help Centre categories and articles (unchanged).
- Signed in (new): `/sign-in` (query only `next=app|billing|tickets` and the
  fixed `error` flag), `/app` and its views, `/billing/history`.

It never loads on `/billing/checkout` or `/billing/return` (the pages with the
Stripe payment form), support tickets, account deletion, email sign-in links,
or any page with another query string. The checkout page records its steps in
this tab's session storage (only after "Accept"), and the next tracked page
sends them. Withdrawing consent clears that queue.

`page_location` is always a canonical address with no query or fragment.
Photo tool views are reported as virtual paths: `/app`, `/app/photos`,
`/app/account`, `/app/account/settings`, `/app/account/cards`, keeping any
language prefix such as `/es/`.

## GA4 events

Every event and parameter value is checked against a fixed list in
`js/analytics.js`. No email, name, account ID, photo, file name, URL, free text
or payment detail can be sent.

| Event | When | Parameters |
| --- | --- | --- |
| `page_view` | Each tracked page and photo tool view | `site_language` (`en`, `es`) |
| `photo_tool_open_requested` | Landing "Upload a photo" click | none |
| `waitlist_joined` | Waitlist accepted | none |
| `pricing_viewed` | Landing pricing section 40% on screen, once per page | none |
| `language_switched` | Language switcher click | `language` |
| `sign_in_started` | Provider button pressed | `method` (`google`, `apple`, `microsoft`, `email`) |
| `sign_in_failed` | Sign-in page shows an error | `reason` (`failed`, `not_linked`) |
| `sign_up` / `login` | First tracked page after a sign-in started in this tab; the server says whether the account is new | `method` |
| `photo_selected` | Valid photo chosen | `file_type` (`jpeg`, `png`, `webp`), `size_band` (`under_1mb`, `1_5mb`, `5_25mb`) |
| `photo_rejected` | Wrong type, too big, or can't preview | `reason` (`type`, `size`, `preview`) |
| `photo_fix_requested` | Fix form submitted (live once processing is connected) | `fix_mode`, `target_size`, `colorize` |
| `buy_credits_clicked` | "Buy credits" in the account area | none |
| `begin_checkout` | Payment form opened for a package | GA4 ecommerce: `currency`, `value`, `items` |
| `purchase` | Payment verified by the server | ecommerce plus `transaction_id` (the site's own random purchase UUID) |
| `checkout_cancelled` | Customer changed package / cancelled | none |

Test-mode payments are recorded only on `uat.wefix.pics`, never in production
GA4. GA4 de-duplicates purchases by `transaction_id`.

## GTM and GA4 setup (per container, UAT first)

`node deploy/analytics/generate-gtm-plan.mjs` prints the full recipe: one exact
trigger and one consent-gated GA4 event tag per event, plus data layer
variables `event_params.<name>`. The existing three landing tags keep their
names. Then in GA4:

1. Admin > Custom definitions: add event-scoped dimensions for `method`,
   `reason`, `language`, `site_language`, `file_type`, `size_band`, `fix_mode`,
   `target_size`, `colorize`.
2. Admin > Events: mark `sign_up` and `purchase` as key events.
3. Explore > Funnel: landing `page_view` > `pricing_viewed` >
   `sign_in_started` > `sign_up` > `photo_selected` > `begin_checkout` >
   `purchase`.

## Grafana counters

| Metric | Labels | Use |
| --- | --- | --- |
| `wefix_product_page_views_total` | `page` (landing, help, sign_in, app, checkout, purchase_history), `locale`, `analytics_consent` (accepted, rejected, none) | Traffic per step and the consent rate |
| `wefix_product_events_total` | `event` (sign_up, session_started, sign_in_failed, waitlist_joined, account_deletion_requested) | Sign-ups, sign-ins, churn |
| `wefix_product_sign_in_methods_added_total` | `provider` | Which sign-in options people use |
| `wefix_billing_fulfilled_purchases` | `package`, `currency`, `payment_mode` | Sales per package (from the database) |
| `wefix_billing_fulfilled_amount_minor` | same | Revenue in cents (from the database) |
| `wefix_billing_operations_total{operation="checkout"}` | existing | Checkouts opened |

The counters reset when the website restarts; use `increase()` or `rate()`.
The billing gauges are read from the database on each scrape, so they are
lifetime totals.

## Before production

- Update the privacy and cookie policy text (David): analytics now also run on
  the sign-in, photo tool and purchase history pages, after consent.
- Repeat the GTM setup in the production container and check it in Tag
  Assistant and DebugView, including no requests before consent or after
  withdrawal, and no Google requests on the checkout page.
