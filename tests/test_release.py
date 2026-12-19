import importlib.util
import pathlib
import unittest
import json
import subprocess
import sys
import tempfile
from unittest.mock import patch
from types import SimpleNamespace

ROOT = pathlib.Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("wefix_release", ROOT/"deploy/website/release.py")
release = importlib.util.module_from_spec(spec)
spec.loader.exec_module(release)


def fixture():
    c = {
        "BETTER_AUTH_URL":"https://wefix.pics",
        "BETTER_AUTH_TRUSTED_ORIGINS":"https://wefix.pics",
        "GOOGLE_CLIENT_ID":"fixture.apps.googleusercontent.com",
        "GOOGLE_CLIENT_SECRET":"GOCSPX-fixture-only-not-real",
        "BETTER_AUTH_SECRET":"b"*64,
        "POSTGRES_PASSWORD":"p"*63+"+",
        "CHATWOOT_BASE_URL":"https://support.rogueterrapin.io",
        "CHATWOOT_HELP_CENTRE_PORTAL_SLUG":"wefix",
        "CHATWOOT_ACCOUNT_ID":"5","CHATWOOT_INBOX_ID":"9",
        "CHATWOOT_API_ACCESS_TOKEN":"c"*32,
        "MAI_METRICS_TOKEN":"m"*64,"MAI_LOGS_TOKEN":"l"*64,
        "MAI_OBSERVABILITY_HOST":"wefix-website-01","MAI_OBSERVABILITY_ENVIRONMENT":"production",
        "MAI_REMOTE_WRITE_URL":"https://prometheus-prod-72-prod-eu-west-4.grafana.net/api/prom/push",
        "MAI_GRAFANA_METRICS_USER":"3851503","MAI_GRAFANA_METRICS_TOKEN":"glc_"+"g"*64,
        "STRIPE_MODE":"test","STRIPE_ACCOUNT_ID":"acct_1UmxSAPYrEcG2Oxt",
        "STRIPE_PUBLISHABLE_KEY":"pk_test_fixture","STRIPE_SECRET_KEY":"sk_test_fixture","STRIPE_WEBHOOK_SECRET":"whsec_fixture",
        "WEFIX_CREDIT_PACKAGES":'[{"id":"small","price":"price_Fixture","credits":10,"amount":100,"currency":"eur"}]',
        "MAI_LOGS_HOST":"wefix-website-01","MAI_LOGS_ENVIRONMENT":"production",
        "MAI_LOKI_URL":"https://logs-prod-050-prod-eu-west-4.grafana.net/loki/api/v1/push",
        "MAI_GRAFANA_LOGS_USER":"1921419","MAI_GRAFANA_LOGS_TOKEN":"glc_"+"h"*64,
    }
    c["MAI_SUPPORT_CREDENTIAL_ADMISSION"]=release.admission(c["CHATWOOT_API_ACCESS_TOKEN"])
    return c


