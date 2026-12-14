import os
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

APP_ROOT = (
    Path(__file__).resolve().parents[2]
    / "assets/p2p/harness-blueprint-p2p-exception-resolution/template/app"
)


@pytest.mark.parametrize("package_mode", [False, True])
def test_blueprint_supports_standalone_and_package_imports(package_mode: bool) -> None:
    module = "P2PExceptionAgent.main" if package_mode else "main"
    result = subprocess.run(
        [
            sys.executable,
            "-c",
            (
                f"from {module} import invoke; "
                "assert invoke({'invoiceReference': 'synthetic-invoice'})"
                "['status'] == 'CONFIGURATION_REQUIRED'"
            ),
        ],
        cwd=APP_ROOT if package_mode else APP_ROOT / "P2PExceptionAgent",
        env={
            key: value
            for key, value in os.environ.items()
            if not key.startswith("P2P_")
        },
        capture_output=True,
        text=True,
        check=False,
    )
    assert result.returncode == 0, result.stderr


@pytest.mark.parametrize(
    "test_path",
    ["tests/test_contract.py", "tests/p2p/test_blueprint_contract.py"],
)
def test_blueprint_contract_runs_in_template_and_activated_layouts(
    tmp_path: Path, test_path: str
) -> None:
    shutil.copytree(APP_ROOT, tmp_path / "app")
    target = tmp_path / test_path
    target.parent.mkdir(parents=True)
    shutil.copyfile(APP_ROOT.parent / "tests/test_contract.py", target)
    result = subprocess.run(
        [sys.executable, "-m", "pytest", "-q", str(target)],
        cwd=tmp_path,
        capture_output=True,
        text=True,
        check=False,
    )
    assert result.returncode == 0, result.stdout + result.stderr
