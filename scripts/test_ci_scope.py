"""Run the CI path decision on real local Git merge commits, including deletions."""
import os
from pathlib import Path
import re
import subprocess
import tempfile
import textwrap
import unittest


WORKFLOWS = Path(__file__).resolve().parents[1] / ".github" / "workflows"
CI = (WORKFLOWS / "ci.yml").read_text()
SCOPE = CI.split("        id: scope\n", 1)[1].split("      - uses:", 1)[0]
SCRIPT = textwrap.dedent(SCOPE.split("        run: |\n", 1)[1])


class PullRequestScopeTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.repo = Path(self.tmp.name) / "repo"
        self.repo.mkdir()
        self.env = dict(os.environ, GIT_CONFIG_NOSYSTEM="1", GIT_CONFIG_GLOBAL=os.devnull,
                        GIT_AUTHOR_NAME="Test", GIT_AUTHOR_EMAIL="ci@example.invalid",
                        GIT_COMMITTER_NAME="Test", GIT_COMMITTER_EMAIL="ci@example.invalid")
        self.git("init", "--quiet")
        for name in ("README.md", "docs/PLAN.md", "src/app.tsx"):
            target = self.repo / name
            target.parent.mkdir(exist_ok=True)
            target.write_text("original\n")
        self.git("add", ".")
        self.git("commit", "--quiet", "-m", "base")
        self.base = self.git("rev-parse", "HEAD")

    def git(self, *args):
        return subprocess.check_output(["git", *args], cwd=self.repo, env=self.env, text=True).strip()

    def make_merge(self, changes):
        for name, content in changes.items():
            path = self.repo / name
            if content is None:
                path.unlink()
            else:
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_text(content)
        self.git("add", "-A")
        self.git("commit", "--quiet", "--allow-empty", "-m", "pull request")
        head = self.git("rev-parse", "HEAD")
        self.git("checkout", "--quiet", "--detach", self.base)
        self.git("merge", "--quiet", "--no-ff", "-m", "tested merge", head)
        return head

    def docs_only(self, head, base=None):
        output = Path(self.tmp.name) / "outputs"
        output.write_text("")
        env = dict(self.env, PR_BASE=self.base if base is None else base,
                   PR_HEAD=head, GITHUB_OUTPUT=str(output))
        subprocess.run(["bash", "-eu", "-o", "pipefail", "-c", SCRIPT], env=env, cwd=self.repo,
                       check=True)
        value = output.read_text().strip()
        self.assertIn(value, {"docs_only=true", "docs_only=false"})
        return value == "docs_only=true"

    def test_documentation_additions_deletions_and_unusual_evidence_names(self):
        head = self.make_merge({"README.md": "edited\n", "docs/PLAN.md": None,
                                "AGENTS.md": "notes", "infra/aws/DEPLOYMENT.md": "guide",
                                "docs/implementations/calendar/README.md": "guide",
                                "docs/evidence/2026/a\nfigure.png": "fixture"})
        self.assertTrue(self.docs_only(head))
        self.assertFalse(self.docs_only("0" * 40))
        self.assertFalse(self.docs_only(head, base="0" * 40))

    def test_code_renamed_into_documentation_still_builds(self):
        head = self.make_merge({"src/app.tsx": None, "docs/EXAMPLE.md": "original\n"})
        self.assertFalse(self.docs_only(head))

    def test_mixed_documentation_and_new_runtime_or_ci_files_build(self):
        head = self.make_merge({"docs/PLAN.md": "edited", "src/new.ts": "x", ".github/workflows/ci.yml": "x"})
        self.assertFalse(self.docs_only(head))

    def test_nested_document_inputs_and_study_fixtures_build(self):
        head = self.make_merge({"docs/deliverables/spec.md": "changed", "docs/user-study/records.csv": "x"})
        self.assertFalse(self.docs_only(head))

    def test_unverified_or_empty_merge_builds(self):
        self.assertFalse(self.docs_only(self.base))
        self.assertFalse(self.docs_only(self.make_merge({})))

    def test_gates_preserve_release_and_manual_builds(self):
        self.assertIn("if: github.event_name == 'pull_request'", SCOPE)
        jobs = dict(re.findall(r"^  (spring|web|python|release):\n(.*?)(?=^  \w+:\n|\Z)",
                               CI, re.MULTILINE | re.DOTALL))
        self.assertNotIn("docs_only", jobs["python"])
        self.assertIn("needs: spring\n    if: needs.spring.outputs.docs_only != 'true'", jobs["web"])
        self.assertEqual(jobs["spring"].count("if: steps.scope.outputs.docs_only != 'true'"), 3)
        self.assertIn("needs: [spring, python, web]", jobs["release"])
        self.assertIn("github.event_name == 'push' && github.ref == 'refs/heads/main'", jobs["release"])
        for job in ("spring", "web", "release"):
            self.assertIn("if-no-files-found: error", jobs[job])

    def test_manual_integrated_workflow_builds_jar_then_tests_export(self):
        manual = (WORKFLOWS / "quality.yml").read_text().split("  verify:\n", 1)[1]
        self.assertLess(manual.index("mvnw -f pom.xml -B -DskipTests package"),
                        manual.index("expo export --platform all"))
        self.assertLess(manual.index("expo export --platform all"), manual.index("npm run test:integrated"))
        self.assertIn("DRIVEMATE_WEB_STATIC: '1'", manual)