class ReleaseContract(unittest.TestCase):
    def test_scoped_config_and_encoded_db_url(self):
        c=fixture()
        out=release.render_config(c)
        self.assertIn("DATABASE_URL=postgresql://wefix:"+"p"*63+"%2B@db:5432/wefix\n",out["website.env"])
        self.assertNotIn(c["MAI_GRAFANA_METRICS_TOKEN"],out["website.env"])
        self.assertNotIn(c["MAI_GRAFANA_LOGS_TOKEN"],out["website.env"])
        self.assertNotIn(c["CHATWOOT_API_ACCESS_TOKEN"],out["observability.env"])
        self.assertNotIn(c["BETTER_AUTH_SECRET"],out["logs.env"])
        self.assertIn(c["MAI_METRICS_TOKEN"],out["observability.env"])
        self.assertIn(c["MAI_LOGS_TOKEN"],out["logs.env"])
        self.assertIn("STRIPE_MODE=test\n",out["website.env"])
        self.assertIn("WEFIX_CREDIT_PACKAGES=\'[",out["website.env"])
        self.assertNotIn(c["STRIPE_SECRET_KEY"],out["observability.env"])
        self.assertNotIn(c["STRIPE_WEBHOOK_SECRET"],out["logs.env"])
        self.assertNotIn("MAI_WEFIX_CONTROL_URL",out["website.env"])
        self.assertNotIn("MAI_WEFIX_SERVICE_SECRET",out["website.env"])

    def test_private_candidate_raw_env_matches_compose_values(self):
        c = fixture()
        r = {"tag":"v1.0.0", "sha":"a"*40, "image":release.REPOSITORY+"@sha256:"+"b"*64}
        compose_values = dict(line.split("=", 1) for line in release.render_config(c)["website.env"].splitlines())
        with tempfile.TemporaryDirectory() as root:
            with patch.object(release, "CONFIG", pathlib.Path(root)):
                def run(*args, **kwargs):
                    env_path = pathlib.Path(args[args.index("--env-file")+1])
                    self.assertEqual(env_path.stat().st_mode & 0o777, 0o600)
                    raw = dict(line.split("=",1) for line in env_path.read_text().splitlines())
                    self.assertEqual(json.loads(raw["WEFIX_CREDIT_PACKAGES"]), json.loads(c["WEFIX_CREDIT_PACKAGES"]))
                    self.assertTrue(compose_values["WEFIX_CREDIT_PACKAGES"].startswith("'"))
                    self.assertEqual(raw, {**compose_values, "WEFIX_CREDIT_PACKAGES":compose_values["WEFIX_CREDIT_PACKAGES"][1:-1]})
                    self.assertNotIn("--publish", args)
                    self.assertNotIn("-p", args)
                    self.assertNotIn(c["STRIPE_SECRET_KEY"], args)
                    return SimpleNamespace(stdout=b"a"*64+b"\n")
                with patch.object(release, "docker", side_effect=run):
                    self.assertEqual(release.start_candidate(r, c), "a"*64)
                    self.assertEqual(list(pathlib.Path(root).iterdir()), [])

    def test_candidate_diagnostics_private_and_bounded(self):
        with tempfile.TemporaryDirectory() as root:
            with patch.object(release, "PENDING", pathlib.Path(root)), \
                 patch.object(release, "docker", side_effect=[SimpleNamespace(stdout=b"exited 1 false", stderr=b""),
                    SimpleNamespace(stdout=b"a"*70000, stderr=b"sensitive diagnostic")]):
                release.retain_candidate_diagnostics("a"*64)
            logs=pathlib.Path(root)/"candidate-logs.txt"
            self.assertEqual(logs.stat().st_mode & 0o777, 0o600)
            self.assertEqual(logs.stat().st_size, 65536)
            self.assertTrue(logs.read_bytes().endswith(b"sensitive diagnostic"))

    def test_optional_gtm_runtime_configuration(self):
        for value in ("", "GTM-KP4VPD6Z"):
            out = release.render_config({**fixture(), "GTM_CONTAINER_ID": value})
            self.assertIn("GTM_CONTAINER_ID=" + value + "\n", out["website.env"])
            self.assertNotIn("GTM_CONTAINER_ID", out["observability.env"])
            self.assertNotIn("GTM_CONTAINER_ID", out["logs.env"])
        for value in ("wrong", "GTM-A\nBAD=1", "GTM-<script>", "GTM-583CV4N8", "GTM-OTHER123"):
            with self.assertRaises(release.Hold):
                release.validate_config({**fixture(), "GTM_CONTAINER_ID": value})

    def test_wire_compatibility_and_optional_gtm(self):
        for value in (None, "", "GTM-KP4VPD6Z"):
            with self.subTest(value=value):
                env = fixture()
                if value is not None:
                    env["GTM_CONTAINER_ID"] = value
                env.update(RELEASE_TAG="v1.0.0", RELEASE_SHA="a"*40,
                           WEFIX_IMAGE=release.REPOSITORY+"@sha256:"+"b"*64,
                           REGISTRY_USER="github-actions[bot]", REGISTRY_TOKEN="x"*64)
                result = subprocess.run([sys.executable, "-I", str(ROOT/"deploy/website/release.py"), "--emit"],
                                        cwd=ROOT, env=env, capture_output=True, check=True)
                payload = json.loads(result.stdout)
                self.assertEqual(set(payload["config"]), set(fixture()) | ({"GTM_CONTAINER_ID"} if value else set()))
                release.validate_payload(payload)
                rendered = release.render_config(payload["config"])
                self.assertIn("GTM_CONTAINER_ID="+(value or "")+"\n", rendered["website.env"])
                self.assertNotIn("GTM_CONTAINER_ID", rendered["logs.env"])
                self.assertNotIn("GTM_CONTAINER_ID", rendered["observability.env"])

    def test_bad_values_are_rejected_without_echoing_secrets(self):
        for k,v in [
            ("STRIPE_MODE","live"),("STRIPE_SECRET_KEY","sk_live_fixture"),
            ("WEFIX_CREDIT_PACKAGES","[]"),("STRIPE_ACCOUNT_ID","acct_other"),
            ("CHATWOOT_ACCOUNT_ID","4"),("CHATWOOT_INBOX_ID","6"),
            ("MAI_SUPPORT_CREDENTIAL_ADMISSION","v2:"+"0"*64),
            ("MAI_WEFIX_CONTROL_URL","https://djgl.lol/app"),
            ("MAI_LOGS_TOKEN","m"*64),("MAI_METRICS_TOKEN","glc_"+"g"*64),
            ("POSTGRES_PASSWORD","contains$interpolation"),
            ("GOOGLE_CLIENT_SECRET","secret\nMALICIOUS=1"),
            ("MAI_LOGS_ENVIRONMENT","staging"),
            ("MAI_LOGS_ENVIRONMENT","uat"),
        ]:
            with self.subTest(k=k):
                with self.assertRaises(release.Hold) as e:
                    release.validate_config({**fixture(),k:v})
                self.assertNotIn("MALICIOUS=1",str(e.exception))
        c=fixture()
        del c["POSTGRES_PASSWORD"]
        with self.assertRaises(release.Hold):
            release.validate_config(c)

    def test_registry_supports_opaque_installation_tokens(self):
        env = fixture()
        env.update(RELEASE_TAG="v1.0.0", RELEASE_SHA="a"*40,
                   WEFIX_IMAGE=release.REPOSITORY+"@sha256:"+"b"*64,
                   REGISTRY_USER="github-actions[bot]")
        # Synthetic, non-secret stateless installation token including JWT
        # separators, base64url punctuation and more than 1024 characters.
        token = "ghs_12345_eyJhbGciOiJSUzI1NiJ9." + "a-"*650 + ".signature_0123"
        for good in ("ghs_"+"a"*36, token):
            result = subprocess.run([sys.executable, "-I", str(ROOT/"deploy/website/release.py"), "--emit"],
                                    cwd=ROOT, env={**env, "REGISTRY_TOKEN":good},
                                    capture_output=True, check=True)
            payload = json.loads(result.stdout)
            self.assertEqual(payload["registry"]["token"], good)
            release.validate_payload(payload)
        for bad in ("a"*8193, token+"\n", token+" ", token+";", token+"$"):
            with self.assertRaises(release.Hold) as e:
                release.validate_payload({**payload, "registry":{**payload["registry"], "token":bad}})
            self.assertEqual(str(e.exception), "Invalid temporary registry identity")

    def test_exact_release_and_bundle(self):
        r={"tag":"v1.0.0","sha":"a"*40,"image":release.REPOSITORY+"@sha256:"+"b"*64}
        payload={"release":r,"config":fixture(),
                 "files":{p:(ROOT/p).read_text() for p in release.BUNDLE},
                 "registry":{"user":"github-actions[bot]","token":"x"*64}}
        release.validate_payload(payload)
        for bad in [{"tag":"main"},{"tag":"v01.0.0"},{"image":release.REPOSITORY+":latest"},{"sha":"0"*40}]:
            with self.assertRaises(release.Hold):
                release.validate_release({**r,**bad})
        payload["files"]["../../etc/passwd"]="bad"
        with self.assertRaises(release.Hold):
            release.validate_payload(payload)

    def test_renamed_release_identity_and_legacy_rollback_boundary(self):
        r = {"tag":"v1.0.0","sha":"a"*40,"image":"ghcr.io/maistudio-ltd/wefix-website@sha256:"+"b"*64}
        release.validate_release(r)
        legacy = {**r, "image":"ghcr.io/maistudio-ltd/wefix_site@sha256:"+"c"*64}
        release.validate_release(legacy, previously_installed=True)
        for candidate in (legacy, {**r, "image":r["image"].replace("wefix-website", "other")}):
            with self.assertRaises(release.Hold):
                release.validate_release(candidate)
            with self.assertRaises(release.Hold):
                release.validate_payload({"release":candidate,"config":fixture(),
                    "files":{p:(ROOT/p).read_text() for p in release.BUNDLE},
                    "registry":{"user":"github-actions[bot]","token":"x"*64}})
        with self.assertRaises(release.Hold):
            release.validate_release({**legacy, "image":release.LEGACY_REPOSITORY+":latest"}, previously_installed=True)
        labels = {"org.opencontainers.image.source":"https://github.com/mAIstudio-ltd/wefix-website",
                  "org.opencontainers.image.revision":r["sha"],
                  "org.opencontainers.image.version":r["tag"]}
        release.verify_image_labels(r, labels)
        for key, value in (("org.opencontainers.image.source","https://github.com/mAIstudio-ltd/wefix_site"),
                           ("org.opencontainers.image.revision","d"*40),
                           ("org.opencontainers.image.version","v1.0.1")):
            with self.assertRaises(release.Hold):
                release.verify_image_labels(r, {**labels, key:value})
        with self.assertRaises(release.Hold):
            release.verify_image_labels(legacy, labels)

    def test_workflow_boundary(self):
        ci=(ROOT/".github/workflows/ci.yml").read_text()
        deploy=(ROOT/".github/workflows/deploy-production.yml").read_text()
        self.assertEqual(sorted(p.name for p in (ROOT/".github/workflows").glob("*.yml")),["ci.yml","deploy-production.yml","deploy-uat.yml"])
        self.assertIn("name: CI\n",ci)
        self.assertIn("branches: [main]",ci)
        self.assertNotIn("secrets.",ci)
        self.assertIn("name: Deploy Production\n",deploy)
        self.assertIn("on:\n  workflow_dispatch:",deploy)
        self.assertNotIn("\n  push:",deploy)
        self.assertIn("WEFIX_REQUIRED_GATE_NAME: CI",deploy)
        self.assertIn("python3 -I deploy/website/reviewed_release.py",deploy)
        # Production steps live in this repository; no external action repositories.
        self.assertNotIn("rogueterrapin-ci-workflows",deploy)
        self.assertNotIn("maistudio-ci-workflows",deploy)
        for line in deploy.splitlines():
            if "uses:" in line:
                self.assertRegex(line.split("uses:",1)[1].strip(), r"^(actions|docker)/[a-z-]+@[0-9a-f]{40}$")
        self.assertIn('test "$DEPLOY_HOST" = 145.225.71.20',deploy)
        self.assertNotIn("145.225.86.36",deploy)
        self.assertIn("ssh-keygen -F",deploy)
        self.assertIn("StrictHostKeyChecking=yes",deploy)
        self.assertNotIn("ssh-keyscan",deploy)
        self.assertNotIn("environment:\n",deploy.split("\n  deploy:",1)[0])
        self.assertIn("environment:\n      name: production",deploy)
        self.assertIn("persist-credentials: false",deploy)
        self.assertEqual(deploy.count(release.REPOSITORY), 3)
        self.assertIn("org.opencontainers.image.source="+release.SOURCE, deploy)
        self.assertNotIn(release.LEGACY_REPOSITORY, deploy)

    def test_uat_scope_and_isolation(self):
        c = fixture()
        c.update(BETTER_AUTH_URL="https://uat.wefix.pics",
                 BETTER_AUTH_TRUSTED_ORIGINS="https://uat.wefix.pics",
                 MAI_LOGS_ENVIRONMENT="uat", MAI_OBSERVABILITY_ENVIRONMENT="uat",
                 MAI_LOGS_HOST="wefix-uat", MAI_OBSERVABILITY_HOST="wefix-uat",
                 CHATWOOT_API_ACCESS_TOKEN="", MAI_SUPPORT_CREDENTIAL_ADMISSION="")
        r = {"tag": release.UAT_TAG, "sha": "a"*40, "image": release.UAT_REPOSITORY+"@sha256:"+"b"*64}
        release.validate_config(c, scope="uat")
        release.validate_release(r, scope="uat")
        out = release.render_config(c, scope="uat")
        self.assertIn("MAI_LOGS_ENVIRONMENT=uat\n", out["website.env"])
        self.assertIn("CHATWOOT_API_ACCESS_TOKEN=\n", out["website.env"])
        enabled = {**c, "CHATWOOT_API_ACCESS_TOKEN": fixture()["CHATWOOT_API_ACCESS_TOKEN"],
                   "MAI_SUPPORT_CREDENTIAL_ADMISSION": fixture()["MAI_SUPPORT_CREDENTIAL_ADMISSION"]}
        release.validate_config(enabled, scope="uat")
        self.assertIn("CHATWOOT_API_ACCESS_TOKEN="+enabled["CHATWOOT_API_ACCESS_TOKEN"]+"\n", release.render_config(enabled, scope="uat")["website.env"])
        for bad in ({"MAI_SUPPORT_CREDENTIAL_ADMISSION": ""}, {"CHATWOOT_API_ACCESS_TOKEN": ""},
                    {"MAI_SUPPORT_CREDENTIAL_ADMISSION":"v2:"+"0"*64}, {"CHATWOOT_ACCOUNT_ID":"4"}, {"CHATWOOT_INBOX_ID":"8"}):
            with self.assertRaises(release.Hold):
                release.validate_config({**enabled, **bad}, scope="uat")
        # UAT may use its own test GTM container, never the production one.
        out = release.render_config({**c, "GTM_CONTAINER_ID": "GTM-TEST1234"}, scope="uat")
        self.assertIn("GTM_CONTAINER_ID=GTM-TEST1234\n", out["website.env"])
        for bad in ("GTM-KP4VPD6Z", "gtm-test1234", "GTM-1"):
            with self.assertRaises(release.Hold):
                release.validate_config({**c, "GTM_CONTAINER_ID": bad}, scope="uat")
        with self.assertRaises(release.Hold):
            release.validate_config({**fixture(), "GTM_CONTAINER_ID": "GTM-TEST1234"})
        workflow = (ROOT/".github/workflows/deploy-uat.yml").read_text()
        self.assertIn("GTM_CONTAINER_ID: ${{ vars.GTM_CONTAINER_ID }}", workflow)
        for key in ("CHATWOOT_API_ACCESS_TOKEN", "MAI_SUPPORT_CREDENTIAL_ADMISSION"):
            self.assertIn(key+": ${{ secrets."+key+" }}", workflow)
        with self.assertRaises(release.Hold):
            release.validate_release(r)
        with self.assertRaises(release.Hold):
            release.validate_release({**r, "image": release.REPOSITORY+"@sha256:"+"b"*64}, scope="uat")
        with self.assertRaises(release.Hold):
            release.validate_config(c)
        with self.assertRaises(release.Hold):
            release.validate_config(fixture(), scope="uat")
        for bad in ({"STRIPE_MODE":"live"}, {"GTM_CONTAINER_ID":"GTM-KP4VPD6Z"},
                    {"CHATWOOT_API_ACCESS_TOKEN":"c"*32}, {"MAI_LOGS_HOST":"wefix-prod"},
                    {"BETTER_AUTH_URL":"https://wefix.pics"}):
            with self.assertRaises(release.Hold):
                release.validate_config({**c, **bad}, scope="uat")
        env = {**enabled, "RELEASE_TAG":r["tag"], "RELEASE_SHA":r["sha"], "WEFIX_IMAGE":r["image"],
               "REGISTRY_USER":"github-actions[bot]", "REGISTRY_TOKEN":"x"*64}
        result = subprocess.run([sys.executable, "-I", str(ROOT/"deploy/website/release.py"), "--emit-uat"],
                                cwd=ROOT, env=env, capture_output=True, check=True)
        release.validate_payload(json.loads(result.stdout), scope="uat")
        with self.assertRaises(release.Hold):
            release.validate_payload(json.loads(result.stdout))

    def test_uat_host_role(self):
        with patch.object(release.os, "uname", return_value=SimpleNamespace(nodename="wefix-uat")), \
             patch.object(release, "SCOPE_MARKER") as marker, patch.object(release, "read_private", return_value=b"uat\n"):
            marker.exists.return_value = True
            self.assertEqual(release.host_scope(), "uat")
            marker.exists.return_value = False
            with self.assertRaises(release.Hold):
                release.host_scope()
        with patch.object(release.os, "uname", return_value=SimpleNamespace(nodename="wefix-prod")), \
             patch.object(release, "SCOPE_MARKER") as marker, patch.object(release, "read_private", return_value=b"uat\n"):
            marker.exists.return_value = False
            self.assertEqual(release.host_scope(), "production")
            marker.exists.return_value = True
            with self.assertRaises(release.Hold):
                release.host_scope()

    def test_uat_workflow_boundary(self):
        uat = (ROOT/".github/workflows/deploy-uat.yml").read_text()
        for value in ("workflow_run:", "workflows: [CI]", "branches: [main]", "types: [completed]",
                      "github.event.workflow_run.event == 'push'", "github.event.workflow_run.conclusion == 'success'",
                      "github.event.workflow_run.head_repository.full_name == github.repository",
                      "environment:\n      name: uat", "145.225.86.36", release.UAT_REPOSITORY,
                      "release.py --emit-uat", "secrets.DEPLOY_SSH_PRIVATE_KEY", "StrictHostKeyChecking=yes",
                      "git ls-remote origin refs/heads/main"):
            self.assertIn(value, uat)
        self.assertNotIn("name: production", uat)
        self.assertNotIn("secrets.UAT_", uat)
        self.assertNotIn("rogueterrapin-ci-workflows", uat)
        self.assertNotIn("maistudio-ci-workflows", uat)
        self.assertIn("org.opencontainers.image.source", uat)
        self.assertIn("SHA256:qSR7x8zUEoiEz4vcHV+uznwkBlT2yAX8IkpXVWc5/9A", uat)
        self.assertNotIn("RT_LINUX_CI_RUNNER", (ROOT/".github/workflows/ci.yml").read_text())
        self.assertIn("secrets.POSTGRES_PASSWORD", uat)
        self.assertIn("secrets.BETTER_AUTH_SECRET", uat)
        self.assertNotIn("ssh-keyscan", uat)


