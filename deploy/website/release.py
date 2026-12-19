#!/usr/bin/python3 -I
"""Fixed WeFix deployment protocol: hosted runner emits; enrolled root host applies.
No shell interpolation, runtime Git checkout, secret-bearing artifacts or public edge changes.
"""
from __future__ import annotations

import fcntl
import hashlib
import hmac
import json
import os
import pathlib
import re
import shutil
import stat
import subprocess
import sys
import tempfile
import time
import urllib.parse
import uuid

Path = pathlib.Path
ROOT = Path("/opt/apps/wefix")
CONFIG = Path("/etc/wefix")
BACKUPS = Path("/var/backups/wefix")
MARKER = CONFIG / "host-id"
SCOPE_MARKER = CONFIG / "deployment-environment"
CURRENT = ROOT / "current.json"
PENDING = ROOT / "pending"
VOLUME = "wefix-website_auth-db"
PROJECT = "wefix-website"
CANDIDATE = "wefix-website-release-candidate"
REPOSITORY = "ghcr.io/maistudio-ltd/wefix-website"
UAT_REPOSITORY = REPOSITORY + "-uat"
UAT_TAG = "v0.0.0"
SOURCE = "https://github.com/mAIstudio-ltd/wefix-website"
LEGACY_REPOSITORY = "ghcr.io/maistudio-ltd/wefix_site"
MAX_PAYLOAD = 2 * 1024 * 1024
TAG = re.compile(r"v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)")
SHA = re.compile(r"[a-f0-9]{40}")
IMAGE = re.compile(re.escape(REPOSITORY) + r"@sha256:[a-f0-9]{64}")
LEGACY_IMAGE = re.compile(re.escape(LEGACY_REPOSITORY) + r"@sha256:[a-f0-9]{64}")
# Deliberately narrow literal dotenv grammar. No dollar expansion, quotes,
# backslashes, whitespace, comments or multiline secrets. URL-safe random
# secrets and the expected provider tokens are supported.
PRODUCTION_GTM = "GTM-KP4VPD6Z"
GTM = re.compile(r"GTM-[A-Z0-9]{4,20}")
VALUE = re.compile(r"[A-Za-z0-9._~:/@%?&+=,-]{1,4096}")
WEBSITE = (
    "BETTER_AUTH_URL", "BETTER_AUTH_TRUSTED_ORIGINS", "GOOGLE_CLIENT_ID",
    "GOOGLE_CLIENT_SECRET", "BETTER_AUTH_SECRET", "POSTGRES_PASSWORD",
    "CHATWOOT_BASE_URL", "CHATWOOT_HELP_CENTRE_PORTAL_SLUG",
    "CHATWOOT_ACCOUNT_ID", "CHATWOOT_INBOX_ID", "CHATWOOT_API_ACCESS_TOKEN",
    "MAI_SUPPORT_CREDENTIAL_ADMISSION", "MAI_METRICS_TOKEN", "MAI_LOGS_TOKEN",
    "MAI_LOGS_ENVIRONMENT",
    "STRIPE_MODE", "STRIPE_ACCOUNT_ID", "STRIPE_PUBLISHABLE_KEY",
    "STRIPE_SECRET_KEY", "STRIPE_WEBHOOK_SECRET", "WEFIX_CREDIT_PACKAGES",
    "GTM_CONTAINER_ID",
    "APPLE_CLIENT_ID", "APPLE_TEAM_ID", "APPLE_KEY_ID", "APPLE_PRIVATE_KEY",
    "MICROSOFT_CLIENT_ID", "MICROSOFT_CLIENT_SECRET",
    "SES_REGION", "SES_ACCESS_KEY_ID", "SES_SECRET_ACCESS_KEY", "EMAIL_FROM",
    "SES_EVENTS_TOPIC_ARN",
)
# Extra sign-in providers are optional, but each is all-or-nothing.
SIGNIN_GROUPS = (
    ("APPLE_CLIENT_ID", "APPLE_TEAM_ID", "APPLE_KEY_ID", "APPLE_PRIVATE_KEY"),
    ("MICROSOFT_CLIENT_ID", "MICROSOFT_CLIENT_SECRET"),
)
# Account email through Amazon SES is optional and all-or-nothing too.
EMAIL_GROUP = ("SES_REGION", "SES_ACCESS_KEY_ID", "SES_SECRET_ACCESS_KEY", "EMAIL_FROM")
GROUPS = SIGNIN_GROUPS + (EMAIL_GROUP,)
OPTIONAL = ("GTM_CONTAINER_ID", "SES_EVENTS_TOPIC_ARN") + sum(GROUPS, ())
METRICS = (
    "MAI_METRICS_TOKEN", "MAI_OBSERVABILITY_HOST", "MAI_OBSERVABILITY_ENVIRONMENT",
    "MAI_REMOTE_WRITE_URL", "MAI_GRAFANA_METRICS_USER", "MAI_GRAFANA_METRICS_TOKEN",
)
LOGS = (
    "MAI_LOGS_TOKEN", "MAI_LOGS_HOST", "MAI_LOGS_ENVIRONMENT",
    "MAI_LOKI_URL", "MAI_GRAFANA_LOGS_USER", "MAI_GRAFANA_LOGS_TOKEN",
)
KEYS = set(WEBSITE + METRICS + LOGS)
SECRETS = (
    "BETTER_AUTH_SECRET", "GOOGLE_CLIENT_SECRET", "POSTGRES_PASSWORD",
    "CHATWOOT_API_ACCESS_TOKEN", "MAI_METRICS_TOKEN",
    "MAI_LOGS_TOKEN", "MAI_GRAFANA_METRICS_TOKEN", "MAI_GRAFANA_LOGS_TOKEN",
    "STRIPE_SECRET_KEY", "STRIPE_WEBHOOK_SECRET",
)
BUNDLE = (
    "deploy/website/compose.yaml", "deploy/website/Caddyfile.example",
    "deploy/observability/compose.yaml", "deploy/observability/logs.compose.yaml",
    "deploy/observability/config.alloy", "deploy/observability/activate.sh",
    "deploy/observability/log_collector.py", "deploy/observability/loki_sender.py",
    "deploy/observability/log_validation.py",
)
ENV_NAMES = ("website.env", "observability.env", "logs.env")
SAFE_ENV = {
    "PATH": "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
    "HOME": "/root", "LANG": "C.UTF-8", "DOCKER_HOST": "unix:///var/run/docker.sock",
}


