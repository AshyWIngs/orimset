import io
from subprocess import CalledProcessError, CompletedProcess  # nosec B404 - test data
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

from updates import action_releases, npm_updates


class ReleaseTest(unittest.TestCase):
    @patch("updates.run")
    def test_outdated_is_informational_and_registry_errors_fail(self, run):
        run.return_value = CompletedProcess(
            ["npm", "outdated"], 1, '{"tool":{"current":"1.0.0","latest":"2.0.0"}}'
        )
        with redirect_stdout(io.StringIO()) as report:
            npm_updates()
        self.assertIn("tool: 1.0.0 -> 2.0.0", report.getvalue())
        for status, data in [(1, '{"error":{"code":"E503"}}'), (1, "{}"), (2, "{}")]:
            run.return_value = CompletedProcess(["npm", "outdated"], status, data)
            with self.assertRaises(CalledProcessError):
                npm_updates()

    @patch("updates.output")
    def test_action_report_keeps_pins_and_rejects_incomplete_results(self, query):
        with TemporaryDirectory() as folder:
            directory = Path(folder)
            workflow = directory / "check.yaml"
            workflow.write_text(
                "jobs:\n  check:\n    steps:\n"
                "      - uses: ./local\n"
                "      - uses: actions/checkout@v7\n"
                "      - uses: actions/checkout@v7\n"
            )
            query.return_value = "v7.0.1\n"
            with redirect_stdout(io.StringIO()) as report:
                action_releases(directory)
            query.assert_called_once()
            self.assertIn(
                "actions/checkout: pinned v7, latest release v7.0.1", report.getvalue()
            )
            query.return_value = ""
            with self.assertRaisesRegex(ValueError, "Missing release"):
                action_releases(directory)
            workflow.write_text("jobs: {check: {steps: [{uses: unpinned}]}}")
            with self.assertRaisesRegex(ValueError, "Invalid action"):
                action_releases(directory)
