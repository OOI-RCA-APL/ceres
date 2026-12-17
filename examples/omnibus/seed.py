"""Load the omnibus example's users, groups, permissions and workspaces into its database.

Run from `examples/omnibus` with the Ceres CLI on `PATH` or as `CERES`. Every row loads with
`--on-conflict update`, so running it again resets the seeded rows and leaves the rest alone.
"""

import json
import os
import subprocess
import sys
import tempfile
from pathlib import Path

SEED = Path(__file__).parent / "seed"

# Referenced rows load before the rows referencing them.
ROWS = [
    "users",
    "user-invites",
    "user-password-resets",
    "groups",
    "group-memberships",
    "user-permissions",
    "group-permissions",
]


def load(ceres: str, kind: str, lines: list[str]) -> None:
    """Load `lines` of JSON rows as `kind` through the CLI.

    Args:
        ceres: The CLI to run.
        kind: The command naming the entity, such as `users`.
        lines: One compact JSON document per row.

    Raises:
        CalledProcessError: The CLI refused the rows.
    """
    with tempfile.TemporaryDirectory() as directory:
        path = Path(directory) / f"{kind}.jsonl"
        path.write_text("".join(f"{line}\n" for line in lines))
        subprocess.run(
            [ceres, "--no-color", kind, "load", str(path), "--on-conflict", "update"],
            check=True,
        )


def main() -> None:
    ceres = os.environ.get("CERES", "ceres")

    for kind in ROWS:
        lines = (SEED / f"{kind}.jsonl").read_text().splitlines()
        load(ceres, kind, [line for line in lines if line.strip()])

    # Kept pretty in the repository, so each is compacted into the one line a row must be.
    workspaces = sorted((SEED / "workspaces").glob("*.json"))
    load(
        ceres,
        "workspaces",
        [json.dumps(json.loads(path.read_text())) for path in workspaces],
    )


if __name__ == "__main__":
    try:
        main()
    except subprocess.CalledProcessError as error:
        sys.exit(error.returncode)