class Hold(RuntimeError):
    """Only fixed, redacted diagnostic messages may be raised as Hold."""


def require(condition, message):
    if not condition:
        raise Hold(message)


def matches(pattern, value):
    return isinstance(value, str) and bool(re.fullmatch(pattern, value))


def admission(token):
    payload = json.dumps([
        "wefix-customer-chatwoot-admission-v2",
        "https://support.rogueterrapin.io", 5, 9, token
    ], ensure_ascii=True, separators=(",", ":")).encode("ascii")
    return "v2:" + hashlib.sha256(payload).hexdigest()


def validate_stripe(c):
    # This first website release admits only Stripe test payments. Real
    # fulfilment requires the separately enrolled processing/credit bridge.
    require(c["STRIPE_MODE"] == "test", "Live Stripe admission requires a reviewed deployment update")
    require(c["STRIPE_ACCOUNT_ID"] == "acct_1UmxSAPYrEcG2Oxt", "Incorrect WeFix test account")
    for key, pattern in (
        ("STRIPE_SECRET_KEY", r"(sk|rk)_test_[A-Za-z0-9]+"),
        ("STRIPE_PUBLISHABLE_KEY", r"pk_test_[A-Za-z0-9]+"),
        ("STRIPE_WEBHOOK_SECRET", r"whsec_[A-Za-z0-9]+"),
    ):
        require(matches(pattern, c[key]), "Invalid Stripe credential: " + key)
    raw = c["WEFIX_CREDIT_PACKAGES"]
    require(isinstance(raw, str) and len(raw) <= 8192, "Invalid Stripe catalogue")
    try:
        packages = json.loads(raw)
    except (ValueError, TypeError):
        raise Hold("Invalid Stripe catalogue") from None
    require(isinstance(packages, list) and 1 <= len(packages) <= 20, "Invalid Stripe catalogue")
    ids, prices = set(), set()
    for p in packages:
        require(isinstance(p, dict) and set(p) == {"id", "price", "credits", "amount", "currency"}, "Invalid Stripe package")
        require(matches(r"[a-z][a-z0-9_-]{0,39}", p["id"]) and matches(r"price_[A-Za-z0-9]+", p["price"]), "Invalid Stripe package identity")
        require(type(p["credits"]) is int and 1 <= p["credits"] <= 100000 and type(p["amount"]) is int and 1 <= p["amount"] <= 99999999, "Invalid Stripe package amount")
        require(p["currency"] in ("eur", "usd", "gbp", "cad", "aud"), "Invalid Stripe currency")
        require(p["id"] not in ids and p["price"] not in prices, "Duplicate Stripe package")
        ids.add(p["id"])
        prices.add(p["price"])


