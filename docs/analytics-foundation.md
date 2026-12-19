# FIX-55 — Analytics foundation

Production tracking remains OFF. FIX-19 is the policy approval dependency.
The protected production GitHub environment variable `GTM_CONTAINER_ID` is
passed by the deploy job through the validated runtime payload to website.env.
It is public configuration, not a credential. Empty values are allowed.
The enrolled root helper at /usr/local/sbin/wefix-deploy must be updated using
the existing reviewed host enrollment procedure BEFORE deploying this revision:
the previous strict payload inventory rejects the new key. The new helper
accepts legacy payloads without the key as well. Do not weaken the allowlist.

The server configuration and browser event contract are intentionally dormant:
no GTM script, consent storage, tag network requests, CSP exceptions or event
hooks are enabled by this PR. Existing marketing parity remains unchanged.
A subsequent reviewed change following FIX-19 must implement consent UI,
withdrawal, retention, narrowly scoped CSP, and the loader; use explicit
sanitized page location/referrer and disable automatic URL/form collection.
Do not enable GTM on support, authentication, payment or photo pages without
a separately reviewed data minimization design (now in analytics-events.md for
sign-in, the photo tool and purchase history; payment and support pages still
never load tags). The current public landing
links to the incumbent photo tool on djgl.lol; upload/processing/download
instrumentation needs that code path or a reviewed native migration.
Purchase is deliberately excluded from the generic browser contract:
only verified live payments, deduplicated by transaction ID, may count.
Current Stripe test payments must not enter production GA4.

GTM container: GTM-KP4VPD6Z. GA4 measurement ID belongs in GTM, not this repo.
Before publication use Tag Assistant and GA4 DebugView to prove zero requests
before consent, after rejection, and after withdrawal; review the actual
payloads and check event accuracy, no personal data, and no test revenue.

## Consent loader (second implementation phase)

The code now implements a dormant first-party preference UI and basic consent
loader. The reviewed source-level policy gate remains false; no controls,
cookies, expanded CSP or third-party requests are enabled in production.
The preference is a proposed versioned Secure, host-only cookie, with a
provisional 180-day lifetime for approval under FIX-19. Accept and reject are
equally styled. A saved choice triggers a fresh document; only an accepted
choice on a clean production landing URL receives the Google CSP allowances.
No noscript iframe, Google Ads endpoints, unsafe-eval or preview exceptions.
Withdrawal disables the application event API, queues denied consent, clears
known GA cookies and reloads. Other tabs reconcile via broadcast and focus.
Already-loaded third-party code cannot be reliably unloaded without navigation;
verify withdrawal/network behavior with the actual container before approval.

GTM launch checklist:
- Use Consent Initialization with a first-party consent template reading the
  approved preference; advertising consent must remain denied. Require analytics
  consent for each analytics tag; do not rely solely on built-in checks.
- No advertising, custom HTML, automatic form collection, enhanced measurement,
  user-provided data, Google signals, URL passthrough or cross-domain linking.
- Disable automatic page views. Explicitly map the wefix_page_view event to
  GA4 page_view with page_location and page_referrer from the data layer.
  Validate all payload fields; the GTM runtime itself can read the document.
- Configure GA4 retention and cookie scope; confirm the proposed preference
  lifetime and policy text. Add a persistent privacy settings entry on other
  customer-facing pages before enabling collection beyond the landing page.
- Test rejection, acceptance, reload, withdrawal, duplicate cookies, multiple
  tabs, blocked cookie storage, and no tracking on query URLs or arbitrary fragments (only exact public section anchors are eligible).
- Preview/DebugView validation may require a separate non-production CSP;
  never broaden production CSP merely to enable preview tooling.
- Do not flip analyticsPolicyApproved until FIX-19 and container review are
  complete. The actual container and network behavior have not been tested.
