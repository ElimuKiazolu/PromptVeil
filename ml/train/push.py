"""Runs the training kernel on Kaggle through its API (no notebook clicks).

    .venv/Scripts/python -I push.py dataset         # create or version the private dataset
    .venv/Scripts/python -I push.py kernel [--only a,b] [--epochs N]
    .venv/Scripts/python -I push.py status
    .venv/Scripts/python -I push.py output          # download the outputs to out/kaggle-output/

The dataset (private) holds only eval/dataset/out/train.jsonl,
validation.jsonl and the pruned vocabulary (out/base/mdistilbert-pruned/
vocab.txt and tokenizer.json); the evaluation split never leaves this
machine. The kernel (private, GPU, internet for the pinned base models and
CoNLL-2003) is kaggle/train.py.

Credentials: the Kaggle API reads KAGGLE_API_TOKEN (or ~/.kaggle/
kaggle.json); this script never prints, logs or writes them. The account
name comes from the API at run time.
"""

from __future__ import annotations

import argparse
import json
import os
import shutil
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
DATA = ROOT / "eval" / "dataset" / "out"
DATASET_SLUG = "promptveil-ner-train"
KERNEL_SLUG = "promptveil-ner-train-run"
STAGE = HERE / "out" / "kaggle"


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


def stage_dataset(owner: str) -> Path:
    folder = STAGE / "dataset"
    if folder.exists():
        shutil.rmtree(folder)
    (folder / "mdistilbert-pruned").mkdir(parents=True)
    for name in ("train.jsonl", "validation.jsonl"):
        shutil.copyfile(DATA / name, folder / name)
    pruned = HERE / "out" / "base" / "mdistilbert-pruned"
    for name in ("vocab.txt", "tokenizer.json", "prune.json"):
        shutil.copyfile(pruned / name, folder / "mdistilbert-pruned" / name)
    if (folder / "eval.jsonl").exists():
        raise RuntimeError("the evaluation split must not be uploaded")
    metadata = {
        "title": "PromptVeil NER training data",
        "id": f"{owner}/{DATASET_SLUG}",
        "licenses": [{"name": "other"}],
        "subtitle": "Generated fictional prompts (training and validation splits)",
    }
    (folder / "dataset-metadata.json").write_text(json.dumps(metadata, indent=2) + "\n", encoding="utf-8")
    return folder


def stage_kernel(owner: str, only: str | None, epochs: int | None) -> Path:
    folder = STAGE / "kernel"
    if folder.exists():
        shutil.rmtree(folder)
    folder.mkdir(parents=True)
    script = (HERE / "kaggle" / "train.py").read_text(encoding="utf-8")
    # Script kernels take no arguments: the run's choices go in as defaults.
    if only is not None:
        script = script.replace('parser.add_argument("--only", default=",".join(CANDIDATES))', f'parser.add_argument("--only", default={only!r})')
    if epochs is not None:
        script = script.replace('parser.add_argument("--epochs", type=int, default=3)', f'parser.add_argument("--epochs", type=int, default={epochs})')
    (folder / "train.py").write_text(script, encoding="utf-8", newline="\n")
    metadata = {
        "id": f"{owner}/{KERNEL_SLUG}",
        "title": "promptveil-ner-train-run",
        "code_file": "train.py",
        "language": "python",
        "kernel_type": "script",
        "is_private": True,
        "enable_gpu": True,
        "enable_internet": True,
        "dataset_sources": [f"{owner}/{DATASET_SLUG}"],
        "competition_sources": [],
        "kernel_sources": [],
    }
    (folder / "kernel-metadata.json").write_text(json.dumps(metadata, indent=2) + "\n", encoding="utf-8")
    return folder


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("action", choices=("dataset", "kernel", "status", "output"))
    parser.add_argument("--only")
    parser.add_argument("--epochs", type=int)
    args = parser.parse_args(argv)
    client = api()
    owner = user(client)
    if args.action == "dataset":
        folder = stage_dataset(owner)
        existing = [d for d in client.dataset_list(mine=True) if str(getattr(d, "ref", "")).endswith(f"/{DATASET_SLUG}")]
        if existing:
            client.dataset_create_version(str(folder), version_notes="regenerated", dir_mode="zip", quiet=False)
        else:
            client.dataset_create_new(str(folder), public=False, dir_mode="zip", quiet=False)
        print("dataset uploaded (private)")
    elif args.action == "kernel":
        folder = stage_kernel(owner, args.only, args.epochs)
        result = client.kernels_push(str(folder))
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
        out = HERE / "out" / "kaggle-output"
        out.mkdir(parents=True, exist_ok=True)
        client.kernels_output(f"{owner}/{KERNEL_SLUG}", str(out), force=True, quiet=False)
        print(f"outputs in {out}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
