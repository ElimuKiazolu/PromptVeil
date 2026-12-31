"""Runs the benchmark's Kaggle kernel through the Kaggle API (P13).

    ../../ml/train/.venv/Scripts/python -I push.py kernel     # push and start (private, CPU, internet)
    ../../ml/train/.venv/Scripts/python -I push.py status
    ../../ml/train/.venv/Scripts/python -I push.py output     # download to out/kaggle/

`kernel` fills kaggle/kernel.py's COMMIT with this checkout's HEAD (it
must already be on the public repository: the kernel clones it) and
EXPECTED with the SHA-256 of out/inputs/ (build_inputs.py first). Nothing
is uploaded but the kernel's code: the kernel rebuilds the inputs and
stops unless they match byte for byte.

Credentials: the Kaggle API reads KAGGLE_API_TOKEN (or ~/.kaggle/
kaggle.json); this script never prints, logs or writes them. The account
name comes from the API at run time.
"""
from __future__ import annotations

import argparse
import json
import os
import shutil
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
KERNEL_SLUG = "promptveil-detection-benchmark"
STAGE = HERE / "out" / "kaggle-stage"
INPUT_FILES = ("eval.jsonl", "probe.jsonl", "conll.jsonl", "crypto.jsonl")


def api():
    if not os.environ.get("KAGGLE_API_TOKEN") and sys.platform == "win32":
        # A user environment variable set after this shell started.
        import winreg

        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, "Environment") as key:
            try:
                os.environ["KAGGLE_API_TOKEN"] = winreg.QueryValueEx(key, "KAGGLE_API_TOKEN")[0]
            except FileNotFoundError:
                pass
    from kaggle.api.kaggle_api_extended import KaggleApi

    client = KaggleApi()
    client.authenticate()
    return client


def user(client) -> str:
    name = client.config_values.get("username")
    if not name:
        raise RuntimeError("the Kaggle API gave no account name")
    return name


def head_commit() -> str:
    commit = subprocess.run(["git", "rev-parse", "HEAD"], cwd=ROOT, capture_output=True, text=True, check=True).stdout.strip()
    remote = subprocess.run(["git", "branch", "-r", "--contains", commit], cwd=ROOT, capture_output=True, text=True, check=True).stdout
    if "origin/" not in remote:
        raise RuntimeError(f"{commit} is not on the public repository yet (push first)")
    return commit


def stage_kernel(owner: str) -> Path:
    summary = json.loads((HERE / "out" / "inputs" / "inputs.json").read_text(encoding="utf-8"))
    expected = {name: summary["files"][name]["sha256"] for name in INPUT_FILES}
    folder = STAGE
    if folder.exists():
        shutil.rmtree(folder)
    folder.mkdir(parents=True)
    script = (HERE / "kaggle" / "kernel.py").read_text(encoding="utf-8")
    script = script.replace('"__COMMIT__"', json.dumps(head_commit()))
    script = script.replace('"""__EXPECTED__"""', repr(json.dumps(expected, sort_keys=True)))
    (folder / "kernel.py").write_text(script, encoding="utf-8", newline="\n")
    metadata = {
        "id": f"{owner}/{KERNEL_SLUG}",
        "title": KERNEL_SLUG,
        "code_file": "kernel.py",
        "language": "python",
        "kernel_type": "script",
        "is_private": True,
        "enable_gpu": False,
        "enable_internet": True,
        "dataset_sources": [],
        "competition_sources": [],
        "kernel_sources": [],
    }
    (folder / "kernel-metadata.json").write_text(json.dumps(metadata, indent=2) + "\n", encoding="utf-8")
    return folder


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("action", choices=("kernel", "status", "output"))
    args = parser.parse_args(argv)
    client = api()
    owner = user(client)
    if args.action == "kernel":
        result = client.kernels_push(str(stage_kernel(owner)))
        error = getattr(result, "error", None)
        if error:
            print(f"push failed: {error}", file=sys.stderr)
            return 1
        print(f"kernel pushed, version {getattr(result, 'version_number', '?')}")
    elif args.action == "status":
        status = client.kernels_status(f"{owner}/{KERNEL_SLUG}")
        print(f"status: {getattr(status, 'status', status)}")
        message = getattr(status, "failure_message", None)
        if message:
            print(f"failure: {message}")
    else:
        out = HERE / "out" / "kaggle"
        if out.exists():
            shutil.rmtree(out)
        out.mkdir(parents=True)
        client.kernels_output(f"{owner}/{KERNEL_SLUG}", str(out), force=True, quiet=False)
        print(f"outputs in {out}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
