"""Run the verification toolchain without a shell or checkout-relative PATH entries."""

import os
from pathlib import Path
import shutil
import subprocess  # nosec B404 - only the fixed tools below may be launched

SYSTEM_TOOLS = {"git", "go", "gofmt", "node", "npm", "gh"}
LOCAL_TOOLS = {
    "prettier": "node_modules/.bin/prettier",
    "html-validate": "node_modules/.bin/html-validate",
    "sqlfluff": ".venv/bin/sqlfluff",
}


def executable(name, search):
    if name in LOCAL_TOOLS:
        return str(Path(__file__).resolve().parents[1] / LOCAL_TOOLS[name])
    if name not in SYSTEM_TOOLS:
        raise ValueError(f"Unknown verification tool: {name}")
    path = shutil.which(name, path=search)
    if not path:
        raise FileNotFoundError(f"Missing tool: {name}")
    return path


def run(
    command,
    *,
    cwd=None,
    capture_output=False,
    capture_stdout=False,
    stdin_data=None,
    timeout=None,
    check=True,
):
    program, *arguments = command
    # Script interpreters invoked via /usr/bin/env must use the same absolute PATH.
    search = os.pathsep.join(p for p in os.get_exec_path() if os.path.isabs(p))
    if not search:
        raise FileNotFoundError("No absolute directories in PATH")
    # Only the executable is resolved. Arguments are passed verbatim, never to a shell.
    # nosemgrep: dangerous-subprocess-use-audit
    return subprocess.run(  # nosec B603
        [executable(program, search), *arguments],
        cwd=cwd,
        env={**os.environ, "PATH": search},
        check=check,
        capture_output=capture_output,
        stdout=subprocess.PIPE if capture_stdout else None,
        input=stdin_data,
        timeout=timeout,
    )


def output(command, **options):
    return run(command, capture_stdout=True, **options).stdout.decode()