def validate_config(c, *, scope="production"):
    require(scope in ("production", "uat"), "Unknown deployment scope")
    is_uat = scope == "uat"
    require(isinstance(c, dict), "Unexpected runtime key inventory")
    absent = KEYS - set(c)
    require(set(c) <= KEYS and absent <= set(OPTIONAL), "Unexpected runtime key inventory")
    for keys in GROUPS:
        require(set(keys) <= absent or not set(keys) & absent, "Unexpected runtime key inventory")
    # Old UAT configurations with both support fields empty remain valid for rollback.
    # Any enabled configuration must pass exactly the same credential admission as production.
    support_disabled = is_uat and c["CHATWOOT_API_ACCESS_TOKEN"] == "" and c["MAI_SUPPORT_CREDENTIAL_ADMISSION"] == ""
    for key in sorted(KEYS):
        if support_disabled and key in ("CHATWOOT_API_ACCESS_TOKEN", "MAI_SUPPORT_CREDENTIAL_ADMISSION"):
            continue
        if key == "GTM_CONTAINER_ID":
            gtm = c.get(key, "")
            if is_uat:
                # UAT may use its own test container, never the production one.
                require(gtm != PRODUCTION_GTM, "Production analytics is disabled in UAT")
                require(gtm == "" or GTM.fullmatch(gtm), "Invalid UAT GTM container")
            else:
                require(gtm in ("", PRODUCTION_GTM), "GTM container is not the reviewed WeFix destination")
            continue
        if key == "WEFIX_CREDIT_PACKAGES":
            continue
        if key in OPTIONAL and key not in c:
            continue
        require(isinstance(c[key], str) and VALUE.fullmatch(c[key]), "Missing or unsafe setting: " + key)
    validate_stripe(c)
    origin = "https://uat.wefix.pics" if is_uat else "https://wefix.pics"
    environment = "uat" if is_uat else "production"
    fixed = {
        "BETTER_AUTH_URL": origin,
        "BETTER_AUTH_TRUSTED_ORIGINS": origin,
        "CHATWOOT_BASE_URL": "https://support.rogueterrapin.io",
        "CHATWOOT_HELP_CENTRE_PORTAL_SLUG": "wefix",
        "CHATWOOT_ACCOUNT_ID": "5", "CHATWOOT_INBOX_ID": "9",
        "MAI_OBSERVABILITY_ENVIRONMENT": environment,
        "MAI_LOGS_ENVIRONMENT": environment,
    }
    for key, value in fixed.items():
        require(c[key] == value, "Incorrect scope: " + key)
    for key in ("MAI_OBSERVABILITY_HOST", "MAI_LOGS_HOST"):
        require(not is_uat or c[key] == "wefix-uat", "Incorrect UAT collector host")
        require(matches(r"wefix-[a-z0-9](?:[a-z0-9-]{0,51}[a-z0-9])?", c[key]), "Invalid host label: " + key)
    require(c["MAI_OBSERVABILITY_HOST"] == c["MAI_LOGS_HOST"], "Collector host aliases differ")
    require(matches(r"[A-Za-z0-9_-]+\.apps\.googleusercontent\.com", c["GOOGLE_CLIENT_ID"]), "Invalid Google client ID")
    for key, minimum in (("BETTER_AUTH_SECRET", 48), ("POSTGRES_PASSWORD", 32),
                         ("GOOGLE_CLIENT_SECRET", 16), ("CHATWOOT_API_ACCESS_TOKEN", 16)):
        if support_disabled and key == "CHATWOOT_API_ACCESS_TOKEN":
            continue
        require(len(c[key]) >= minimum and len(c[key]) <= 512, "Invalid secret length: " + key)
    for key in ("MAI_METRICS_TOKEN", "MAI_LOGS_TOKEN"):
        require(matches(r"[A-Za-z0-9_-]{32,128}", c[key]), "Invalid private collector token: " + key)
    for key in ("MAI_GRAFANA_METRICS_TOKEN", "MAI_GRAFANA_LOGS_TOKEN"):
        require(matches(r"glc_[A-Za-z0-9_+/=-]{32,4092}", c[key]), "Invalid Grafana write token: " + key)
    if "APPLE_CLIENT_ID" in c:
        require(matches(r"[A-Za-z0-9][A-Za-z0-9.-]{2,154}", c["APPLE_CLIENT_ID"]), "Invalid Apple Services ID")
        require(matches(r"[A-Z0-9]{10}", c["APPLE_TEAM_ID"]) and matches(r"[A-Z0-9]{10}", c["APPLE_KEY_ID"]), "Invalid Apple team or key ID")
        # The .p8 key's base64 body on one line.
        require(matches(r"[A-Za-z0-9+/]{100,400}={0,2}", c["APPLE_PRIVATE_KEY"]), "Invalid Apple private key")
    if "MICROSOFT_CLIENT_ID" in c:
        require(matches(r"[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}", c["MICROSOFT_CLIENT_ID"]), "Invalid Microsoft client ID")
        require(16 <= len(c["MICROSOFT_CLIENT_SECRET"]) <= 512, "Invalid secret length: MICROSOFT_CLIENT_SECRET")
    if "SES_REGION" in c:
        require(matches(r"[a-z]{2}(?:-[a-z]+)+-[0-9]", c["SES_REGION"]), "Invalid SES region")
        require(matches(r"(?:AKIA|ASIA)[A-Z0-9]{16}", c["SES_ACCESS_KEY_ID"]), "Invalid SES access key ID")
        require(matches(r"[A-Za-z0-9/+=]{40}", c["SES_SECRET_ACCESS_KEY"]), "Invalid SES secret access key")
        require(matches(r"[^@\s]+@(?:[a-z0-9-]+\.)*wefix\.pics", c["EMAIL_FROM"]), "Invalid email sender")
    if "SES_EVENTS_TOPIC_ARN" in c:
        require("SES_REGION" in c, "SES events need account email settings")
        require(matches(r"arn:aws:sns:[a-z]{2}(?:-[a-z]+)+-[0-9]:[0-9]{12}:[A-Za-z0-9_-]{1,256}", c["SES_EVENTS_TOPIC_ARN"]), "Invalid SES events topic")
    secrets = [k for k in SECRETS + ("APPLE_PRIVATE_KEY", "MICROSOFT_CLIENT_SECRET", "SES_SECRET_ACCESS_KEY") if k in c]
    require(len({c[k] for k in secrets}) == len(secrets), "Runtime credentials must be independent")
    if not support_disabled:
        require(hmac.compare_digest(c["MAI_SUPPORT_CREDENTIAL_ADMISSION"], admission(c["CHATWOOT_API_ACCESS_TOKEN"])),
                "Chatwoot admission does not match the WeFix credential")
    require(matches(r"https://prometheus-[a-z0-9](?:[a-z0-9-]{0,50}[a-z0-9])?\.grafana\.net/api/prom/push", c["MAI_REMOTE_WRITE_URL"]),
            "Invalid Grafana metrics URL")
    require(matches(r"https://logs-[a-z0-9](?:[a-z0-9-]{0,50}[a-z0-9])?\.grafana\.net/loki/api/v1/push", c["MAI_LOKI_URL"]),
            "Invalid Grafana logs URL")
    for key in ("MAI_GRAFANA_METRICS_USER", "MAI_GRAFANA_LOGS_USER"):
        require(matches(r"[1-9][0-9]{0,19}", c[key]), "Invalid Grafana instance ID: " + key)


