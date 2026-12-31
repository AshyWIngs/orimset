"""Apply repository policy to the working tree, including new source files."""

import json
import os
from pathlib import Path

from tools import output, run

HTML = ".html"
ALL_GO_PACKAGES = "./..."
WEB = {
    ".js",
    ".cjs",
    ".mjs",
    ".jsx",
    ".ts",
    ".cts",
    ".mts",
    ".tsx",
    ".vue",
    HTML,
    ".css",
}
SOURCE = WEB | {".go", ".py", ".sql"}
COMPACT_FILES = {HTML, ".css", ".vue", ".sql"}
WIDTH = {".py": 88, ".sql": 80}


def sources():
    paths = output(
        ["git", "ls-files", "-z", "--cached", "--others", "--exclude-standard"]
    )
    files = map(Path, paths.split("\0"))
    return [p for p in files if not p.is_symlink() and p.is_file()]


def check_files(paths):
    modules = {p.parent for p in paths if p.name == "go.mod"}
    for path in paths:
        if path.suffix == ".go" and modules.isdisjoint(path.parents):
            raise SystemExit(f"{path}: no enclosing go.mod")
        if path.suffix.lower() in SOURCE:
            check_size(path)
    return sorted(modules)


def check_size(path):
    suffix = path.suffix.lower()
    width = WIDTH.get(suffix, 100)
    limit = 400 if suffix in COMPACT_FILES else 700
    with path.open(encoding="utf-8") as source:
        for number, line in enumerate(source, 1):
            if number > limit:
                raise SystemExit(f"{path}: {number} lines exceeds {limit}")
            columns = len(line.rstrip("\n").expandtabs(4))
            if columns > width:
                raise SystemExit(f"{path}:{number}: {columns} columns exceeds {width}")


def verify_web(paths):
    web = [p for p in paths if p.suffix.lower() in WEB]
    groups = (
        (WEB, ["prettier", "--check"]),
        ({HTML}, ["html-validate", "--max-warnings=0"]),
    )
    for extensions, command in groups:
        inputs = [str(p.absolute()) for p in web if p.suffix.lower() in extensions]
        if inputs:
            run([*command, *inputs])
    styles = {
        str(p.absolute()): p.read_text(encoding="utf-8")
        for p in web
        if p.suffix.lower() in {".css", ".vue"}
    }
    if styles:
        run(["node", "checks/styles.mjs"], stdin_data=json.dumps(styles).encode())


def check_imports(module, package, dependencies):
    prefix = module + "/"
    if "public" not in package.removeprefix(prefix).split("/"):
        return
    for dependency in dependencies:
        if dependency.startswith(prefix):
            parts = dependency.removeprefix(prefix).split("/")
            if {"admin", "studio"}.intersection(parts):
                raise SystemExit(f"{package}: private dependency {dependency}")


def verify_go(directory):
    print(f"Checking Go module in {directory}", flush=True)
    unformatted = output(["gofmt", "-l", "."], cwd=directory)
    if unformatted:
        raise SystemExit(f"Run gofmt on:\n{unformatted}")
    packages = output(
        [
            "go",
            "list",
            "-f",
            '{{.Module.Path}} {{.ImportPath}} {{join .Deps " "}}',
            ALL_GO_PACKAGES,
        ],
        cwd=directory,
    )
    if not packages.strip():
        raise SystemExit(f"{directory}: no Go packages found")
    for line in packages.splitlines():
        module, package, *dependencies = line.split()
        check_imports(module, package, dependencies)
    run(["go", "vet", ALL_GO_PACKAGES], cwd=directory)
    run(
        [
            "go",
            "run",
            os.environ["GOLANGCI"],
            "run",
            "--config",
            str(Path(".golangci.yml").resolve()),
            ALL_GO_PACKAGES,
        ],
        cwd=directory,
    )
    run(
        ["go", "run", os.environ["GOVULNCHECK"], "-test", ALL_GO_PACKAGES],
        cwd=directory,
    )
    run(["go", "test", "-race", ALL_GO_PACKAGES], cwd=directory)


def verify_sql(paths, *, capture_output=False):
    migrations = [str(p.absolute()) for p in paths if p.suffix.lower() == ".sql"]
    command = [
        "sqlfluff",
        "lint",
        "--ignore-local-config",
        "--config",
        ".sqlfluff",
        "--disregard-sqlfluffignores",
        "--disable-noqa",
    ]
    if migrations:
        run([*command, *migrations], capture_output=capture_output)
    else:
        # Exercise the dialect and configuration even before the first migration.
        run([*command, "-"], stdin_data=b"SELECT 1;\n")


if __name__ == "__main__":
    files = sources()
    modules = check_files(files)
    verify_web(files)
    for root in modules:
        verify_go(root)
    verify_sql(files)
