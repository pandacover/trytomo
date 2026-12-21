"""Persistent CPU-only whisper.cpp 1.9.6 (build b5907) for Windows x64 AVX2."""

import ctypes as c
from pathlib import Path
from weakref import finalize

import numpy as np

# C ABI from https://github.com/ggml-org/whisper.cpp/blob/b5907/include/whisper.h
# These two structs are passed by value. Keep the native defaults except where
# explicitly assigned below, including the full-size encoder audio context.
I, F, B, S, P, Z = c.c_int, c.c_float, c.c_bool, c.c_char_p, c.c_void_p, c.c_size_t


def fields(kind, names):
    return [(name, kind) for name in names.split()]


class ContextParams(c.Structure):
    _fields_ = [
        ("use_gpu", B), ("flash_attn", B), ("gpu_device", I),
        ("dtw_token_timestamps", B), ("dtw_aheads_preset", I), ("dtw_n_top", I),
        ("n_heads", Z), ("heads", P), ("dtw_mem_size", Z),
    ]


class FullParams(c.Structure):
    _fields_ = [
        *fields(I, "strategy n_threads n_max_text_ctx offset_ms duration_ms"),
        *fields(B, "translate no_context no_timestamps single_segment print_special "
                   "print_progress print_realtime print_timestamps token_timestamps"),
        ("thold_pt", F), ("thold_ptsum", F), ("max_len", I), ("split_on_word", B),
        ("max_tokens", I), ("debug_mode", B), ("audio_ctx", I), ("tdrz_enable", B),
        ("suppress_regex", S), ("initial_prompt", S), ("carry_initial_prompt", B),
        ("prompt_tokens", P), ("prompt_n_tokens", I), ("language", S),
        *fields(B, "detect_language suppress_blank suppress_nst"),
        *fields(F, "temperature max_initial_ts length_penalty temperature_inc "
                   "entropy_thold logprob_thold no_speech_thold"),
        ("best_of", I), ("beam_size", I), ("patience", F),
        ("callbacks_and_user_data", P * 10),
        ("grammar_rules", P), ("n_grammar_rules", Z), ("i_start_rule", Z),
        ("grammar_penalty", F), ("vad", B), ("vad_model_path", S),
        ("vad_threshold", F), ("min_speech_duration_ms", I), ("min_silence_duration_ms", I),
        ("max_speech_duration_s", F), ("speech_pad_ms", I), ("samples_overlap", F),
    ]


def bind(fn, restype, *args):
    fn.restype, fn.argtypes = restype, args
    return fn


class Model:
    def __init__(self, directory: Path, hints: list[str]):
        root = directory.resolve()
        ggml = c.CDLL(str(root / "ggml.dll"))
        load = bind(ggml.ggml_backend_load, P, S)
        if not load(str(root / "ggml-cpu-haswell.dll").encode()):
            raise RuntimeError("AVX2 backend failed to load")
        w = c.CDLL(str(root / "whisper.dll"))
        if bind(w.whisper_version, S)() != b"1.9.6":
            raise RuntimeError("Expected whisper.cpp b5907 (1.9.6)")
        ctx = bind(w.whisper_context_default_params, ContextParams)()
        ctx.use_gpu = False
        init = bind(w.whisper_init_from_file_with_params, P, S, ContextParams)
        self.context = init(str(root / "ggml-base.en-q5_1.bin").encode(), ctx)
        if not self.context:
            raise RuntimeError("Could not load Whisper Base English Q5_1")
        self.close = finalize(self, bind(w.whisper_free, None, P), self.context)
        p = bind(w.whisper_full_default_params, FullParams, I)(0)  # greedy
        p.n_threads = 2
        p.best_of = 1
        p.temperature = p.temperature_inc = 0
        p.no_context = p.no_timestamps = True
        p.print_progress = p.print_timestamps = False
        p.language = b"en"
        p.initial_prompt = ", ".join(hints).encode() if hints else None
        self.params = p
        self.full = bind(w.whisper_full, I, P, FullParams, P, I)
        self.count = bind(w.whisper_full_n_segments, I, P)
        self.text = bind(w.whisper_full_get_segment_text, S, P, I)

    def transcribe(self, audio: np.ndarray) -> str:
        audio = np.ascontiguousarray(audio, dtype=np.float32)
        if self.params.audio_ctx and len(audio) > self.params.audio_ctx * 320:
            raise ValueError("Segment exceeds the configured Whisper encoder window")
        rc = self.full(self.context, self.params, audio.ctypes.data, audio.size)
        if rc:
            raise RuntimeError(f"whisper_full failed with code {rc}")
        return "".join(self.text(self.context, i).decode()
                       for i in range(self.count(self.context))).strip()
