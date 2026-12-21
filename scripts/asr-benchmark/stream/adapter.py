"""Headless Moonshine Voice 0.1.6 streaming with external speech boundaries."""

import os
import sys
from pathlib import Path

import numpy as np


class Model:
    def __init__(self, directory: Path, hints: list[str]):
        # Native Windows builds support single thread or the performance-core count.
        os.environ["MOONSHINE_ORT_SINGLE_THREAD"] = "1"
        sys.path.insert(0, str(directory))
        from moonshine_voice.transcriber import ModelArch, Stream, Transcriber

        # Keep the earlier Small Streaming comparison in its original final-only mode.
        tiny = directory.name == "tinystream"
        self.partial = ""
        self.engine = Transcriber(
            directory / "models",
            ModelArch.TINY_STREAMING if tiny else ModelArch.SMALL_STREAMING,
            options={
                "vad_threshold": 0,
                "return_audio_data": "false",
                "decode_incomplete_lines": "true" if tiny else "false",
            },
        )
        if hints:
            self.engine.set_keyterms(hints)
        # Drive the native update explicitly so stop always has samples to flush.
        # With no pending samples the SDK just marks the cached line complete.
        self.stream = Stream(self.engine, update_interval=float("inf"))
        self.stream.start()
        self.pending = 0

    def feed(self, audio: np.ndarray) -> None:
        if not len(audio):
            return
        if self.pending >= 8000:  # the native 0.5 s update interval at 16 kHz
            result = self.stream.update_transcription()
            self.partial = " ".join(line.text for line in result.lines).strip()
            self.pending = 0
        self.stream.add_audio(audio.tolist(), 16000)
        self.pending += len(audio)

    def finish(self) -> str:
        result = self.stream.stop()
        if result is None or any(not line.is_complete for line in result.lines):
            raise RuntimeError("Moonshine failed to finalize the stream")
        self.stream.start()
        self.pending = 0
        self.partial = ""
        return " ".join(line.text for line in result.lines).strip()
