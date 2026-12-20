"""Explicit, repeatable model setup. The recognition process never downloads files."""

import hashlib
import shutil
import subprocess
import sys
import venv
from pathlib import Path
from tempfile import NamedTemporaryFile
from urllib.request import urlopen

MOONSHINE = (
    "https://huggingface.co/csukuangfj/sherpa-onnx-moonshine-tiny-en-int8/"
    "resolve/bf2b762c076d8ea61e2af0b3851c9564fb77552e/"
)
FILES = {
    "preprocess.onnx": (MOONSHINE + "preprocess.onnx",
                        "f33addce61a143460fe753b5ee5b7db255e5140b5b779c065b94f6c83ff0bf4e"),
    "encode.int8.onnx": (MOONSHINE + "encode.int8.onnx",
                         "8774dfba578de027ec6595c2c654a0836434489bc963a0db124a7f181f571acb"),
    "uncached_decode.int8.onnx": (MOONSHINE + "uncached_decode.int8.onnx",
                                  "216737000dd5881a17aa043f6bbd286add33e4c3b0ae257153e2ec15438bdc41"),
    "cached_decode.int8.onnx": (MOONSHINE + "cached_decode.int8.onnx",
                                "2aff28bba6a03d8dcf5c9feac45462629bae37317442299f28115ad09da773f6"),
    "tokenizer.json": (
        "https://huggingface.co/moonshine-ai/moonshine-tiny/resolve/"
        "390624ed33d594443aa4aa221f5b9f283b545b5a/tokenizer.json",
        "6579793438bc4fbafffacf699169ff53e3769c5a0a0f5e71cdee8853e8130deb",
    ),
    "silero.onnx": (
        "https://raw.githubusercontent.com/snakers4/silero-vad/"
        "446da2ad95fc90d67a3b12e12ea3f5410b9b3ec4/src/silero_vad/data/silero_vad.onnx",
        "f6f4407b41e05e277e7f5cfd9b9ae957b1dfe763c6076a934734c0b448e09b31",
    ),
}


def digest(path):
    with path.open("rb") as file:
        return hashlib.file_digest(file, "sha256").hexdigest()


def install(directory):
    directory.mkdir(parents=True, exist_ok=True)
    for name, (url, expected) in FILES.items():
        path = directory / name
        if path.is_file() and digest(path) == expected:
            continue
        print(f"Downloading {name}", flush=True)
        with NamedTemporaryFile(dir=directory, delete=False) as file:
            temp = Path(file.name)
        try:
            with urlopen(url, timeout=60) as response, temp.open("wb") as file:
                shutil.copyfileobj(response, file)
            if digest(temp) != expected:
                raise ValueError(f"SHA-256 mismatch for {name}")
            temp.replace(path)
        finally:
            temp.unlink(missing_ok=True)


def setup():
    if sys.version_info < (3, 11):
        sys.exit("Use Python 3.12 or 3.13 x64 for Moonshine setup.")
    here = Path(__file__).resolve().parent
    if len(sys.argv) != 1:
        sys.exit("Run setup.py without arguments to install Moonshine for this user.")
    root = Path.home() / ".tomo" / "moonshine"
    directory = root / "models"
    env = root / "venv"
    venv.create(env, with_pip=True, symlinks=sys.platform != "win32")
    python = env / ("Scripts/python.exe" if sys.platform == "win32" else "bin/python")
    subprocess.run([
        python, "-I", "-m", "pip", "install", "--only-binary=:all:",
        "-r", here / "requirements.txt",
    ], check=True)
    install(directory)
    print("Testing Moonshine without microphone access...", flush=True)
    subprocess.run(
        [python, "-I", "-u", "-X", "utf8", here / "worker.py", directory],
        input=b'{"continuous":false,"keyterms":[]}\n', stdout=subprocess.DEVNULL, check=True,
    )
    print(f"Moonshine Tiny is ready in {root}. Launch with --voice-backend moonshine.")


if __name__ == "__main__":
    setup()
