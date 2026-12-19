#!/usr/bin/env python3
from __future__ import annotations

import importlib.util
import pathlib
import sys
import unittest

ROOT = pathlib.Path(__file__).resolve().parents[1]
MODULE_PATH = ROOT / "deploy" / "website" / "reviewed_release.py"
spec = importlib.util.spec_from_file_location("resolve_reviewed_release", MODULE_PATH)
assert spec and spec.loader
module = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = module
spec.loader.exec_module(module)

A = "a" * 40
B = "b" * 40
C = "c" * 40


class FakeApi:
    def __init__(self, responses):
        self.responses = responses
        self.calls = []

    def __call__(self, path, query=None):
        self.calls.append((path, query))
        request_key = (path, tuple(sorted((query or {}).items())))
        if request_key not in self.responses:
            raise AssertionError(f"Unexpected API call: {request_key}")
        return self.responses[request_key]


def key(path, query=None):
    return (path, tuple(sorted((query or {}).items())))


def inputs(**overrides):
    values = dict(
        repository="mAIstudio-ltd/wefix-website",
        release_tag="v1.2.3",
        default_branch="main",
        ci_workflow_file="ci.yml",
        required_gate_name="",
        github_ref="refs/tags/v1.2.3",
        github_ref_name="v1.2.3",
        github_ref_type="tag",
    )
    values.update(overrides)
    return module.Inputs(**values)


class ResolveReviewedReleaseTests(unittest.TestCase):
    def test_lightweight_tag_resolves_reviewed_ci_provenance(self):
        api = FakeApi(
            {
                key("/repos/mAIstudio-ltd/wefix-website/git/ref/tags/v1.2.3"): {
                    "object": {"type": "commit", "sha": A}
                },
                key(f"/repos/mAIstudio-ltd/wefix-website/compare/{A}...main"): {"status": "ahead"},
                key(f"/repos/mAIstudio-ltd/wefix-website/commits/{A}/pulls", {"per_page": "100"}): [
                    {
                        "number": 42,
                        "merged_at": "2026-09-04T09:00:00Z",
                        "base": {"ref": "main"},
                        "head": {"sha": B},
                    }
                ],
                key(
                    "/repos/mAIstudio-ltd/wefix-website/actions/workflows/ci.yml/runs",
                    {
                        "event": "pull_request",
                        "head_sha": B,
                        "status": "completed",
                        "per_page": "100",
                    },
                ): {
                    "workflow_runs": [
                        {
                            "id": 99,
                            "event": "pull_request",
                            "head_sha": B,
                            "conclusion": "success",
                            "path": ".github/workflows/ci.yml",
                            "updated_at": "2026-09-04T08:30:00Z",
                        }
                    ]
                },
            }
        )

        result = module.resolve(inputs(), api, A)

        self.assertEqual(
            result,
            {
                "release_tag": "v1.2.3",
                "release_sha": A,
                "pr_number": "42",
                "pr_head_sha": B,
                "ci_run_id": "99",
            },
        )

    def test_annotated_tag_and_required_gate_are_supported(self):
        api = FakeApi(
            {
                key("/repos/mAIstudio-ltd/wefix-website/git/ref/tags/v1.2.3"): {
                    "object": {"type": "tag", "sha": C}
                },
                key(f"/repos/mAIstudio-ltd/wefix-website/git/tags/{C}"): {
                    "tag": "v1.2.3",
                    "object": {"type": "commit", "sha": A},
                },
                key(f"/repos/mAIstudio-ltd/wefix-website/compare/{A}...main"): {"status": "identical"},
                key(f"/repos/mAIstudio-ltd/wefix-website/commits/{A}/pulls", {"per_page": "100"}): [
                    {
                        "number": 7,
                        "merged_at": "2026-09-04T09:00:00Z",
                        "base": {"ref": "main"},
                        "head": {"sha": B},
                    }
                ],
                key(
                    "/repos/mAIstudio-ltd/wefix-website/actions/workflows/ci.yml/runs",
                    {
                        "event": "pull_request",
                        "head_sha": B,
                        "status": "completed",
                        "per_page": "100",
                    },
                ): {
                    "workflow_runs": [
                        {
                            "id": 101,
                            "event": "pull_request",
                            "head_sha": B,
                            "conclusion": "success",
                            "path": ".github/workflows/ci.yml",
                            "updated_at": "2026-09-04T08:30:00Z",
                        }
                    ]
                },
                key(f"/repos/mAIstudio-ltd/wefix-website/actions/runs/101/jobs", {"per_page": "100"}): {
                    "jobs": [{"name": "CI Gate", "conclusion": "success"}]
                },
            }
        )

        result = module.resolve(inputs(required_gate_name="CI Gate"), api, A)
        self.assertEqual(result["release_sha"], A)
        self.assertEqual(result["ci_run_id"], "101")

    def test_release_must_be_contained_in_protected_branch(self):
        api = FakeApi(
            {
                key("/repos/mAIstudio-ltd/wefix-website/git/ref/tags/v1.2.3"): {
                    "object": {"type": "commit", "sha": A}
                },
                key(f"/repos/mAIstudio-ltd/wefix-website/compare/{A}...main"): {"status": "diverged"},
            }
        )

        with self.assertRaisesRegex(module.ReleaseResolutionError, "not contained"):
            module.resolve(inputs(), api, A)

    def test_release_requires_exact_successful_pr_ci_head(self):
        api = FakeApi(
            {
                key("/repos/mAIstudio-ltd/wefix-website/git/ref/tags/v1.2.3"): {
                    "object": {"type": "commit", "sha": A}
                },
                key(f"/repos/mAIstudio-ltd/wefix-website/compare/{A}...main"): {"status": "ahead"},
                key(f"/repos/mAIstudio-ltd/wefix-website/commits/{A}/pulls", {"per_page": "100"}): [
                    {
                        "number": 42,
                        "merged_at": "2026-09-04T09:00:00Z",
                        "base": {"ref": "main"},
                        "head": {"sha": B},
                    }
                ],
                key(
                    "/repos/mAIstudio-ltd/wefix-website/actions/workflows/ci.yml/runs",
                    {
                        "event": "pull_request",
                        "head_sha": B,
                        "status": "completed",
                        "per_page": "100",
                    },
                ): {
                    "workflow_runs": [
                        {
                            "id": 99,
                            "event": "pull_request",
                            "head_sha": C,
                            "conclusion": "success",
                            "path": ".github/workflows/ci.yml",
                        }
                    ]
                },
            }
        )

        with self.assertRaisesRegex(module.ReleaseResolutionError, "no successful canonical"):
            module.resolve(inputs(), api, A)


if __name__ == "__main__":
    unittest.main()
