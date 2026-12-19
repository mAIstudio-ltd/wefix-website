# Sign-in providers

WeFix offers Google, Apple and Microsoft sign-in. Google is required. Apple and
Microsoft each appear on the sign-in page only when all of their settings are
present, so each environment can switch them on separately.

Email sign-in links are already built (Better Auth magic link) and switch on
once a transactional email provider is configured (FIX-61).

## How accounts are linked

- One WeFix account per email address.
- Signing in with a new provider joins the existing account only when the
  provider says the email is verified and the existing account's email is
  verified too. Otherwise the person sees "This email already has a WeFix
  account that uses a different sign-in option" and nothing is created.
- Microsoft is limited to personal accounts (Outlook, Hotmail, Live). Work and
  school tenants are refused, because a tenant admin can set any email on them.
- Apple "Hide my email" relay addresses are separate accounts, because the
  address differs.
- The identity sent to the processing service is fixed the first time an account
  is seen (`wefix_identity_subjects`): the Google account ID for accounts that
  started with Google (as before), otherwise `email:<website user id>`. Linking
  another provider later never changes it.
- Account deletion removes every linked sign-in and the fixed identity, so the
  person can sign up again straight away with any provider.

## Apple setup

Needs an Apple Developer Program membership (99 USD a year). Enrol as the
company if you want "mAIstudio" rather than a personal name on the consent
screen; company enrolment needs a D-U-N-S number.

In [Certificates, Identifiers & Profiles](https://developer.apple.com/account/resources/identifiers/list):

1. **Identifiers → App IDs → +**: create an App ID (for example
   `pics.wefix.web`) and tick **Sign in with Apple**.
2. **Identifiers → Services IDs → +**: create a Services ID (for example
   `pics.wefix.signin`). This is `APPLE_CLIENT_ID`. Tick **Sign in with Apple**,
   click **Configure**, pick the App ID above, then add:
   - Domains: `uat.wefix.pics`, `wefix.pics`
   - Return URLs: `https://uat.wefix.pics/api/auth/callback/apple`,
     `https://wefix.pics/api/auth/callback/apple`
3. **Keys → +**: create a key with **Sign in with Apple** enabled, linked to the
   App ID. Download the `.p8` file (Apple only lets you download it once). The
   Key ID is `APPLE_KEY_ID`. Your Team ID (top right of the portal) is
   `APPLE_TEAM_ID`.
4. `APPLE_PRIVATE_KEY` is the key on one line, without the BEGIN/END lines:
   `grep -v -- ----- AuthKey_XXXXXXXXXX.p8 | tr -d '\n'`
5. Once transactional email exists (FIX-61), register the sending domain under
   **Services → Sign in with Apple for Email Communication**, or emails to relay
   addresses are dropped.

The website signs Apple's client secret itself from the key and renews it
daily, so nothing needs rotating every six months.

## Microsoft setup

Needs a free Azure account (it creates the Microsoft Entra directory).

In the [Entra admin centre](https://entra.microsoft.com) → **App registrations → New registration**:

1. Name: `WeFix`. Supported account types: **Personal Microsoft accounts only**.
2. Redirect URI, platform **Web**: `https://uat.wefix.pics/api/auth/callback/microsoft`.
   Afterwards, under **Authentication**, add
   `https://wefix.pics/api/auth/callback/microsoft`.
3. The **Application (client) ID** on the overview page is `MICROSOFT_CLIENT_ID`.
4. **Certificates & secrets → New client secret**. Copy the **Value** (not the
   Secret ID) into `MICROSOFT_CLIENT_SECRET`. Secrets last at most 24 months, so
   set a reminder to renew it.
5. Optional: under **Branding & properties**, add the logo, terms and privacy
   URLs so the consent screen looks finished.

## Where the settings go

GitHub → wefix-website → Settings → Environments → `uat` (and later
`production`):

| Name | Kind |
| --- | --- |
| `APPLE_CLIENT_ID`, `APPLE_TEAM_ID`, `APPLE_KEY_ID` | Variable |
| `APPLE_PRIVATE_KEY` | Secret |
| `MICROSOFT_CLIENT_ID` | Variable |
| `MICROSOFT_CLIENT_SECRET` | Secret |

Before adding them to an environment, reinstall the deploy receiver on that
server (`deploy/website/release.py`), the same way as for `GTM_CONTAINER_ID`.
An older receiver refuses settings it does not know. Until the settings are
added, deploys leave them out and only Google shows.
