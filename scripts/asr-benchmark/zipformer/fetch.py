"""Stage the Windows x64 CPU model and bindings from WSL x64 CPython 3.13."""

import argparse
import hashlib
from io import BytesIO
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
from urllib.request import urlopen
from zipfile import ZipFile


# Hugging Face LFS hashes at this revision. tokens.txt also matched Git blob
# b4d1bf82e68de1354f2a3f5fd51094d61d65c77c.
MODEL = (
    "https://huggingface.co/csukuangfj/sherpa-onnx-streaming-zipformer-en-2023-06-26/"
    "resolve/672fbf1b30579d6585301139bb363f42a0ad4a24/"
)
SUFFIX = "-epoch-99-avg-1-chunk-16-left-128.int8.onnx"
FILES = {
    "encoder" + SUFFIX: "563fde436d16cf7607cf408cd6b30909819d03162652ef389c2450ced3f45ac1",
    "decoder" + SUFFIX: "98da299f471e38bb4e1a8df579b8cc9122d6039576a77e357b3c60f17dd83b02",
    "joiner" + SUFFIX: "d944208d660d67c8d72cd2acaeac971fa5ceb8c80e76c1968148846fedd6e297",
    "tokens.txt": "49e3c2646595fd907228b3c6787069658f67b17377c60aeb8619c4551b2316fb",
    "bpe.model": "c53433de083c4a6ad12d034550ef22de68cec62c4f58932a7b6b8b2f1e743fa5",
}

# SHA-256 from PyPI release metadata. No packages are installed.
PYPI = "https://files.pythonhosted.org/packages/"
WHEELS = {
    "2a/75/c07ceae87b318f2dd462fb43914a4311ec2b050897a3708b603a390b724e/"
    "sherpa_onnx-2.0.4-cp313-cp313-win_amd64.whl":
        "b2ebde323122c5fc999fc12c86c928366345821b919055b6b46e5d172fea17c8",
    "17/1c/c257f40d17c228c627961f7d65fbb2aa4397c7393cb6779b99eeb32f9947/"
    "sherpa_onnx_core-2.0.4-py3-none-win_amd64.whl":
        "c4ae7a06bedc35b52f1278c2dbddd5d33758ae0573a11357bcf87577c8502574",
}
SPM = (
    PYPI + "96/df/0cfe748ace5485be740fed9476dee7877f109da32ed0d280312c94ec259f/"
    "sentencepiece-0.2.1-cp313-cp313-manylinux_2_27_x86_64.manylinux_2_28_x86_64.whl"
)
SPM_HASH = "c7f0fd2f2693309e6628aeeb2e2faf6edd221134dfccac3308ca0de01f8dab47"
VOCAB_HASH = "f191a4935f668fa8cd8e607bcd378404f948321cd3134a5ea13d324ba921673d"


def checked(data, digest, name):
    if hashlib.sha256(data).hexdigest() != digest:
        raise ValueError(f"SHA-256 mismatch for {name}")
    return data


def download(url, digest):
    with urlopen(url, timeout=120) as src:
        return checked(src.read(), digest, url)


def stage(path, data):
    if path.exists():
        if path.read_bytes() != data:
            raise ValueError(f"Unexpected existing content in {path}")
    else:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)


def export_vocab(directory):
    # Same format as sherpa-onnx v2.0.4 scripts/export_bpe_vocab.py.
    with TemporaryDirectory() as tmp:
        with ZipFile(BytesIO(download(SPM, SPM_HASH))) as wheel:
            wheel.extractall(tmp)
        sys.path.insert(0, tmp)
        import sentencepiece

        model = sentencepiece.SentencePieceProcessor(model_file=str(directory / "bpe.model"))
        vocab = "".join(f"{model.id_to_piece(i)}\t{model.get_score(i)}\n"
                        for i in range(model.get_piece_size()))
        stage(directory / "bpe.vocab", checked(vocab.encode(), VOCAB_HASH, "bpe.vocab"))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("root", type=Path)
    directory = parser.parse_args().root / "zipformer"
    if sys.platform != "linux" or sys.version_info[:2] != (3, 13):
        parser.error("Run the fetcher with WSL x64 CPython 3.13")
    for name, digest in FILES.items():
        path = directory / name
        if path.exists():
            checked(path.read_bytes(), digest, name)
        else:
            stage(path, download(MODEL + name, digest))
    export_vocab(directory)
    for filename, digest in WHEELS.items():
        with ZipFile(BytesIO(download(PYPI + filename, digest))) as wheel:
            for name in wheel.namelist():
                if name.startswith("sherpa_onnx/") and name.endswith((".py", ".pyd", "onnxruntime.dll")):
                    stage(directory / name, wheel.read(name))


if __name__ == "__main__":
    main()