def validate_release(r, *, previously_installed=False, scope="production"):
    require(scope in ("production", "uat"), "Unknown deployment scope")
    require(isinstance(r, dict) and set(r) == {"tag", "sha", "image"}, "Invalid release inventory")
    require(matches(TAG, r["tag"]) and matches(SHA, r["sha"]) and r["sha"] != "0"*40,
            "Invalid immutable release identity")
    # The old package is accepted only from the root-owned current record,
    # never from a new deployment payload or a registry pull.
    if scope == "uat":
        require(r["tag"] == UAT_TAG and matches(re.escape(UAT_REPOSITORY) + r"@sha256:[a-f0-9]{64}", r["image"]),
                "Expected UAT-only image digest and version")
    else:
        require(matches(IMAGE, r["image"]) or
                (previously_installed and matches(LEGACY_IMAGE, r["image"])),
                "Expected WeFix GHCR digest")


def validate_payload(payload, *, scope="production"):
    require(isinstance(payload, dict) and set(payload) == {"release", "config", "files", "registry"},
            "Invalid deployment protocol")
    validate_release(payload["release"], scope=scope)
    validate_config(payload["config"], scope=scope)
    files = payload["files"]
    require(isinstance(files, dict) and set(files) == set(BUNDLE), "Unexpected release file inventory")
    require(all(isinstance(v, str) and 0 < len(v.encode("utf-8")) <= 256*1024 for v in files.values()),
            "Invalid release file size")
    registry = payload["registry"]
    require(isinstance(registry, dict) and set(registry) == {"user", "token"}, "Invalid registry credentials")
    # GitHub installation tokens can now be stateless JWT-based ghs_APPID_JWT
    # values. Treat them as opaque bounded ASCII, not fixed-length secrets;
    # Docker receives the token only via stdin, never args or logs.
    require(matches(r"[A-Za-z0-9-]{1,80}(?:\[bot\])?", registry["user"]) and
            matches(r"[A-Za-z0-9_.-]{20,8192}", registry["token"]), "Invalid temporary registry identity")


def render_config(c, *, scope="production", compose_dotenv=True):
    validate_config(c, scope=scope)
    def env(keys):
        # Compose strips single-quoted dotenv values; docker run --env-file
        # does not. Render each parser's syntax explicitly. All catalogue
        # fields are validated safe literals before compact JSON encoding.
        quote = "'" if compose_dotenv else ""
        return "".join(f"{key}={c.get(key, '')}\n" if key != "WEFIX_CREDIT_PACKAGES" else key+"="+quote+json.dumps(json.loads(c[key]),separators=(",",":"))+quote+"\n" for key in keys)
    db = "DATABASE_URL=postgresql://wefix:" + urllib.parse.quote(c["POSTGRES_PASSWORD"], safe="") + "@db:5432/wefix\n"
    return {"website.env": env(WEBSITE)+db, "observability.env": env(METRICS), "logs.env": env(LOGS)}


