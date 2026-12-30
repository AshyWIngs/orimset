from contextlib import chdir
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
import unittest

from verify import check_files, check_imports, sources, verify_go, verify_sql


class PolicyTest(unittest.TestCase):
    def test_file_limit_includes_blank_lines_and_tests(self):
        with TemporaryDirectory() as folder:
            for name in ("test_tool.py", "example_test.go"):
                source = Path(folder, name)
                files = [source, Path(folder, "go.mod")]
                source.write_text("\n" * 700)
                self.assertEqual(check_files(files), [source.parent])
                source.write_text("\n" * 700 + "x")
                with self.assertRaisesRegex(SystemExit, "701 lines"):
                    check_files(files)

    def test_uncovered_go_file(self):
        with self.assertRaisesRegex(SystemExit, "go.mod"):
            check_files([Path("api/go.mod"), Path("tool/main.go")])

    def test_public_dependencies(self):
        package = "site/internal/public/http"
        check_imports(
            "site", package, ["site/administer", "external/admin", "site/shared"]
        )
        check_imports("site", "site/internal/admin", ["site/internal/studio"])
        for name in ("admin", "studio"):
            with self.assertRaisesRegex(SystemExit, "private dependency"):
                check_imports(
                    "site", package, ["site/shared", f"site/internal/{name}/data"]
                )

    def test_working_tree_includes_new_sources(self):
        with TemporaryDirectory() as folder, chdir(folder):
            subprocess.run(["git", "init", "-q"], check=True)
            Path(".gitignore").write_text("ignored.py\n")
            Path("ignored.py").touch()
            Path("new.py").touch()
            self.assertEqual(set(sources()), {Path(".gitignore"), Path("new.py")})

    def test_transitive_go_boundary(self):
        with TemporaryDirectory() as folder:
            root = Path(folder)
            (root / "go.mod").write_text("module example.org/site\n\ngo 1.27.0\n")
            for package in ("public", "shared", "admin"):
                (root / package).mkdir()
                (root / package / "pkg.go").write_text(f"package {package}\n")
            (root / "public/pkg.go").write_text(
                'package public\n\nimport _ "example.org/site/shared"\n'
            )
            verify_go(root)
            (root / "shared/pkg.go").write_text(
                'package shared\n\nimport _ "example.org/site/admin"\n'
            )
            with self.assertRaisesRegex(
                SystemExit, "private dependency example.org/site/admin"
            ):
                verify_go(root)

    def test_migration_cannot_disable_rules(self):
        with TemporaryDirectory() as folder:
            migration = Path(folder, "example.sql")
            migration.write_text("select 1; -- noqa\n")
            with self.assertRaises(subprocess.CalledProcessError) as failure:
                verify_sql([migration], capture_output=True)
            self.assertIn(b"CP01", failure.exception.stdout)
            self.assertEqual(failure.exception.returncode, 1)
            migration.write_text("SELECT 1;\n")
            verify_sql([migration])