APPLE = {"APPLE_CLIENT_ID": "pics.wefix.signin", "APPLE_TEAM_ID": "ABCDE12345", "APPLE_KEY_ID": "KEY1234567",
         "APPLE_PRIVATE_KEY": "M" * 180 + "=="}
MICROSOFT = {"MICROSOFT_CLIENT_ID": "0f8fad5b-d9cb-469f-a165-70867728950e", "MICROSOFT_CLIENT_SECRET": "ms~secret.fixture_value"}


class SigninProviders(unittest.TestCase):
    def test_providers_are_optional_and_all_or_nothing(self):
        release.validate_config(fixture())
        release.validate_config({**fixture(), **APPLE, **MICROSOFT})
        out = release.render_config({**fixture(), **APPLE, **MICROSOFT})
        self.assertIn("APPLE_PRIVATE_KEY=" + APPLE["APPLE_PRIVATE_KEY"] + "\n", out["website.env"])
        self.assertIn("MICROSOFT_CLIENT_SECRET=" + MICROSOFT["MICROSOFT_CLIENT_SECRET"] + "\n", out["website.env"])
        self.assertNotIn("APPLE_PRIVATE_KEY", out["observability.env"] + out["logs.env"])
        self.assertIn("APPLE_CLIENT_ID=\n", release.render_config(fixture())["website.env"])
        for partial in ({"APPLE_CLIENT_ID": "pics.wefix.signin"}, {"MICROSOFT_CLIENT_SECRET": "x" * 20},
                        {k: v for k, v in APPLE.items() if k != "APPLE_KEY_ID"}):
            with self.assertRaises(release.Hold):
                release.validate_config({**fixture(), **partial})

    def test_provider_values_are_checked(self):
        for bad in ({**APPLE, "APPLE_TEAM_ID": "abc"}, {**APPLE, "APPLE_PRIVATE_KEY": "-----BEGIN"},
                    {**MICROSOFT, "MICROSOFT_CLIENT_ID": "not-a-guid"}, {**MICROSOFT, "MICROSOFT_CLIENT_SECRET": "short"},
                    {**MICROSOFT, "MICROSOFT_CLIENT_SECRET": fixture()["GOOGLE_CLIENT_SECRET"]}):
            with self.assertRaises(release.Hold):
                release.validate_config({**fixture(), **bad})

    def test_unset_providers_are_not_sent_to_an_older_receiver(self):
        env = {**fixture(), "GTM_CONTAINER_ID": "", **{k: "" for k in APPLE}, **MICROSOFT}
        config = release.runtime_config(env)
        self.assertFalse(set(APPLE) & set(config))
        self.assertTrue(set(MICROSOFT) <= set(config))

    def test_workflows_pass_provider_settings(self):
        for name in ("deploy-uat.yml", "deploy-production.yml"):
            text = (ROOT/".github/workflows"/name).read_text()
            for key in ("APPLE_CLIENT_ID", "APPLE_TEAM_ID", "APPLE_KEY_ID", "MICROSOFT_CLIENT_ID"):
                self.assertIn(key + ": ${{ vars." + key + " }}", text)
            for key in ("APPLE_PRIVATE_KEY", "MICROSOFT_CLIENT_SECRET"):
                self.assertIn(key + ": ${{ secrets." + key + " }}", text)