def runtime_config(environ):
    # A blank optional GTM value needs no wire key. The legacy receiver
    # accepts its original inventory; the new receiver renders an empty ID.
    # Unset sign-in providers are left out the same way, so this release can
    # still deploy to a receiver installed before they existed.
    config = {k: environ.get(k, "") for k in KEYS}
    for key in OPTIONAL:
        if config[key] == "":
            del config[key]
    return config


def emit(*, scope="production"):
    r = dict(tag=os.environ.get("RELEASE_TAG", ""), sha=os.environ.get("RELEASE_SHA", ""),
             image=os.environ.get("WEFIX_IMAGE", ""))
    payload = dict(release=r, config=runtime_config(os.environ),
                   files={p: Path(p).read_text(encoding="utf-8") for p in BUNDLE},
                   registry=dict(user=os.environ.get("REGISTRY_USER", ""), token=os.environ.get("REGISTRY_TOKEN", "")))
    validate_payload(payload, scope=scope)
    data = json.dumps(payload, separators=(",", ":")).encode("utf-8")
    require(len(data) <= MAX_PAYLOAD, "Oversized deployment protocol")
    sys.stdout.buffer.write(data)
    sys.stdout.buffer.flush()


def private_dir(p):
    s = p.lstat()
    require(stat.S_ISDIR(s.st_mode) and s.st_uid == 0 and stat.S_IMODE(s.st_mode) == 0o700,
            "Unsafe or unenrolled host directory")


def read_owned(p, mode):
    s = p.lstat()
    require(stat.S_ISREG(s.st_mode) and s.st_uid == 0 and stat.S_IMODE(s.st_mode) == mode,
            "Unsafe root-owned file")
    return p.read_bytes()


def read_private(p):
    return read_owned(p, 0o600)


def write_owned(p, data, mode=0o600):
    if isinstance(data, str):
        data = data.encode("utf-8")
    fd, name = tempfile.mkstemp(prefix=".write-", dir=p.parent)
    try:
        with os.fdopen(fd, "wb") as file:
            os.fchmod(file.fileno(), mode)
            file.write(data)
            file.flush()
            os.fsync(file.fileno())
        os.replace(name, p)
    finally:
        Path(name).unlink(missing_ok=True)


def write_private(p, data):
    write_owned(p, data, 0o600)


def call(args, *, label, env=None, data=None, output=None, timeout=120, allow_failure=False):
    result = subprocess.run(args, input=data, stdout=output if output is not None else subprocess.PIPE,
                            stderr=subprocess.PIPE, env={**SAFE_ENV, **(env or {})}, timeout=timeout)
    require(result.returncode == 0 or allow_failure, label)
    return result


def docker(*args, label="Docker command failed", **kwargs):
    return call(["docker", *args], label=label, **kwargs)


def compose(r, *args, **kwargs):
    return docker("compose", "--project-name", PROJECT, "--env-file", str(CONFIG/"website.env"),
                  "-f", str(ROOT/"releases"/r["sha"]/"deploy/website/compose.yaml"), *args,
                  env={"WEFIX_IMAGE": r["image"], "WEFIX_WEBSITE_ENV_FILE": str(CONFIG/"website.env")}, **kwargs)


def host_scope():
    # The UAT role is explicitly enrolled by the human operator. An absent
    # marker preserves the existing production receiver contract; the UAT
    # hostname must never fall back to production.
    hostname = os.uname().nodename.split(".")[0]
    if SCOPE_MARKER.exists():
        require(read_private(SCOPE_MARKER) == b"uat\n" and hostname == "wefix-uat", "Invalid UAT host enrolment")
        return "uat"
    require(hostname != "wefix-uat", "Missing UAT host enrolment")
    return "production"


def verify_host():
    require(os.geteuid() == 0 and os.environ.get("SUDO_USER") == "wefix-deploy", "Dedicated sudo deployment identity required")
    require(os.uname().machine == "x86_64", "Expected amd64 website host")
    require(os.uname().nodename.split(".")[0] != "control" and not Path("/opt/maistudio/deploy/control.env").exists(),
            "Refusing GPU control host")
    for p in (ROOT, CONFIG, BACKUPS, ROOT/"releases"):
        private_dir(p)
    require(read_private(MARKER) == Path("/etc/machine-id").read_bytes(), "Host enrolment does not match this machine")
    mem = int(Path("/proc/meminfo").read_text().split("MemTotal:")[1].split()[0])
    require(mem >= 3500000 and shutil.disk_usage(ROOT).free >= 5*1024**3, "Website host needs at least 4 GB RAM and 5 GiB free disk")
    require(not PENDING.exists(), "Interrupted deployment requires operator reconciliation")
    require(not docker("ps", "-aq", "--filter", "name=^/"+CANDIDATE+"$", label="Cannot inspect candidate state").stdout.strip(),
            "Stale candidate requires operator reconciliation")


