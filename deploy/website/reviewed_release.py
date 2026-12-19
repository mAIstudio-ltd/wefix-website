#!/usr/bin/env python3
"""Resolve a protected tagged release to reviewed CI-authorized source.

Used by the Deploy Production workflow. Kept in this repository so production
releases do not depend on an external actions repository. It is dependency-free
so it runs before application dependency installation. Network access is limited to read-only GitHub
REST API calls authenticated with the caller-provided token.
"""

from __future__ import annotations

import json
import os
import re
import subprocess
import sys
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import dataclass
from typing import Any, Callable

SEMVER_TAG = re.compile(r"^v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$")
SHA40 = re.compile(r"^[0-9a-f]{40}$")
WORKFLOW_FILE = re.compile(r"^[A-Za-z0-9_.-]+\.ya?ml$")


class ReleaseResolutionError(RuntimeError):
    pass


@dataclass(frozen=True)
class Inputs:
    repository: str
    release_tag: str
    default_branch: str
    ci_workflow_file: str
    required_gate_name: str
    github_ref: str
    github_ref_name: str
    github_ref_type: str


def require(condition: bool, message: str) -> None:
    if not condition:
        raise ReleaseResolutionError(message)


class GitHubApi:
    def __init__(self, token: str, api_url: str = "https://api.github.com") -> None:
        require(bool(token), "github-token is required")
        self.token = token
        self.api_url = api_url.rstrip("/")

    def get(self, path: str, query: dict[str, str] | None = None) -> Any:
        url = f"{self.api_url}{path}"
        if query:
            url = f"{url}?{urllib.parse.urlencode(query)}"
        request = urllib.request.Request(
            url,
            headers={
                "Authorization": f"Bearer {self.token}",
                "Accept": "application/vnd.github+json",
                "X-GitHub-Api-Version": "2022-11-28",
                "User-Agent": "wefix-website/deploy-production",
            },
        )
        try:
            with urllib.request.urlopen(request, timeout=30) as response:
                return json.load(response)
        except urllib.error.HTTPError as error:
            detail = error.read().decode("utf-8", errors="replace")[:500]
            raise ReleaseResolutionError(
                f"GitHub API GET {path} failed with HTTP {error.code}: {detail}"
            ) from error
        except urllib.error.URLError as error:
            raise ReleaseResolutionError(f"GitHub API GET {path} failed: {error}") from error


def local_commit_sha() -> str:
    completed = subprocess.run(
        ["git", "rev-parse", "HEAD^{commit}"],
        check=True,
        capture_output=True,
        text=True,
    )
    return completed.stdout.strip()


