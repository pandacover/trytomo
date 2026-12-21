"""CPU streaming recognition with the English 2023-06-26 Zipformer transducer."""

from pathlib import Path
import sys

import numpy as np


class Model:
    def __init__(self, directory: Path, hints: list[str], *, flush=False):
        sys.path.insert(0, str(directory))
        import sherpa_onnx

        suffix = "-epoch-99-avg-1-chunk-16-left-128.int8.onnx"
        self.recognizer = sherpa_onnx.OnlineRecognizer.from_transducer(
            tokens=str(directory / "tokens.txt"),
            encoder=str(directory / ("encoder" + suffix)),
            decoder=str(directory / ("decoder" + suffix)),
            joiner=str(directory / ("joiner" + suffix)),
            num_threads=1,
            provider="cpu",
            enable_endpoint_detection=False,
            decoding_method="modified_beam_search",
            max_active_paths=4,
            modeling_unit="bpe",
            bpe_vocab=str(directory / "bpe.vocab"),
            hotwords_score=1.5,
        )
        # The native stream API uses "/" between phrases. This model is uppercase.
        self.hotwords = "/".join(hints).upper() or None
        self.flush = flush
        self._start()

    def _start(self):
        self.stream = self.recognizer.create_stream(self.hotwords)
        self.partial = ""

    def _drain(self):
        while self.recognizer.is_ready(self.stream):
            self.recognizer.decode_stream(self.stream)
            self.partial = self.recognizer.get_result(self.stream).strip()

    def feed(self, audio: np.ndarray) -> None:
        self.stream.accept_waveform(16000, audio)
        self._drain()

    def finish(self) -> str:
        # Match sherpa-onnx v2.0.4 python-api-examples/online-decode-files.py.
        # Feed zeros immediately to expose any incomplete final chunk.
        if self.flush:
            self.stream.accept_waveform(16000, np.zeros(10560, np.float32))
        self.stream.input_finished()
        self._drain()
        final = self.partial
        self._start()
        return final