def stage_release(r, files):
    dest = ROOT/"releases"/r["sha"]
    evidence = json.dumps({"release": r, "files": {p: hashlib.sha256(v.encode()).hexdigest() for p,v in files.items()}},
                          sort_keys=True, separators=(",", ":")).encode()
    if dest.exists():
        private_dir(dest)
        require(read_private(dest/"release.json") == evidence, "Immutable release bundle already differs")
        for p, v in files.items():
            require(read_owned(dest/p, 0o644) == v.encode(), "Stored release file differs")
        return
    temp = Path(tempfile.mkdtemp(prefix=".release-", dir=dest.parent))
    try:
        for p, v in files.items():
            target = temp/p
            target.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
            # Non-secret release source is readable to non-root bind-mounted collectors.
            # The host release parent remains root-only; runtime env stays 0600.
            write_owned(target, v, 0o644)
        write_private(temp/"release.json", evidence)
        os.rename(temp, dest)
    finally:
        if temp.exists():
            shutil.rmtree(temp)


def pull_image(r, registry, *, scope="production"):
    validate_release(r, scope=scope)
    # The package may be private. Only the deployment job's short-lived
    # packages:read token is used, in an isolated temporary Docker config.
    with tempfile.TemporaryDirectory(prefix=".registry-", dir=CONFIG) as d:
        env = {"DOCKER_CONFIG": d}
        docker("login", "ghcr.io", "-u", registry["user"], "--password-stdin",
               data=(registry["token"]+"\n").encode(), env=env, label="Temporary registry login failed")
        docker("pull", r["image"], env=env, timeout=600, label="Immutable image pull failed")
    labels = json.loads(docker("image", "inspect", r["image"], "--format", "{{json .Config.Labels}}",
                               label="Cannot inspect pulled image").stdout)
    verify_image_labels(r, labels, scope=scope)


def verify_image_labels(r, labels, *, scope="production"):
    validate_release(r, scope=scope)
    require(isinstance(labels, dict) and labels.get("org.opencontainers.image.source") == SOURCE and
            labels.get("org.opencontainers.image.revision") == r["sha"] and
            labels.get("org.opencontainers.image.version") == r["tag"], "Pulled image labels do not match release")


def app_id(r):
    cid = compose(r, "ps", "-q", "website", label="Cannot identify website").stdout.decode().strip()
    require(matches(r"[a-f0-9]{12,64}", cid), "Website container not running")
    return cid


NODE_PROBE = """
const [path,id]=process.argv.slice(1);
fetch("http://127.0.0.1:3000"+path,{redirect:"manual",headers:{"x-request-id":id},signal:AbortSignal.timeout(8000)})
.then(async r=>{const body=await r.text();process.stdout.write(JSON.stringify({status:r.status,body:body.slice(0,262144)}));})
.catch(()=>process.exit(1));
"""


def probe(cid, path, request_id):
    result = docker("exec", cid, "node", "-e", NODE_PROBE, path, request_id,
                    label="Website probe failed", timeout=15)
    return json.loads(result.stdout)


def verify_runtime(cid, r, smoke_help=False, *, scope="production"):
    require(matches(r"[a-f0-9]{12,64}", cid), "Invalid website container identity")
    request_id = "wefix-deploy-" + uuid.uuid4().hex
    expected = {"status":"ok", "serviceName":"wefix-website", "serviceVersion":r["tag"][1:],
                "releaseTag":r["tag"], "releaseSha":r["sha"]}
    for _ in range(45):
        try:
            response = probe(cid, "/health/ready", "")
            if response["status"] == 200 and json.loads(response["body"]) == expected:
                break
        except (Hold, ValueError, subprocess.TimeoutExpired):
            pass
        time.sleep(2)
    else:
        raise Hold("Website local readiness did not report the expected release")
    proof = probe(cid, "/health/ready", request_id)
    require(proof["status"] == 200 and json.loads(proof["body"]) == expected, "Correlated readiness response failed")
    logs = docker("logs", "--tail", "300", cid, label="Cannot read candidate-local proof").stdout
    rows = []
    for line in logs.splitlines():
        try:
            event = json.loads(line)
            if isinstance(event, dict) and event.get("requestId") == request_id:
                rows.append(event)
        except ValueError:
            pass
    require(len(rows) == 1, "Missing or duplicate correlated readiness log")
    event = rows[0]
    require(event.get("schemaVersion") == 1 and event.get("event") == "health.ready" and
            event.get("level") == "info" and event.get("environment") == ("uat" if scope == "uat" else "production") and
            all(event.get(k) == v for k,v in expected.items() if k != "status"),
            "Incorrect local release log identity")
    require(probe(cid, "/", request_id)["status"] == 200, "Landing page smoke failed")
    require(probe(cid, "/help/conversations", request_id)["status"] == 303, "Anonymous ticket boundary failed")
    require(probe(cid, "/metrics", request_id)["status"] == 404, "Anonymous metrics boundary failed")
    if smoke_help:
        help_page = probe(cid, "/help", request_id)
        require(help_page["status"] == 200 and "How can we help?" in help_page["body"], "Native Help Centre smoke failed")


