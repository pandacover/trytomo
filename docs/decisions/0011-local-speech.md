# ADR 0011 · Local English transcription for the pill

Accepted for opt-in evaluation · 2026-12-20 · [Architecture](../architecture.md)

[ADR 0013](0013-direct-launch.md) extends this decision with opt-in direct launch of indexed apps and a separate hands-free mode that permits an early launch during speech. The original behavior below applies without those options.

## Context

The user wants to try their own voice without sending microphone audio to a speech provider. The [pill](0007-floating-pill.md) already separates capture, recognition, review and submission. [Hands-free steering](0008-hands-free-steering.md) and [minimal mode](0009-minimal-desktop-steering.md) both consume committed turns. The choice of recognizer should leave task permissions and model behavior intact.

## Decision

Keep ElevenLabs Scribe as the default. Select [Moonshine Tiny](../../README.md#try-moonshine-tiny-locally) explicitly at launch. Voice still requires a separate grant, model authentication and OS microphone access. Check that the worker can load the models before offering the shortcut. Leave typing available on failure. Never try another provider or replay audio.

- An [explicit setup script](../../scripts/moonshine/setup.py) installs an isolated Python environment and hash-verified English int8 ONNX weights, tokenizer and Silero voice activity detector outside the checkout. The Python path lets us use the tested decoder and adjust vocabulary scores without shipping native dependencies to everyone.
- The [Bun adapter](../../src/main/pill/moonshine.ts) starts a [worker](../../scripts/moonshine/worker.py) on the first PCM frame of each hold or listening session. A private pipe carries JSON lines with explicit keyterms and 16 kHz mono PCM16. The worker acknowledges frames and returns final text. Bound outstanding audio and time out a stalled worker. Cancel closes the pipe and invalidates callbacks. No audio files or remote recognition requests.
- Push-to-talk starts with review enabled. Decode once after the release tail drains, with half a second of zero padding. Hands-free requires review off and a separate menu action. Detect at least 100 ms of speech and about 500 ms of silence to end a turn. A 30-second buffer limit rejects long utterances instead of submitting a prefix. A failure ends listening and pauses active work.
- During greedy decoding, raise the score of a candidate first token by 1.5 and matching continuations by 3.5. Use the largest matching adjustment once. Combine 24 shared application terms with explicit hints. Do not infer vocabulary from the screen or rewrite the transcript.
- Only the normal submission path can send instructions and authorized observations to OpenAI. The existing diagnostics rules apply. Physical controls remain available throughout recognition. Spoken stop or pause depends on a final transcript. There are no partial captions or early voice interrupts with this backend.

## Evidence and limits

The earlier vocabulary experiment used 64 prompts in two synthetic English voices. Moderate shared hints improved normalized exact matches from 75 to 88 of 128. Strong hints and spelling cleanup introduced new errors. On the same regenerated, checksum-verified Piper clips in WSL, the implementation matched 89 of 128 in each mode. Push-to-talk without decoder padding matched 67. These are development fixtures used to choose settings. They do not estimate live accuracy or compare against ElevenLabs.

The replay used CPU inference, 100 ms frames and a fresh detector per clip. Holds ended at the file boundary. Hands-free received two more seconds of silence. Scoring ignored case and punctuation and normalized contractions and numbers. Both modes recognized both isolated “stop” clips. Hands-free missed both isolated “pause” clips and push-to-talk missed one. Adding “Pause” to the vocabulary recovered one hands-free pause but increased word errors in both modes. Keep physical takeover, Pause and Stop prominent.

### Windows CPU replay · 2026-12-20

Disable ONNX Runtime intra-op spinning in the shared loader for all five CPU sessions. This lets idle inference threads sleep between frames. Keep the thread counts, model, detector and decoder unchanged.

Native Windows Python ran the baseline (`e002f82`), edited worker, edited worker and baseline in that order. Each pass loaded fresh models, processed five seconds of silence and then four synthetic Piper turns with one-second silence tails at 100 ms cadence. Worker CPU as a share of 16 logical processors fell from 3.21% to 0.39% during speech with tails and from 2.13% to 0.18% during silence. The median of each clip's slowest frame rose from 75.2 to 90.6 ms. The slowest single frame rose from 96.7 to 111.7 ms. These timings exclude model loading and do not measure end-to-end response time.

In a separate replay, both versions produced identical final text lists for all 128 synthetic clips in each mode, including empty results. A Windows Python subprocess also completed a synthetic turn over the worker protocol in both modes. Microphone accuracy and interruption latency remain open.

### Automatic app vocabulary · 2026-12-21

For opt-in evaluation, `--index-apps` extends local vocabulary without changing the default backend or the committed-turn rule. On each pill launch, read current-user Windows Start display names or macOS application bundle names from shared, system and user Applications folders. Keep up to 512 distinct names in memory. A missing or inaccessible source can yield an incomplete or empty list. No persistent cache, app identifiers, paths or desktop observations enter recognition. The list travels only over the local worker pipe, separately from ordinary keyterms. Submitted instructions still follow the existing data policy.

The decoder checks a leading “open,” “launch” or “start” with an optional “please.” An indexed app onset receives a 3.5 token bonus and continuations receive 5.5 while the prefix matches. Duplicate boosts never stack. Unlisted words remain possible. No transcript rewriting or early dispatch. The [headless tests](https://github.com/pandacover/trytomo/blob/97bbadbeec19fb91bdb58d08c02bebb1b628483f/scripts/asr-benchmark/app-index/README.md) use synthetic inventories and speech. Live OS discovery and user speech remain unverified.

## Checks

Run `bun --no-env-file test test/pill-moonshine.test.ts test/pill-accounts.test.ts test/pill-ipc.test.ts test/hands-free.test.ts` for headless host checks. After setup run the environment's Python with `-I scripts/moonshine/test_worker.py` for decoder and segmentation tests. The shipping Bun adapter and Python worker also transcribed synthetic audio together in WSL. Windows x64 wheels resolved for Python 3.12 and 3.13. Native startup, microphone quality, load latency and interruption timing still need hands-on testing. Start in review with observation-only access.
