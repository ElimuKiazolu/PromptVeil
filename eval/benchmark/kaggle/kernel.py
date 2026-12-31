"""The benchmark's Kaggle kernel (P13): Presidio, LLM Guard and PromptVeil
on one CPU machine, on inputs rebuilt here byte for byte.

Pushed by ../push.py, which fills in COMMIT (the repository commit to run)
and EXPECTED (the SHA-256 of each input file as built on the owner's
machine). Steps:

1. clone the public repository at COMMIT;
2. rebuild the inputs: eval/dataset/generate.py (Python 3.14.10, its pinned
   packages), the CoNLL-2003 shared task archive (pinned SHA-256) and
   build_inputs.py; stop unless every file's SHA-256 equals EXPECTED;
3. Presidio (its own environment) and LLM Guard (its own environment,
   CPU-only PyTorch), each pinned, default settings;
4. PromptVeil: Node.js (pinned, checked against the release's SHASUMS),
   `npm ci`, the shipped NER model from the GitHub release (checked against
   extension/scripts/models.json), scripts/benchmark-promptveil.ts;
5. writes /kaggle/working/predictions/<tool>/ (span offsets and timings,
   no prompt text), environment.json (packages, model hashes, CPU).

No prompt text is written to the outputs.
"""
from __future__ import annotations

import hashlib
import json
import os
import platform
import shutil
import subprocess
import sys
import time
import urllib.request
from pathlib import Path

COMMIT = "__COMMIT__"
EXPECTED: dict[str, str] = json.loads("""__EXPECTED__""")
REPO = "https://github.com/ElimuKiazolu/PromptVeil.git"
CONLL_URL = "https://data.deepai.org/conll2003.zip"
CONLL_SHA256 = "96a104d174ddae7558bab603f19382c5fe02ff1da5c077a7f3ce2ced1578a2c3"
NODE_VERSION = "24.22.3"
UV_VERSION = "0.14.0"
GEN_PYTHON = "3.14.10"
PRESIDIO_PYTHON = "3.12"
LLMGUARD_PYTHON = "3.11"
PRESIDIO_PACKAGES = [
    "presidio-analyzer==2.2.366",
    "spacy==3.8.21",
    "https://github.com/explosion/spacy-models/releases/download/en_core_web_lg-3.8.0/en_core_web_lg-3.8.0-py3-none-any.whl",
]
LLMGUARD_TORCH = "torch==2.0.1"
LLMGUARD_PACKAGES = ["llm-guard==0.3.10"]
# LLM Guard 0.3.10 (14 Mar 2024) pins torch 2.0.1 but leaves most of its
# dependencies open; resolved as of its release, as its users installed it.
LLMGUARD_RESOLVED_AS_OF = "2024-03-15T00:00:00Z"

WORK = Path("/kaggle/working")
TMP = Path("/tmp/pv")
SRC = TMP / "repo"
INPUTS = TMP / "inputs"
PRED = WORK / "predictions"
LOG = WORK / "log.txt"


def log(message: str) -> None:
    line = f"[{time.strftime('%H:%M:%S')}] {message}"
    print(line, flush=True)
    with LOG.open("a", encoding="utf-8") as f:
        f.write(line + "\n")


def run(args: list[str], cwd: Path | None = None, env: dict | None = None) -> str:
    log("$ " + " ".join(str(a) for a in args))
    result = subprocess.run([str(a) for a in args], cwd=cwd, env=env, capture_output=True, text=True)
    tail = (result.stdout + result.stderr)[-4000:]
    if result.returncode != 0:
        log(tail)
        raise RuntimeError(f"command failed ({result.returncode}): {args[0]}")
    return result.stdout


def fetch(url: str, target: Path) -> bytes:
    request = urllib.request.Request(url, headers={"User-Agent": "benchmark-fetch"})
    with urllib.request.urlopen(request, timeout=300) as response:
        data = response.read()
    target.write_bytes(data)
    return data


def sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def venv(uv: Path, python: str, name: str) -> Path:
    folder = TMP / name
    # With pip: LLM Guard installs its spaCy model with pip on first use.
    run([uv, "venv", "--seed", "--python", python, folder])
    return folder / "bin" / "python"


def freeze(uv: Path, python: Path) -> list[str]:
    return run([uv, "pip", "freeze", "--python", python]).splitlines()


def hub_models() -> list[dict]:
    """Every Hugging Face model the tools downloaded: repo, revision, file hashes."""
    hub = Path(os.environ.get("HF_HOME", Path.home() / ".cache" / "huggingface")) / "hub"
    out = []
    for repo in sorted(hub.glob("models--*")):
        for snapshot in sorted((repo / "snapshots").glob("*")):
            files = {}
            for path in sorted(snapshot.rglob("*")):
                if path.is_file():
                    files[str(path.relative_to(snapshot))] = sha256(path.resolve().read_bytes())
            out.append({"repo": repo.name[len("models--") :].replace("--", "/"), "revision": snapshot.name, "files": files})
    return out