def verify_loopback(r):
    # Check the real bound app port; no DNS/TLS/edge modification is allowed here.
    import urllib.request
    class NoRedirect(urllib.request.HTTPRedirectHandler):
        def redirect_request(self, *args, **kwargs):
            return None
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect())
    with opener.open("http://127.0.0.1:8082/health/ready", timeout=10) as response:
        data = json.load(response)
    require(data.get("status") == "ok" and data.get("releaseSha") == r["sha"] and data.get("releaseTag") == r["tag"],
            "Loopback port is not serving the selected release")


def backup_database(r):
    name = "auth-" + time.strftime("%Y%m%dT%H%M%SZ", time.gmtime()) + "-" + uuid.uuid4().hex[:8] + ".dump"
    path = BACKUPS/name
    with path.open("xb") as file:
        os.fchmod(file.fileno(), 0o600)
        compose(r, "exec", "-T", "db", "pg_dump", "-U", "wefix", "-d", "wefix", "-Fc",
                output=file, timeout=600, label="Pre-deploy PostgreSQL backup failed")
        file.flush()
        os.fsync(file.fileno())
    require(path.stat().st_size > 0, "Empty database backup")
    # pg_restore list validates archive readability; full restore proof is a
    # separate host acceptance requirement, not implied by this check.
    with path.open("rb") as file:
        result = subprocess.run(["docker","compose","--project-name",PROJECT,"--env-file",str(CONFIG/"website.env"),
                                 "-f",str(ROOT/"releases"/r["sha"]/"deploy/website/compose.yaml"),
                                 "exec","-T","db","pg_restore","--list"], stdin=file, stdout=subprocess.PIPE,
                                stderr=subprocess.PIPE, env={**SAFE_ENV,"WEFIX_IMAGE":r["image"],
                                "WEFIX_WEBSITE_ENV_FILE":str(CONFIG/"website.env")}, timeout=120)
    require(result.returncode == 0 and b"TABLE" in result.stdout, "Pre-deploy backup archive validation failed")
    print("AUTH_DB_BACKUP=" + name, flush=True)


def previous_config(new, *, scope="production"):
    if CURRENT.exists():
        old = json.loads(read_private(CURRENT))
        validate_release(old, previously_installed=True, scope=scope)
        previous = {name:read_private(CONFIG/name) for name in ENV_NAMES}
        values = dict(line.split("=", 1) for line in previous["website.env"].decode().splitlines())
        desired = dict(line.split("=", 1) for line in new["website.env"].splitlines())
        for key in ("POSTGRES_PASSWORD","BETTER_AUTH_SECRET","MAI_METRICS_TOKEN","MAI_LOGS_TOKEN"):
            require(values.get(key) == desired[key], "Separate credential rotation required: "+key)
        for name in ("observability.env","logs.env"):
            require(previous[name] == new[name].encode(), "Separate collector reconciliation required: "+name)
        return old, previous
    require(not any((CONFIG/name).exists() for name in ENV_NAMES), "Existing protected config requires first-deploy reconciliation")
    return None, {}


def start_candidate(r, c, *, scope="production"):
    # docker run reads raw KEY=VALUE lines, not Compose dotenv syntax.
    # This file lives only for the synchronous container creation, is root
    # private, and is never passed as a secret-bearing command argument.
    with tempfile.TemporaryDirectory(prefix=".candidate-env-", dir=CONFIG) as d:
        path = Path(d)/"website.env"
        write_private(path, render_config(c, scope=scope, compose_dotenv=False)["website.env"])
        return docker("run","-d","--name",CANDIDATE,"--network",PROJECT+"_default",
                      "--env-file",str(path),"--read-only",
                      "--tmpfs","/tmp:size=32m,mode=1777,noexec,nosuid,nodev",
                      "--cap-drop","ALL","--security-opt","no-new-privileges:true",
                      "--memory","512m","--pids-limit","128",r["image"],
                      label="Private candidate startup failed").stdout.decode().strip()


def retain_candidate_diagnostics(cid):
    # Candidate logs may include secrets: keep a bounded root-only snapshot,
    # never forward it to the runner or include it in a Hold message.
    try:
        state = docker("inspect","--format","{{.State.Status}} {{.State.ExitCode}} {{.State.OOMKilled}}",
                       cid, allow_failure=True, timeout=15)
        logs = docker("logs","--tail","100",cid, allow_failure=True, timeout=15)
        write_private(PENDING/"candidate-state.txt", (state.stdout + state.stderr)[-4096:])
        write_private(PENDING/"candidate-logs.txt", (logs.stdout + logs.stderr)[-65536:])
        print("HOLD: candidate diagnostics retained in protected pending state", file=sys.stderr)
    except Exception:
        print("HOLD: unable to retain candidate diagnostics", file=sys.stderr)


