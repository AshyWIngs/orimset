from contextlib import chdir
from pathlib import Path
import os
from subprocess import CalledProcessError  # nosec B404 - exception type only
from tempfile import TemporaryDirectory
import unittest

from unittest.mock import patch

from tools import output, run
from verify import (
    check_files,
    check_imports,
    sources,
    verify_go,
    verify_sql,
    verify_web,
)


class PolicyTest(unittest.TestCase):
    def test_file_limit_includes_blank_lines_and_tests(self):
        with TemporaryDirectory() as folder:
            for name in (
                "test_tool.py",
                "example_test.go",
                "example.js",
                "example.ts",
                "example.vue",
                "page.html",
                "page.css",
                "migration.sql",
            ):
                source = Path(folder, name)
                files = [source, Path(folder, "go.mod")]
                limit = (
                    400 if source.suffix in {".vue", ".html", ".css", ".sql"} else 700
                )
                source.write_text("\n" * limit)
                self.assertEqual(check_files(files), [source.parent])
                source.write_text("\n" * limit + "x")
                with self.assertRaisesRegex(SystemExit, f"{limit + 1} lines"):
                    check_files(files)

    def test_source_width(self):
        with TemporaryDirectory() as folder:
            for ext in "go py js mjs cjs ts mts cts jsx tsx vue html css sql".split():
                with self.subTest(ext=ext):
                    source = Path(folder, f"example.{ext}")
                    files = [source, Path(folder, "go.mod")]
                    width = {"sql": 80, "py": 88}.get(ext, 100)
                    source.write_text("\t" + "я" * (width - 4) + "\r\n")
                    check_files(files)
                    source.write_text("ok\n" + "x" * (width + 1))
                    with self.assertRaisesRegex(SystemExit, f":2: {width + 1} columns"):
                        check_files(files)

    def test_web_tools_accept_the_same_formatted_sources(self):
        with TemporaryDirectory(dir=".") as folder:
            page = Path(folder, "index.html")
            page.write_text(
                '<!doctype html>\n<html lang="en">\n  <head>\n'
                '    <meta charset="utf-8" />\n    <title>Test</title>\n'
                "  </head>\n  <body></body>\n</html>\n"
            )
            stylesheet = Path(folder, "page.css")
            stylesheet.write_text(".page {\n  color: blue;\n}\n")
            component = Path(folder, "MyCard.vue")
            component.write_text(
                '<template>\n  <div class="card" />\n</template>\n\n'
                "<style scoped>\n.card {\n  color: red;\n}\n</style>\n"
            )
            verify_web([page, stylesheet, component])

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

    def test_tool_lookup_rejects_unknown_and_relative_programs(self):
        with self.assertRaisesRegex(ValueError, "Unknown verification tool"):
            run(["./git", "status"])
        with TemporaryDirectory() as folder, chdir(folder):
            with patch.dict(os.environ, PATH=".:"):
                with self.assertRaisesRegex(FileNotFoundError, "No absolute"):
                    run(["git", "--version"])
            with patch.dict(os.environ, PATH=folder):
                with self.assertRaisesRegex(FileNotFoundError, "Missing tool"):
                    run(["git", "--version"])

    def test_script_interpreter_ignores_relative_path_entries(self):
        with TemporaryDirectory() as folder, chdir(folder):
            shim = Path("node")
            shim.write_text("#!/bin/sh\nexit 35\n")
            shim.chmod(0o700)
            with patch.dict(os.environ, PATH=".::" + os.environ["PATH"]):
                self.assertRegex(output(["prettier", "--version"]), r"^\d+\.")

    def test_argument_is_not_interpreted_by_a_shell(self):
        literal = "one two; echo unexpected"
        self.assertEqual(
            output(["node", "-p", "process.argv[1]", literal]).strip(), literal
        )

    def test_working_tree_includes_new_sources(self):
        with TemporaryDirectory() as folder, chdir(folder):
            run(["git", "init", "-q"])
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

    def test_sql_config_without_migrations(self):
        verify_sql([])

    def test_migration_cannot_disable_rules(self):
        with TemporaryDirectory() as folder:
            migration = Path(folder, "example.sql")
            migration.write_text("select 1; -- noqa\n")
            with self.assertRaises(CalledProcessError) as failure:
                verify_sql([migration], capture_output=True)
            self.assertIn(b"CP01", failure.exception.stdout)
            self.assertEqual(failure.exception.returncode, 1)
            migration.write_text("SELECT 1;\n")
            verify_sql([migration])
