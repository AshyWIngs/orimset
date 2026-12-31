"""Read-only release report for direct npm dependencies and workflow actions."""

import json
import re
import subprocess
from pathlib import Path

import yaml


def npm_updates():
    result = subprocess.run(
        ["npm", "outdated", "--include=dev", "--depth=0", "--json"],
        stdout=subprocess.PIPE,
        text=True,
        timeout=120,
    )
    packages = json.loads(result.stdout)
    # npm exits with 1 both for outdated packages and for registry errors.
    if result.returncode != 1 or not packages or "error" in packages:
        result.check_returncode()
    for name, versions in sorted(packages.items()):
        print(f"npm {name}: {versions['current']} -> {versions['latest']}")


def workflow_steps(path):
    workflow = yaml.safe_load(path.read_text(encoding="utf-8"))
    for job in workflow["jobs"].values():
        yield from job.get("steps", [])


def actions(directory):
    for path in sorted(directory.glob("*.y*ml")):
        for step in workflow_steps(path):
            ref = step.get("uses", "")
            if not ref or ref.startswith(("./", "docker://")):
                continue
            action, _, pin = ref.partition("@")
            repo = "/".join(action.split("/")[:2])
            if not pin or not re.fullmatch(r"[\w.-]+/[\w.-]+", repo):
                raise ValueError(f"Invalid action in {path}: {ref}")
            yield repo, pin


def action_releases(directory):
    for repo, pin in sorted(set(actions(directory))):
        latest = subprocess.check_output(
            ["gh", "api", f"repos/{repo}/releases/latest", "--jq", ".tag_name"],
            text=True,
            timeout=30,
        ).strip()
        if not latest or latest == "null":
            raise ValueError(f"Missing release tag for {repo}")
        print(f"Action {repo}: pinned {pin}, latest release {latest}")


if __name__ == "__main__":
    npm_updates()
    action_releases(Path(".github/workflows"))
