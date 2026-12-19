# Account email (Amazon SES)

The website sends four account emails through Amazon SES, in the visitor's language (English or Spanish):

| Email | When | If sending fails |
| --- | --- | --- |
| Sign-in link | Someone asks for an email sign-in link | The visitor sees "Unable to send a link" |
| Welcome | A new account is created (any sign-in method) | Logged as `email_send_failed`, sign-up continues |
| New sign-in method alert | A sign-in method is added to an existing account (for example Apple added to a Google account) | Logged as `email_send_failed`, sign-in continues |
| Deletion notice | Someone deletes their account | Logged as `email_send_failed`, deletion continues |

Payment receipts are sent by Stripe, not by the website. Before each checkout the website sets the Stripe customer's preferred language to the page's language, so the receipt email matches it. This needs the Stripe key to allow Customer updates; without it checkout still works and receipts use the Dashboard's default language. Marketing email is not sent from here.

The page language reaches the server through the `X-WeFix-Locale` header (scripts) or a `locale` form field, then the browser's languages.

Text lives in the `email` section of `locales/<code>.json`. The code is in `server/transactional-email.mjs`; it calls the SES v2 `SendEmail` API directly with AWS Signature Version 4, so no AWS SDK is installed.

## Settings

Set all four in each GitHub environment (`uat`, `production`), or none to turn email off:

| Name | Kind | Value |
| --- | --- | --- |
| `SES_REGION` | variable | `eu-west-1` |
| `SES_ACCESS_KEY_ID` | variable | Access key ID of the website's own IAM user (starts `AKIA`) |
| `SES_SECRET_ACCESS_KEY` | secret | That key's secret |
| `EMAIL_FROM` | variable | A bare address on wefix.pics, for example `no-reply@wefix.pics`. Messages show it as `WeFix <address>` |

`SES_EVENTS_TOPIC_ARN` (variable) is optional; see "Bounces and complaints".

A partial set stops the website starting, and the deploy receiver refuses it. Before the first deploy with these settings, root must reinstall `deploy/website/release.py` on that VPS, because older receivers refuse keys they don't know.

The email sign-in form also needs the processing service (`MAI_WEFIX_CONTROL_URL`) configured, because it lives on the photo tool page. Welcome and deletion emails only need the four settings above.

## AWS setup (one time, region eu-west-1)

1. **Domain.** `wefix.pics` must be a verified identity in SES with DKIM "Successful". It is, as of 19 December 2026.
2. **IAM user.** Create a user just for the website, for example `wefix-website-ses-send`, with no console access and this inline policy (replace the account ID):

   ```json
   {
     "Version": "2012-10-17",
     "Statement": [{
       "Effect": "Allow",
       "Action": "ses:SendEmail",
       "Resource": "arn:aws:ses:eu-west-1:<account-id>:identity/wefix.pics",
       "Condition": {"StringLike": {"ses:FromAddress": "*@wefix.pics"}}
     }]
   }
   ```

   Create one access key for it. Put the key ID in the `SES_ACCESS_KEY_ID` variable and the secret in the `SES_SECRET_ACCESS_KEY` secret. Never paste the secret anywhere else. Don't reuse the Help Centre's SMTP user.
3. **Bounces and complaints.** See the next section.
4. **Custom MAIL FROM (recommended).** Set `mail.wefix.pics` as the identity's MAIL FROM domain and add the MX and SPF TXT records SES shows. This lets SPF align with the From address as well as DKIM.
5. **DMARC.** Publish `_dmarc.wefix.pics` as TXT, starting with `v=DMARC1; p=none; rua=mailto:<reporting address>` and tightening to `p=quarantine` once reports look clean.

## Bounces and complaints

The website keeps its own list of addresses that bounced or complained (`wefix_email_suppressions`, stored as SHA-256 hashes only). After a permanent bounce nothing more is sent to that address. After a complaint only sign-in links are sent, because the person asks for those. SES's account-level suppression list stays on as a second safety net.

AWS setup, in eu-west-1:

1. Create an SNS topic, for example `wefix-ses-events`.
2. Create a configuration set, for example `wefix-website`, with an event destination of type SNS for **Bounce** and **Complaint** events, pointing at that topic. Set it as the default configuration set of the `wefix.pics` identity.
3. Add an HTTPS subscription to the topic with endpoint `https://wefix.pics/api/email/ses-events` (on UAT, include the basic-auth user and password in the URL: `https://user:password@uat.wefix.pics/api/email/ses-events`).
4. Set the topic ARN as the `SES_EVENTS_TOPIC_ARN` variable in that GitHub environment and deploy. The website confirms the subscription by itself and logs `ses_events_subscribed`.

Only messages signed by SNS for that topic are accepted; anything else gets 403.

## Checking it works

After deploying to UAT with the settings, request a sign-in link on `/app` and on `/es/app`. Each should arrive within a minute, in the right language, from `WeFix <no-reply@wefix.pics>`, and pass DKIM (Gmail: "Show original").