def cpu() -> dict:
    model = ""
    for line in Path("/proc/cpuinfo").read_text().splitlines():
        if line.startswith("model name"):
            model = line.split(":", 1)[1].strip()
            break
    return {"model": model, "threads": os.cpu_count(), "memoryGb": round(os.sysconf("SC_PAGE_SIZE") * os.sysconf("SC_PHYS_PAGES") / 2**30), "platform": platform.platform()}


def main() -> int:
    WORK.mkdir(parents=True, exist_ok=True)
    TMP.mkdir(parents=True, exist_ok=True)
    PRED.mkdir(parents=True, exist_ok=True)
    environment: dict = {"commit": COMMIT, "cpu": cpu()}

    run(["git", "clone", "--quiet", REPO, SRC])
    run(["git", "checkout", "--quiet", COMMIT], cwd=SRC)
    run([sys.executable, "-m", "pip", "install", "--quiet", f"uv=={UV_VERSION}"])
    uv = Path(shutil.which("uv") or "uv")

    # Inputs, rebuilt and checked.
    gen = venv(uv, GEN_PYTHON, "gen")
    run([uv, "pip", "install", "--python", gen, "--only-binary=:all:", "-r", SRC / "eval" / "dataset" / "requirements.txt"])
    data = TMP / "dataset"
    run([gen, "-X", "utf8", "generate.py", "--out", data, "--no-card"], cwd=SRC / "eval" / "dataset")
    archive = TMP / "conll2003.zip"
    if sha256(fetch(CONLL_URL, archive)) != CONLL_SHA256:
        raise RuntimeError("the CoNLL-2003 archive differs from the pinned one")
    run([gen, "-X", "utf8", "build_inputs.py", "--dataset", data, "--conll", archive, "--out", INPUTS], cwd=SRC / "eval" / "benchmark")
    built = {name: sha256((INPUTS / name).read_bytes()) for name in EXPECTED}
    environment["inputs"] = built
    if built != EXPECTED:
        (WORK / "environment.json").write_text(json.dumps(environment, indent=2) + "\n")
        raise RuntimeError(f"inputs differ from the owner's build: {built}")
    log("inputs match the local build byte for byte")

    # Presidio.
    presidio = venv(uv, PRESIDIO_PYTHON, "presidio")
    run([uv, "pip", "install", "--python", presidio, *PRESIDIO_PACKAGES])
    run([presidio, "-X", "utf8", "run_presidio.py", "--inputs", INPUTS, "--out", PRED], cwd=SRC / "eval" / "benchmark")
    environment["presidio"] = {"python": PRESIDIO_PYTHON, "packages": freeze(uv, presidio)}

    # LLM Guard (CPU-only PyTorch first, so the pinned torch is not a CUDA build).
    guard = venv(uv, LLMGUARD_PYTHON, "llmguard")
    run([uv, "pip", "install", "--python", guard, LLMGUARD_TORCH, "--index-url", "https://download.pytorch.org/whl/cpu"])
    run([uv, "pip", "install", "--python", guard, "--exclude-newer", LLMGUARD_RESOLVED_AS_OF, *LLMGUARD_PACKAGES])
    run([guard, "-X", "utf8", "run_llmguard.py", "--inputs", INPUTS, "--out", PRED], cwd=SRC / "eval" / "benchmark")
    environment["llmguard"] = {"python": LLMGUARD_PYTHON, "packages": freeze(uv, guard)}

    # PromptVeil, through the extension's code.
    name = f"node-v{NODE_VERSION}-linux-x64"
    tarball = TMP / f"{name}.tar.xz"
    sums = fetch(f"https://nodejs.org/dist/v{NODE_VERSION}/SHASUMS256.txt", TMP / "SHASUMS256.txt").decode()
    want = next(line.split()[0] for line in sums.splitlines() if line.endswith(f" {name}.tar.xz"))
    if sha256(fetch(f"https://nodejs.org/dist/v{NODE_VERSION}/{name}.tar.xz", tarball)) != want:
        raise RuntimeError("the Node.js archive differs from its SHASUMS256 entry")
    run(["tar", "-xJf", tarball, "-C", TMP])
    env = dict(os.environ, PATH=f"{TMP / name / 'bin'}:{os.environ['PATH']}")
    extension = SRC / "extension"
    run(["npm", "ci", "--no-audit", "--no-fund"], cwd=extension, env=env)
    run(["npm", "run", "models:fetch", "--", "--model", "promptveil-ner-p12-3"], cwd=extension, env=env)
    run(["node", "scripts/benchmark-promptveil.ts", "--inputs", INPUTS, "--out", PRED], cwd=extension, env=env)
    # Sensitivity runs: no home region; public names masked.
    run(["node", "scripts/benchmark-promptveil.ts", "--inputs", INPUTS, "--out", PRED, "--home", "none"], cwd=extension, env=env)
    run(["node", "scripts/benchmark-promptveil.ts", "--inputs", INPUTS, "--out", PRED, "--public", "mask"], cwd=extension, env=env)
    environment["promptveil"] = {"node": NODE_VERSION, "nodeSha256": want}

    environment["huggingface"] = hub_models()
    (WORK / "environment.json").write_text(json.dumps(environment, indent=2) + "\n")
    log("done")
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception as error:  # the log keeps the reason; the kernel fails
        log(f"failed: {error}")
        raise
