"""Stage Moonshine Base English in a benchmark directory. Requires Python 3.11+."""

import argparse
import hashlib
import shutil
from pathlib import Path
from tempfile import NamedTemporaryFile
from urllib.request import urlopen

SOURCE = (
    "https://huggingface.co/csukuangfj/sherpa-onnx-moonshine-base-en-int8/"
    "resolve/052b0798ad1bf046a140fdd4efcd9426530fa3f5/"
)
# SHA-256 from the Git LFS pointers at SOURCE.
BASE = {
    "preprocess.onnx": "ffa630d395c5ccf76f5d4954be5b882df76aaf6491519ec01fd82ea7a3819fb2",
    "encode.int8.onnx": "7e38770f776f2e5583a53b052936005df2ba5c833d7e09c2a5fd796b94bf73e2",
    "uncached_decode.int8.onnx": "c01f4b35093bcac20d352d23a75a539e772964579f9d024a90e5e6f09cae9987",
    "cached_decode.int8.onnx": "2db74e51cedf64a8b1be3c8192e0bb5e4923af0e90bd9e87f8e8771873f8ea03",
}
# Reuse Tomo's pinned files. The tokenizer also matches moonshine-ai/moonshine-base
# at 7a73d8d55ac0ba2ef3ae761593f6784b51f96dcf (Git blob 62eefa35d34fc93b41abdd355b6ed96823fed265).
SHARED = {
    "tokenizer.json": "6579793438bc4fbafffacf699169ff53e3769c5a0a0f5e71cdee8853e8130deb",
    "silero.onnx": "f6f4407b41e05e277e7f5cfd9b9ae957b1dfe763c6076a934734c0b448e09b31",
}


def verify(path, expected):
    with path.open("rb") as file:
        if hashlib.file_digest(file, "sha256").hexdigest() != expected:
            raise ValueError(f"SHA-256 mismatch for {path}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("benchmark_root", type=Path)
    parser.add_argument("tiny_models", type=Path)
    args = parser.parse_args()
    dest = args.benchmark_root / "base"
    dest.mkdir(exist_ok=True, parents=True)
    for name, expected in (SHARED | BASE).items():
        path = dest / name
        if path.exists():
            verify(path, expected)
            continue
        with NamedTemporaryFile(dir=dest, delete=False) as file:
            temp = Path(file.name)
        try:
            source = ((args.tiny_models / name).open("rb") if name in SHARED
                      else urlopen(SOURCE + name, timeout=120))
            with source, temp.open("wb") as output:
                shutil.copyfileobj(source, output)
            verify(temp, expected)
            temp.replace(path)
        finally:
            temp.unlink(missing_ok=True)


if __name__ == "__main__":
    main()
