"""Stage the Windows x64 CPU build and Base English Q5_1 in a benchmark directory."""

import argparse
import hashlib
from io import BytesIO
from pathlib import Path
from urllib.request import Request, urlopen
from zipfile import ZipFile

# Model SHA-256 from the Git LFS pointer at this revision.
MODEL = "ggml-base.en-q5_1.bin"
MODEL_URL = ("https://huggingface.co/ggerganov/whisper.cpp/resolve/"
             "5359861c739e955e79d9a303bcbc70fb988958b1/" + MODEL)
MODEL_HASH = "4baf70dd0d7c4247ba2b81fafd9c01005ac77c2f9ef064e00dcf195d0e2fdd2f"

# https://github.com/ggml-org/whisper.cpp/releases/download/b5907/whisper-bin-x64.zip
# Archive SHA-256 from the GitHub release API. DLL hashes measured after verification.
CPU_URL = "https://api.github.com/repos/ggml-org/whisper.cpp/releases/assets/772393177"
CPU_HASH = "ecca07b277d943e9b9f4712856a144b857271a6b333104e511e1988e80db582b"
DLLS = {
    "ggml-base.dll": "8d39c07aa87336605b9f635a620dca54717a05ee469a0a8360a98548c13f79f0",
    "ggml.dll": "854b3c776bf7b5dfe12dc64206a81fece241582d49adff87346b934e1f006361",
    "ggml-cpu-haswell.dll": "4f73242546d21ac9d969d7f0b65b59425b6735f200a282217e4bcdb1241b7412",
    "whisper.dll": "9b97c86cc0980bf630c673916b2ab7a3f8f591bc8ed59361210d21d111b61e79",
}


def checked(name, data, expected):
    if hashlib.sha256(data).hexdigest() != expected:
        raise ValueError(f"SHA-256 mismatch for {name}")
    return data


def download(url, expected):
    request = Request(url, headers={"Accept": "application/octet-stream"})
    with urlopen(request, timeout=120) as source:
        return checked(url, source.read(), expected)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("benchmark_root", type=Path)
    dest = parser.parse_args().benchmark_root / "whisper"
    dest.mkdir(exist_ok=True, parents=True)
    for name, expected in {MODEL: MODEL_HASH, **DLLS}.items():
        path = dest / name
        if path.exists():
            checked(name, path.read_bytes(), expected)
    if not (dest / MODEL).exists():
        (dest / MODEL).write_bytes(download(MODEL_URL, MODEL_HASH))
    if any(not (dest / name).exists() for name in DLLS):
        with ZipFile(BytesIO(download(CPU_URL, CPU_HASH))) as archive:
            for name, expected in DLLS.items():
                data = checked(name, archive.read("Release/" + name), expected)
                (dest / name).write_bytes(data)


if __name__ == "__main__":
    main()
