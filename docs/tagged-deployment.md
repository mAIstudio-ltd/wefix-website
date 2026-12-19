# Tagged website deployment — prelaunch candidate

## Operator contract

This is scoped alignment with the RT release model, not a claim of full
Rogue Terrapin fleet or Playbook adoption. Reference the reviewed
[CI/CD standard](https://github.com/shtu84/rogueterrapin-playbook/blob/3c45e8d2f73e64ec4c290c766d60a24407b0eeca/docs/standards/ci-cd.md)
and [tagged release runbook](https://github.com/shtu84/rogueterrapin-playbook/blob/3c45e8d2f73e64ec4c290c766d60a24407b0eeca/docs/runbooks/tagged-production-release.md).
The canonical workflows are CI, Deploy UAT and Deploy Production. See [UAT deployment](uat-deployment.md) for automatic successful-main CI deployment to the separately enrolled UAT host. PR and main
pushes run CI; the extra main check is the owner's requested post-merge
gate. GitHub-hosted CI is deliberate: this repository is not enrolled
in the RT runner trust boundary and uses npm rather than the shared
pnpm CI interface.

Create an unused stable tag from reviewed main, push it once, open
Actions > Deploy Production, select that exact tag under Use workflow
from, and Run workflow. No production branch deployments, automatic tag-push
deployments, duplicate tag inputs or confirmation checkbox. Require the
canonical GitHub Actions CI check in an active main ruleset, PR merges
only, no routine bypass, and restrict release tags against unauthorized
creation, updates and deletion. The environment restricts deployment to
matching tags; the in-repo release resolver
(`deploy/website/reviewed_release.py`) additionally enforces stable
SemVer, exact remote tag/SHA, main containment, merged PR and exact-head
CI provenance. Never move or reuse tags. A source change consumes the next
patch tag. A retry of unchanged source verifies/reuses the existing
full-SHA image; one release tag per source SHA.

All Deploy Production steps live in this repository (release resolver,
image digest verification and pinned SSH setup); it uses no external
action repository. GitHub runs the workflow file from the selected tag,
so tags created before this change (v0.1.0) cannot deploy: release from a
new tag on main.

The prepare job has no production environment and publishes a GHCR image
with exact release labels. The protected deploy job receives a verified
digest and the production environment values; the host pulls only that
digest with a temporary packages:read job credential (private GHCR package
supported). No source-control clone key or long-lived registry login on
the host. No runtime secrets in images, build arguments, release artifacts,
workflow outputs or public assets. Production credentials are streamed over
pinned SSH stdin to the fixed, separately enrolled receiver.

### Repository rename and image identity

New releases use only `ghcr.io/maistudio-ltd/wefix-website` with OCI
source `https://github.com/mAIstudio-ltd/wefix-website`, the exact reviewed
revision and stable tag. The old `wefix_site` package is not renamed by
GitHub repository renaming. Do not copy, retag or delete its images as
part of this change. Before the first new release, verify that the new
package is private and linked to this repository with the required
Actions package write/read access (including initial package creation).
If package creation or association is not permitted, stop for the owner;
do not broaden token permissions or fall back to the old package.

Install the new reviewed receiver before dispatching a new release. For
an already enrolled host use the checksum-pinned maintenance procedure
in [analytics activation and receiver upgrade](analytics-activation-runbook.md);
for first enrolment install the reviewed receiver directly. A previously
tracked legacy digest remains valid only when read from the root-owned
`current.json` for local rollback; it is never accepted as a new release
or pulled by the new receiver. Retain the previous local image and release
bundle. Do not delete the old package or alter current.json. Use an unused
stable tag on reviewed main containing the rename; never replay an old
workflow to bypass the new identity check.

## Protected production environment

Keep the existing application/Grafana values under the GitHub production
environment, with exact names from the existing env examples. DATABASE_URL
is derived from POSTGRES_PASSWORD with percent encoding. Runtime secrets
must be independent literal single-line safe values; token admission binds
the exact Chatwoot credential and account/inbox. David's profile-token
exception and routing/retention acceptance remain in production-cutover.md.
The marker is a configuration interlock, not evidence of live permissions.
The hosting-only payload excludes MAI_WEFIX_CONTROL_URL and MAI_WEFIX_SERVICE_SECRET. Any prepared GitHub values can remain unused. The bridge secret must not be activated on control until legacy OAuth cutover is reviewed. The workflow does not modify control. Install the latest reviewed receiver at first enrolment; the earlier prototype receiver requires a different exact key inventory.

Additional connection values:

| Name | Type | Meaning |
| --- | --- | --- |
| DEPLOY_HOST | Variable | Verified stable website SSH endpoint |
| DEPLOY_PORT | Variable | SSH port, normally 22 |
| DEPLOY_USER | Variable | wefix-deploy |
| DEPLOY_SSH_KNOWN_HOSTS | Variable | Independently verified exact OpenSSH host-key line |
| DEPLOY_SSH_PRIVATE_KEY | Secret | Dedicated unencrypted Ed25519 deployment key |

The root-owned runtime files are /etc/wefix/website.env,
observability.env and logs.env, mode 0600. This intentionally uses
GitHub-managed runtime values for WeFix, rather than inheriting the RT
default of host-maintained secrets. Collector cloud credentials are not
included in the website file. Existing DB/session and private collector
credential changes are rejected pending explicit rotation/reconciliation.

## Host enrolment — separate operator change, not automatic

Do not deploy to control, and do not assume the website server already
has the required packages, capacity, firewall, ingress or backups.
Require amd64 Linux, at least 4 GB RAM, at least 5 GiB free after provisioning
(and adequate long-term image/data/backup storage), Docker Engine,
Compose v2, Python 3, outbound HTTPS, and local port 8082 available.
Inspect existing mAIstudio routes/services before enrollment. Require that no public reverse-proxy route exposes port 8082 until the separate cutover is approved. Neither the
workflow nor its receiver installs packages, changes SSH/firewall/Caddy,
resizes servers, opens DNS or modifies the other website.

On the independently verified website host, enrol a dedicated non-human
wefix-deploy account with key-only access, restrict authorized_keys, no
Docker group, no general sudo, no forwarding. Create the root-owned
0700 directories /opt/apps/wefix, /opt/apps/wefix/releases, /etc/wefix,
and /var/backups/wefix. Install a root-owned 0600 copy of /etc/machine-id
as /etc/wefix/host-id, and install the reviewed deploy/website/release.py
as /usr/local/sbin/wefix-deploy, root:root 0755, from the exact reviewed
source using the trusted human operator channel. Review the fixed
receiver's code and version before installing it; source on a tagged
release cannot silently replace the installed root helper. The only sudo
permission is the no-argument command /usr/local/sbin/wefix-deploy
(sudoers command followed by "" to prohibit arguments); validate with
visudo and a negative permission check. Receiver validates SUDO_USER,
machine ID, ownership, host class and fixed project. Review any existing
volume/release/config before enrolment; no automatic adoption. The
receiver's release-owned Compose bundle can control Docker, so the
protected product release is a privileged code trust boundary.

Generate the dedicated SSH key on the trusted operator workstation.
Install only its public key. Obtain the host Ed25519 public key and
fingerprint using the already authenticated operator connection or
provider console. Construct the exact known_hosts host token (brackets
and port for non-default port), compare fingerprints independently and
verify the dedicated key against it. Never discover trust during CI.
The private key belongs only in the GitHub secret and protected operator
custody. Do not run the protected release until enrolment is accepted.

## Private deployment transaction

The fixed host receiver validates the payload and independent tokens,
serializes changes, stages a SHA-keyed immutable deployment definition,
pulls the exact digest and checks source/version/revision labels.
Existing releases must be healthy and tracked; back up the dedicated
auth database and validate archive readability before writes. An empty
first installation provisions its own auth volume; never adopts an
unknown volume. Full restore and off-host backup proof remain required
before public launch. No automatic data restore, schema reversal, Docker
pruning or changes to shared service state.

Migrations execute once for the attempt from the selected image under
the declared non-root/read-only constraints. Start a private candidate
on the project's network without a published port; verify canonical
/health/ready exact tag/SHA, candidate-local correlated structured
health.ready log, landing page, anonymous ticket denial, metrics denial
and live public Chatwoot Help Centre read. Only then recreate the
loopback-bound website on port 8082. Verify it and persist current release
evidence. /readyz separately reports ticket configuration and processing=incumbent; it does not probe the external photo tool. A passing local readiness check is not live provider admission.

A failed replacement attempts the previous image/configuration, if
present, and checks its readiness. Migrations are not automatically
reversed. Failed first deployment or unverified/interrupted rollback
retains a root-only pending witness; no blind retries, no volume deletion,
no automatic restore over production. Operator reviews the actual
database/container/config state, reconciles and verifies before removing
the pending witness. Successful attempts delete temporary registry
credentials and previous protected env snapshots. Backup retention,
off-host copy, full restore rehearsal and disk monitoring are separate
host acceptance prerequisites.

Metrics/logs files and exact release collector source are staged (non-secret source files 0644 inside a root-only release directory, to permit non-root read-only bind mounts), but
collectors are not activated by this workflow. After admission, start
them from the accepted release directory using their separate Compose
projects and the corresponding /etc/wefix env files. Existing mAIstudio
collectors must remain unchanged. Review source/credential changes and
reconcile separately. Do not publish readiness or private telemetry
endpoints at the edge.

## Pages and public cutover

The repository still has the incumbent GitHub Pages deployment configured
in GitHub settings. The dynamic Pages workflow is not part of this source
workflow change. Freeze its existing published revision on an isolated
legacy branch if main must immediately stop publishing static changes.
Keep the landing page live until the replacement private backend is
accepted. Disable Pages only as part of the reviewed DNS cutover.
No release workflow changes DNS, Caddy, public traffic, OAuth control
activation, support article status or public launch state. Private deploy
success is not public production acceptance.

Before switching DNS: verify capacity, host firewall/TLS, backups and
restore, existing mAIstudio site, canonical www redirect and private
endpoint blocking. The current website is not a mechanically gated
team-only coming-soon application: it has external Google signup and
draft legal pages. Approve a bounded prelaunch route/access policy
before exposing it (or complete the public launch gates). Verify real
Google callback, two-user tickets/routing and processing/credit/media
acceptance, approved policy/retention and published content, waitlist
continuity, and existing sites after ingress activation. Keep publication,
DNS and provider cutovers separate and record their evidence in FIX-50,
FIX-54, FIX-56 and the relevant product launch tickets.

## Hosting-only parity

See [migration parity](migration-parity.md) for the incumbent landing-page contract and independent processing cutover. The original CTA and waitlist endpoints are deliberately retained for this migration. Do not activate the control bridge solely for the hosting change.

## Stripe on the first website release

The existing protected `production` environment supplies STRIPE_MODE, STRIPE_ACCOUNT_ID, STRIPE_PUBLISHABLE_KEY, WEFIX_CREDIT_PACKAGES as variables and STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET as secrets. The enrolled root receiver must be the reviewed version supporting this expanded exact inventory; do not install the older receiver. The first release accepts only the WeFix test account. The same website mounts billing and starts reconciliation; test credit receipts are stored locally, never granted to the incumbent processing service. Live payment admission and the native processing cutover require separate review and deployment credential inventory updates. The current incumbent photo tool remains unchanged. Use `/billing/checkout` for authenticated UAT, `/billing/history` for history, and `https://wefix.pics/api/stripe/webhook` for account-only snapshot events pinned to 2026-06-24.dahlia. Register the webhook in test mode and place its signing secret in the protected environment before deploying. Public DNS/edge and actual signed event delivery still require acceptance.

Follow the [Stripe test-mode acceptance runbook](stripe-sandbox-uat.md) for the read-only catalogue and purchase evidence commands, two-user browser acceptance, verified test webhook delivery and Grafana admission. All billing alerts stay paused until that operational acceptance; passing CI or private readiness alone is not payment acceptance.

## WeFix analytics runtime configuration (FIX-55)

The protected production variable GTM_CONTAINER_ID is optional. With no ID,
the sender retains the original Stripe-capable payload inventory. Before
sending a nonempty ID, verify the enrolled root receiver supports that key;
install only the reviewed replacement via the trusted operator channel.
See [analytics activation and receiver upgrade](analytics-activation-runbook.md)
for the one-time maintenance procedure, policy gate, acceptance and rollback.
No analytics deployment bypasses the existing tagged-release controls.