def deploy(payload, *, scope="production"):
    validate_payload(payload, scope=scope)
    r = payload["release"]
    config = render_config(payload["config"], scope=scope)
    old, previous = previous_config(config, scope=scope)
    volume = docker("volume","ls","--filter","name=^"+VOLUME+"$","--format","{{.Name}}",
                    label="Cannot inspect authentication volume").stdout.decode().splitlines()
    require((volume == [VOLUME]) if old else not volume, "Authentication volume/current release mismatch")
    if not old:
        require(not docker("ps","-aq","--filter","label=com.docker.compose.project="+PROJECT,
                           label="Cannot inspect existing project").stdout.strip(), "Existing untracked WeFix project")
    if old:
        verify_runtime(app_id(old), old, scope=scope)
        verify_loopback(old)
    pull_image(r, payload["registry"], scope=scope)
    stage_release(r, payload["files"])
    if old:
        backup_database(old)

    # Keep a root-only crash/recovery witness until a deployment or rollback
    # has been verified. No auto retry over an unknown half-completed state.
    PENDING.mkdir(mode=0o700)
    write_private(PENDING/"release.json", json.dumps({"previous":old,"candidate":r}, separators=(",", ":")))
    for name,value in previous.items():
        write_private(PENDING/name, value)
    cid = None
    switched = False
    try:
        for name,value in config.items():
            write_private(CONFIG/name, value)
        compose(r,"config","--quiet",label="Production Compose validation failed")
        compose(r,"up","-d","--no-recreate","--no-build","--wait","--wait-timeout","120","db",
                timeout=300,label="Authentication database did not become ready")
        compose(r,"run","--rm","--no-deps","--pull","never","migrate",
                timeout=300,label="Better Auth migration failed")
        # No published candidate port; only a private network and docker exec.
        cid = start_candidate(r, payload["config"], scope=scope)
        require(matches(r"[a-f0-9]{12,64}",cid),"Invalid candidate container")
        verify_runtime(cid,r,smoke_help=True,scope=scope)
        docker("rm","-f",cid,label="Candidate cleanup failed")
        cid = None
        switched = True
        compose(r,"up","-d","--no-deps","--no-build","--pull","never","--force-recreate","website",
                timeout=180,label="Website replacement failed")
        verify_runtime(app_id(r),r,smoke_help=True,scope=scope)
        verify_loopback(r)
        write_private(CURRENT,json.dumps(r,separators=(",",":")))
        shutil.rmtree(PENDING)
        print(f"WEFIX_PRIVATE_DEPLOYMENT=PASS tag={r['tag']} sha={r['sha']} image={r['image']}",flush=True)
    except Exception:
        if cid and matches(r"[a-f0-9]{12,64}",cid):
            retain_candidate_diagnostics(cid)
            docker("rm","-f",cid,allow_failure=True)
        if old:
            try:
                for name,value in previous.items():
                    write_private(CONFIG/name,value)
                if switched:
                    compose(old,"up","-d","--no-deps","--no-build","--pull","never","--force-recreate","website",
                            timeout=180,label="Previous image restart failed")
                verify_runtime(app_id(old),old,scope=scope)
                verify_loopback(old)
                write_private(CURRENT,json.dumps(old,separators=(",",":")))
                shutil.rmtree(PENDING)
                print("WEFIX_APPLICATION_ROLLBACK=PASS (database was not restored)",flush=True)
            except Exception:
                print("HOLD: rollback not verified; protected pending state retained",file=sys.stderr)
        else:
            if switched:
                compose(r,"stop","website",allow_failure=True)
            print("HOLD: first-deployment state retained; review database and protected pending state",file=sys.stderr)
        raise


def main():
    os.umask(0o077)
    if sys.argv[1:] in (["--emit"], ["--emit-uat"]):
        emit(scope="uat" if sys.argv[1] == "--emit-uat" else "production")
        return
    require(not sys.argv[1:], "Unexpected host command arguments")
    verify_host()
    scope = host_scope()
    with (ROOT/"deploy.lock").open("a+b") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        require(not PENDING.exists(), "Pending deployment requires reconciliation")
        raw = sys.stdin.buffer.read(MAX_PAYLOAD+1)
        require(0 < len(raw) <= MAX_PAYLOAD, "Invalid deployment payload size")
        deploy(json.loads(raw), scope=scope)


if __name__ == "__main__":
    try:
        main()
    except Hold as exc:
        print("HOLD: "+str(exc), file=sys.stderr)
        sys.exit(1)
    except Exception:
        # Never print raw exceptions/subprocess output; these may contain
        # configuration, headers or other secret-bearing diagnostics.
        print("HOLD: deployment protocol or operation failed; inspect protected host state", file=sys.stderr)
        sys.exit(1)
