"""Apply repository policy to the working tree, including new source files."""

import os
from pathlib import Path
import subprocess

MAX_LINES = 700


def sources():
    paths = subprocess.check_output(
        ["git", "ls-files", "-z", "--cached", "--others", "--exclude-standard"]
    )
    files = map(Path, paths.decode().split("\0"))
    return [p for p in files if not p.is_symlink() and p.is_file()]


def check_files(paths):
    modules = {p.parent for p in paths if p.name == "go.mod"}
    for path in paths:
        if path.suffix == ".go" and modules.isdisjoint(path.parents):
            raise SystemExit(f"{path}: no enclosing go.mod")
        if path.suffix in {".py", ".go"}:
            with path.open(encoding="utf-8") as source:
                count = sum(1 for _ in source)
            if count > MAX_LINES:
                raise SystemExit(f"{path}: {count} lines exceeds {MAX_LINES}")
    return sorted(modules)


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
    unformatted = subprocess.check_output(
        ["gofmt", "-l", "."], cwd=directory, text=True
    )
    if unformatted:
        raise SystemExit(f"Run gofmt on:\n{unformatted}")
    packages = subprocess.check_output(
        [
            "go",
            "list",
            "-f",
            '{{.Module.Path}} {{.ImportPath}} {{join .Deps " "}}',
            "./...",
        ],
        cwd=directory,
        text=True,
    )
    if not packages.strip():
        raise SystemExit(f"{directory}: no Go packages found")
    for line in packages.splitlines():
        module, package, *dependencies = line.split()
        check_imports(module, package, dependencies)
    subprocess.run(["go", "vet", "./..."], cwd=directory, check=True)
    subprocess.run(
        [
            "go",
            "run",
            os.environ["GOLANGCI"],
            "run",
            "--config",
            str(Path(".golangci.yml").resolve()),
            "./...",
        ],
        cwd=directory,
        check=True,
    )
    subprocess.run(["go", "test", "-race", "./..."], cwd=directory, check=True)


def verify_sql(paths, *, capture_output=False):
    migrations = [str(p.absolute()) for p in paths if p.suffix == ".sql"]
    command = [
        ".venv/bin/sqlfluff",
        "lint",
        "--ignore-local-config",
        "--config",
        ".sqlfluff",
        "--disregard-sqlfluffignores",
        "--disable-noqa",
    ]
    if migrations:
        subprocess.run(
            [*command, *migrations], check=True, capture_output=capture_output
        )
    else:
        # Exercise the dialect and configuration even before the first migration.
        subprocess.run([*command, "-"], input=b"SELECT 1;\n", check=True)


if __name__ == "__main__":
    files = sources()
    for root in check_files(files):
        verify_go(root)
    verify_sql(files)