def resolve(
    inputs: Inputs,
    api_get: Callable[[str, dict[str, str] | None], Any],
    checked_out_sha: str,
) -> dict[str, str]:
    require(bool(re.fullmatch(r"[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+", inputs.repository)), "invalid GITHUB_REPOSITORY")
    require(bool(SEMVER_TAG.fullmatch(inputs.release_tag)), "release tag must match vMAJOR.MINOR.PATCH")
    require(inputs.github_ref_type == "tag", "protected release workflow must run from a Git tag")
    require(inputs.github_ref_name == inputs.release_tag, "selected workflow ref name does not match release tag")
    require(inputs.github_ref == f"refs/tags/{inputs.release_tag}", "selected workflow ref is not the release tag")
    require(bool(re.fullmatch(r"[A-Za-z0-9._/-]+", inputs.default_branch)), "invalid default branch")
    require(bool(WORKFLOW_FILE.fullmatch(inputs.ci_workflow_file)), "ci-workflow-file must be a workflow filename")
    require(bool(SHA40.fullmatch(checked_out_sha)), "checked-out source did not resolve to a full commit SHA")

    repo = inputs.repository
    tag_encoded = urllib.parse.quote(inputs.release_tag, safe="")
    remote_ref = api_get(f"/repos/{repo}/git/ref/tags/{tag_encoded}", None)
    object_type = remote_ref.get("object", {}).get("type")
    object_sha = remote_ref.get("object", {}).get("sha", "")
    require(bool(SHA40.fullmatch(object_sha)), "authoritative remote tag object has no valid SHA")

    if object_type == "commit":
        release_sha = object_sha
    elif object_type == "tag":
        tag_object = api_get(f"/repos/{repo}/git/tags/{object_sha}", None)
        require(tag_object.get("tag") == inputs.release_tag, "annotated tag object name does not match selected release tag")
        require(tag_object.get("object", {}).get("type") == "commit", "annotated release tag must point directly to a commit")
        release_sha = tag_object.get("object", {}).get("sha", "")
    else:
        raise ReleaseResolutionError("authoritative remote release ref must resolve to a commit or annotated tag")

    require(bool(SHA40.fullmatch(release_sha)), "authoritative remote tag did not resolve to a full commit SHA")
    require(checked_out_sha == release_sha, "checked-out source does not match the authoritative remote release tag")

    branch_encoded = urllib.parse.quote(inputs.default_branch, safe="")
    comparison = api_get(f"/repos/{repo}/compare/{release_sha}...{branch_encoded}", None)
    require(
        comparison.get("status") in {"ahead", "identical"},
        f"release commit {release_sha} is not contained in protected branch {inputs.default_branch}",
    )

    pulls = api_get(f"/repos/{repo}/commits/{release_sha}/pulls", {"per_page": "100"})
    merged = [
        pr
        for pr in pulls
        if pr.get("merged_at")
        and pr.get("base", {}).get("ref") == inputs.default_branch
        and isinstance(pr.get("number"), int)
    ]
    require(bool(merged), f"release commit is not associated with a merged pull request into {inputs.default_branch}")
    merged.sort(key=lambda pr: pr.get("merged_at", ""), reverse=True)
    pull = merged[0]
    pr_number = str(pull["number"])
    pr_head_sha = pull.get("head", {}).get("sha", "")
    require(bool(SHA40.fullmatch(pr_head_sha)), "unable to resolve exact reviewed pull-request head SHA")

    runs = api_get(
        f"/repos/{repo}/actions/workflows/{urllib.parse.quote(inputs.ci_workflow_file, safe='')}/runs",
        {
            "event": "pull_request",
            "head_sha": pr_head_sha,
            "status": "completed",
            "per_page": "100",
        },
    )
    expected_path = f".github/workflows/{inputs.ci_workflow_file}"
    successful_runs = [
        run
        for run in runs.get("workflow_runs", [])
        if run.get("event") == "pull_request"
        and run.get("head_sha") == pr_head_sha
        and run.get("conclusion") == "success"
        and run.get("path") in {None, expected_path}
        and isinstance(run.get("id"), int)
    ]
    require(bool(successful_runs), f"no successful canonical pull-request CI run proves reviewed head {pr_head_sha}")
    successful_runs.sort(key=lambda run: run.get("updated_at", ""), reverse=True)
    ci_run = successful_runs[0]
    ci_run_id = str(ci_run["id"])

    if inputs.required_gate_name:
        jobs = api_get(
            f"/repos/{repo}/actions/runs/{ci_run_id}/jobs",
            {"per_page": "100"},
        )
        require(
            any(
                job.get("name") == inputs.required_gate_name
                and job.get("conclusion") == "success"
                for job in jobs.get("jobs", [])
            ),
            f"successful CI run {ci_run_id} does not contain successful required gate {inputs.required_gate_name!r}",
        )

    return {
        "release_tag": inputs.release_tag,
        "release_sha": release_sha,
        "pr_number": pr_number,
        "pr_head_sha": pr_head_sha,
        "ci_run_id": ci_run_id,
    }


def action_inputs() -> Inputs:
    return Inputs(
        repository=os.environ.get("GITHUB_REPOSITORY", ""),
        release_tag=os.environ.get("WEFIX_RELEASE_TAG", ""),
        default_branch=os.environ.get("WEFIX_DEFAULT_BRANCH", "main"),
        ci_workflow_file=os.environ.get("WEFIX_CI_WORKFLOW_FILE", "ci.yml"),
        required_gate_name=os.environ.get("WEFIX_REQUIRED_GATE_NAME", ""),
        github_ref=os.environ.get("GITHUB_REF", ""),
        github_ref_name=os.environ.get("GITHUB_REF_NAME", ""),
        github_ref_type=os.environ.get("GITHUB_REF_TYPE", ""),
    )


def append_outputs(values: dict[str, str]) -> None:
    output_path = os.environ.get("GITHUB_OUTPUT", "")
    require(bool(output_path), "GITHUB_OUTPUT is unavailable")
    with open(output_path, "a", encoding="utf-8") as output:
        for key, value in values.items():
            output.write(f"{key}={value}\n")


def append_summary(values: dict[str, str], required_gate_name: str) -> None:
    summary_path = os.environ.get("GITHUB_STEP_SUMMARY", "")
    if not summary_path:
        return
    with open(summary_path, "a", encoding="utf-8") as summary:
        summary.write("### Reviewed release provenance\n\n")
        summary.write(f"- Tag: `{values['release_tag']}`\n")
        summary.write(f"- Release SHA: `{values['release_sha']}`\n")
        summary.write(f"- Reviewed source: PR #{values['pr_number']} at `{values['pr_head_sha']}`\n")
        summary.write(f"- Successful canonical CI run: `{values['ci_run_id']}`\n")
        if required_gate_name:
            summary.write(f"- Required successful CI gate: `{required_gate_name}`\n")


def main() -> int:
    try:
        inputs = action_inputs()
        token = os.environ.get("WEFIX_GITHUB_TOKEN", "")
        api = GitHubApi(token, os.environ.get("GITHUB_API_URL", "https://api.github.com"))
        values = resolve(inputs, api.get, local_commit_sha())
        append_outputs(values)
        append_summary(values, inputs.required_gate_name)
        print(
            "Resolved reviewed release "
            f"{values['release_tag']} -> {values['release_sha']} via PR #{values['pr_number']} "
            f"and CI run {values['ci_run_id']}"
        )
        return 0
    except (ReleaseResolutionError, subprocess.CalledProcessError) as error:
        print(f"::error::{error}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