SES = {"SES_REGION": "eu-west-1", "SES_ACCESS_KEY_ID": "AKIAIOSFODNN7EXAMPLE",
       "SES_SECRET_ACCESS_KEY": "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY", "EMAIL_FROM": "no-reply@wefix.pics"}


class AccountEmail(unittest.TestCase):
    def test_email_is_optional_and_all_or_nothing(self):
        release.validate_config({**fixture(), **SES})
        out = release.render_config({**fixture(), **SES})
        self.assertIn("SES_SECRET_ACCESS_KEY=" + SES["SES_SECRET_ACCESS_KEY"] + "\n", out["website.env"])
        self.assertNotIn("SES_SECRET_ACCESS_KEY", out["observability.env"] + out["logs.env"])
        for key in SES:
            with self.assertRaises(release.Hold):
                release.validate_config({**fixture(), **{k: v for k, v in SES.items() if k != key}})

    def test_email_values_are_checked(self):
        for bad in ({"SES_REGION": "ireland"}, {"SES_ACCESS_KEY_ID": "nope"}, {"SES_SECRET_ACCESS_KEY": "short"},
                    {"EMAIL_FROM": "no-reply@hokime.app"}, {"EMAIL_FROM": "no-reply@wefix.pics.evil.com"}):
            with self.assertRaises(release.Hold):
                release.validate_config({**fixture(), **SES, **bad})

    def test_unset_email_is_not_sent_to_an_older_receiver(self):
        config = release.runtime_config({**fixture(), **{k: "" for k in SES}})
        self.assertFalse(set(SES) & set(config))

    def test_workflows_pass_email_settings(self):
        for name in ("deploy-uat.yml", "deploy-production.yml"):
            text = (ROOT/".github/workflows"/name).read_text()
            for key in ("SES_REGION", "SES_ACCESS_KEY_ID", "EMAIL_FROM"):
                self.assertIn(key + ": ${{ vars." + key + " }}", text)
            self.assertIn("SES_SECRET_ACCESS_KEY: ${{ secrets.SES_SECRET_ACCESS_KEY }}", text)

    def test_events_topic_is_optional_and_checked(self):
        arn = "arn:aws:sns:eu-west-1:123456789012:wefix-ses-events"
        release.validate_config({**fixture(), **SES, "SES_EVENTS_TOPIC_ARN": arn})
        for bad in ({**SES, "SES_EVENTS_TOPIC_ARN": "not-an-arn"}, {"SES_EVENTS_TOPIC_ARN": arn}):
            with self.assertRaises(release.Hold):
                release.validate_config({**fixture(), **bad})
        self.assertNotIn("SES_EVENTS_TOPIC_ARN", release.runtime_config({**fixture(), "SES_EVENTS_TOPIC_ARN": ""}))
