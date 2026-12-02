"""Offline fixtures run the exact Python published by the advisory workflow."""
import json
import os
import runpy
import subprocess
import tempfile
import textwrap
import unittest
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier, Lock
from pathlib import Path
from unittest.mock import patch

REPO = "crgasparoto-br/controle_calorias"
ROOT = Path(__file__).resolve().parents[1]
WORKFLOW = 277626254
HEAD, BASE, PREVIEW = ("1" * 40, "2" * 40, "3" * 40)
LIST = f"actions/workflows/{WORKFLOW}/runs?head_sha={HEAD}&event=pull_request&per_page=100"
JOBS = "actions/runs/10/attempts/2/jobs?per_page=100"
COMMENTS = "issues/42/comments?per_page=100"


class TestAdvisory(unittest.TestCase):
    def test_authenticated_publisher(self):
        green, other = "sucesso técnico", "terminou com ressalva ou falha"
        cases = {
            "success": green, "failure": other, "cancelled": other, "skipped": other,
            "opted-draft": green, "repeat": green, "serialized-replay": green,
            **dict.fromkeys(("unlabeled", "closed", "fork", "old", "partial", "missing",
                             "duplicate-job", "duplicate-run", "head-change", "base-change",
                             "bad-preview", "ci-change", "pr-change", "wrong-app",
                             "no-trigger-pr", "multi-trigger-pr", "no-run-pr", "multi-run-pr",
                             "late-head-change", "late-base-change", "late-preview-change")),
        }
        workflow = (ROOT / ".github/workflows/dot-ci-advisory.yml").read_text(encoding="utf-8")
        block, sep, _ = workflow.split("python3 - <<'PY'\n", 1)[1].partition("\n          PY")
        self.assertTrue(sep)
        for case, expected in cases.items():
            with self.subTest(case=case), tempfile.TemporaryDirectory() as d:
                path = Path(d)
                publisher = path / "publisher.py"
                publisher.write_text(textwrap.dedent(block), encoding="utf-8")
                self.exercise(path, publisher, case, expected)

        # Serializes only publisher jobs for the same PR; this is not an API CAS.
        self.assertIn("group: dot-ci-pr-${{ github.event.workflow_run.pull_requests[0].number", workflow)
        self.assertIn("cancel-in-progress: false", workflow)

    def exercise(self, path, publisher, case, expected):
        head = {"sha": HEAD, "repo": {"full_name": REPO}}
        base = {"sha": BASE, "repo": {"full_name": REPO}, "ref": "develop"}
        context = {"number": 42, "head": head, "base": base}
        pr = dict(context, state="open", draft=case == "opted-draft", merge_commit_sha=PREVIEW,
                  labels=[{"name": "dot-ci-notify"}])
        terminal = case if case in {"failure", "cancelled", "skipped"} else "success"
        run = {"id": 10, "workflow_id": WORKFLOW, "head_sha": HEAD, "head_repository": {"full_name": REPO},
               "pull_requests": [context], "run_number": 1, "run_attempt": 2,
               "status": "completed", "conclusion": terminal}
        links = {"no-trigger-pr": [], "multi-trigger-pr": [context, dict(context, number=43)]}
        trigger = dict(run, run_attempt=1 if case == "old" else 2,
                       pull_requests=links.get(case, [context]))
        if case == "no-run-pr":
            run["pull_requests"] = []
        if case == "multi-run-pr":
            run["pull_requests"] = [context, dict(context, number=43)]
        job = {"id": 100, "name": "Agent-first gate", "status": "completed", "conclusion": terminal,
               "check_run_url": f"https://api.github.com/repos/{REPO}/check-runs/100"}
        check = dict(job, head_sha=PREVIEW, app={"id": 1 if case == "wrong-app" else 15368})
        if case == "unlabeled":
            pr["labels"] = []
        if case == "closed":
            pr["state"] = "closed"
        if case == "fork":
            pr["head"] = dict(head, repo={"full_name": "foreign/controle_calorias"})
        if case == "head-change":
            pr["head"] = dict(head, sha="4" * 40)
        if case == "base-change":
            pr["base"] = dict(base, sha="5" * 40)
        if case == "partial":
            run.update(status="queued", conclusion=None)
        runs = [run, dict(run, id=11)] if case == "duplicate-run" else [run]
        jobs = [] if case == "missing" else [job, job] if case == "duplicate-job" else [job]
        parents = [BASE, HEAD] if case != "bad-preview" else [HEAD, BASE]
        answer = {"pulls/42": pr, f"git/commits/{PREVIEW}": {"parents": [{"sha": x} for x in parents]},
                  LIST: [{"workflow_runs": runs}], JOBS: [{"jobs": jobs}], "check-runs/100": check,
                  COMMENTS: [[]]}
        fixture = path / "event.json"
        fixture.write_text(json.dumps({"action": "completed", "workflow_run": trigger}), encoding="utf-8")
        counts, posts = {}, []

        def get(args, **options):
            self.assertEqual(args[:2], ["gh", "api"])
            key = args[-1].removeprefix(f"repos/{REPO}/")
            counts[key] = counts.get(key, 0) + 1
            if case == "ci-change" and key == LIST and counts[key] == 2:
                return json.dumps([{"workflow_runs": [dict(run, run_attempt=3, status="queued", conclusion=None)]}])
            if key == "pulls/42" and counts[key] == 2:
                changed = {
                    "pr-change": {"labels": []},
                    "late-head-change": {"head": dict(head, sha="4" * 40)},
                    "late-base-change": {"base": dict(base, sha="5" * 40)},
                    "late-preview-change": {"merge_commit_sha": "6" * 40},
                }
                if case in changed:
                    return json.dumps(dict(pr, **changed[case]))
            return json.dumps(answer[key])

        def post(args, **options):
            self.assertEqual(args[:5], ["gh", "api", "--method", "POST", f"repos/{REPO}/issues/42/comments"])
            posts.append(args[6])
            answer[COMMENTS][0].append({"user": {"login": "github-actions[bot]"}, "body": args[6]})

        with patch.dict(os.environ, {"GITHUB_EVENT_PATH": str(fixture)}):
            with patch.object(subprocess, "check_output", get), patch.object(subprocess, "run", post):
                if expected is None:
                    with self.assertRaises(SystemExit) as blocked:
                        runpy.run_path(str(publisher))
                    self.assertEqual(blocked.exception.code, 0)
                    self.assertEqual(posts, [])
                    return
                if case == "serialized-replay":
                    # Two simultaneous notifications compete in a mock scheduler.
                    # GitHub Actions provides the real per-PR serialization.
                    ready, group = Barrier(2), Lock()

                    def delivery():
                        ready.wait(timeout=5)
                        with group:
                            try:
                                runpy.run_path(str(publisher))
                                return "posted"
                            except SystemExit as repeat:
                                self.assertEqual(repeat.code, 0)
                                return "deduplicated"

                    with ThreadPoolExecutor(max_workers=2) as workers:
                        futures = [workers.submit(delivery) for _ in range(2)]
                        self.assertCountEqual([f.result(timeout=10) for f in futures],
                                              ["posted", "deduplicated"])
                else:
                    runpy.run_path(str(publisher))
                self.assertEqual(len(posts), 1)
                self.assertIn(expected, posts[0])
                self.assertIn("Não certifica handoff, auditoria ou merge.", posts[0])
                self.assertIn(f"https://github.com/{REPO}/actions/runs/10/job/100", posts[0])
                if case == "repeat":
                    answer[COMMENTS] = [[{"user": {"login": "github-actions[bot]"}, "body": posts[0]}]]
                    with self.assertRaises(SystemExit) as repeat:
                        runpy.run_path(str(publisher))
                    self.assertEqual(repeat.exception.code, 0)
                    self.assertEqual(len(posts), 1)


if __name__ == "__main__":
    unittest.main(verbosity=2)
