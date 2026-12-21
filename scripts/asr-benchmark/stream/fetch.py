"""Stage Moonshine Small or Tiny Streaming English v2 for Windows x64. Python 3.11+."""

import argparse
import hashlib
import shutil
from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.request import urlopen
from zipfile import ZipFile

# PyPI moonshine-voice 0.1.6, SHA-256 from release JSON.
WHEEL = (
    "https://files.pythonhosted.org/packages/7f/07/"
    "aafde753e2819bc5dca333b45a90f3dad475a41da2c97ddd60ccc6e37479/"
    "moonshine_voice-0.1.6-py3-none-win_amd64.whl"
)
WHEEL_SHA256 = "29a54f9249d41735db62b1f97272905cf114554f293c166f0f4f81655a4a2cfc"
BINDINGS = ("errors.py", "utils.py", "moonshine_api.py", "transcriber.py",
            "moonshine.dll", "onnxruntime.dll")

# SHA-256 computed after checking sizes and CRC32C from the wheel's native
# moonshine_get_stt_dependencies_string("en", {"model_arch": arch.value})
# for ModelArch.SMALL_STREAMING and ModelArch.TINY_STREAMING, respectively.
SMALL = {
    "adapter.ort": "100d4806a3ba19b739fa9ae5c952e4d5267983090eea4a085e08d3e0bfd6875b",
    "cross_kv.ort": "aa0ed033b7065ef744c36dce00228c708b43f2f2410e8ec782a960105c8595f7",
    "decoder_kv.ort": "e4fae3869851b861177b5e1619c77ec9262365b2747ec322298d11753e88b38d",
    "encoder.ort": "f61486dc7b017cee99196366dcc977a173f45f2f387b0b7977695d0f0565d234",
    "frontend.model.ort": "4a8d5ef7e99a5e3011dbf09ffac4176056587f2aec20f885d606b9f55fbed408",
    "frontend.weights.ort": "5379f3dfebe849c6cbacf84f0aa7441956f9572efe1720d44aa267e7dff93056",
    "streaming_config.json": "26f02b6afb22d60871a5efd85c3d38e569cc0ddb6c5eb6e93d3260152ae8a47a",
    "tokenizer.bin": "6884b35fd6377d4c4d32336a0bc152f36b64d1e45b6503683cdc238250a8472d",
}
TINY = {
    "adapter.ort": "c5f9f7cc98c27a965d8e200816f7e5c07b892712bb30cf07444bbde4ffd38199",
    "cross_kv.ort": "5f68900da4ea20f40fbe67bbec36399f0d47faedbd7198b29abd9dc5f472ef9f",
    "decoder_kv.ort": "6564f2c9a19de44195a53e336e07d05108f14babab57105d623bb68b79572d75",
    "encoder.ort": "617e403b2aae48f2474e0b148bf835deb9510bc8692efeabfe27203959a3256e",
    "frontend.model.ort": "5662679f0e5758646d8eade3bc4b5d9ebda875feb6e696c0cc5f1a08fea2219e",
    "frontend.weights.ort": "55c91d7efab9f7506d7d753131cba72145ff016be3447319fe414a31e13f25b4",
    "streaming_config.json": "74fe5ddebd63b17caf59e8a3b18c17547ff7bce1642050edbb1c3962674f8950",
    "tokenizer.bin": SMALL["tokenizer.bin"],
}


def fetch(url, target, expected):
    with TemporaryDirectory(dir=target.parent) as tmp:
        path = target if target.exists() else Path(tmp) / target.name
        if path != target:
            with urlopen(url, timeout=120) as source, path.open("wb") as output:
                shutil.copyfileobj(source, output)
        with path.open("rb") as file:
            if hashlib.file_digest(file, "sha256").hexdigest() != expected:
                raise ValueError(f"SHA-256 mismatch for {url}")
        if path != target:
            path.replace(target)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("benchmark_root", type=Path)
    parser.add_argument("--tiny", action="store_true", help="stage Tiny Streaming instead of Small")
    args = parser.parse_args()
    size, models = ("tiny", TINY) if args.tiny else ("small", SMALL)
    source = f"https://download.moonshine.ai/model/{size}-streaming-en/quantized_26_11_02/"
    dest = args.benchmark_root / ("tinystream" if args.tiny else "stream")
    (dest / "models").mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(dir=dest) as tmp:
        wheel = Path(tmp) / "moonshine.whl"
        fetch(WHEEL, wheel, WHEEL_SHA256)
        with ZipFile(wheel) as archive:
            # Import only the native binding and its local Python dependencies.
            # Leave out CLI, microphone, download utilities and example audio.
            for name in BINDINGS:
                archive.extract("moonshine_voice/" + name, dest)
    for name, expected in models.items():
        fetch(source + name, dest / "models" / name, expected)


if __name__ == "__main__":
    main()
