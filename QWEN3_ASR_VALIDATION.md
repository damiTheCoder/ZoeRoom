# Qwen3-ASR-0.6B — CPU Validation Report

**Date:** 2026-12-06  
**Verdict:** Qwen3-ASR-0.6B is **not a viable real-time replacement** on this
machine. Its accuracy is comparable or slightly better, but it is **~20× slower
than real time** and has **no CPU streaming path**. Keep the SenseVoice +
streaming Zipformer dual pipeline. Qwen may be useful as a GPU/vLLM batch or
high-accuracy fallback.

No production code in `zoe-engine` or `zoe-studio-lite` was changed.

## Environment

| Item | Value |
| --- | --- |
| Host | Intel Core i5-5257U @ 2.70 GHz, 2 cores / 4 threads |
| RAM | 8 GB |
| OS / arch | macOS, `x86_64` |
| Python | 3.12.16 (isolated `qwen-venv`) |
| PyTorch | 2.2.2 CPU (last Intel-Mac wheel) |
| Transformers | 4.57.6 |
| qwen-asr | 0.0.6 |
| Model | `Qwen/Qwen3-ASR-0.6B`, BF16, 938M params (~1.87 GB weights) |
| Backend | Transformers, `device_map="cpu"`, `attn_implementation="eager"` |
| Generation | `max_new_tokens=128`, `max_inference_batch_size=1` |
| Audio | 16 kHz mono, supplied as NumPy `(waveform, sr)` |
| Streaming | **Unavailable on CPU** (qwen-asr only supports vLLM streaming) |

Installation note: `qwen-asr` pulls `librosa`, whose `numba`/`llvmlite`
dependency has no Intel-Mac/Python 3.12 wheel. The validation used a minimal
`librosa` stub because audio was passed as a 16 kHz NumPy tuple; `librosa.load`
was never needed. `qwen-asr` itself was installed with `--no-deps`, with only
the inference dependencies installed.

## Exact transcription comparison

All WAVs were the same files run through both engines. SenseVoice was run with
the current engine, streaming partials disabled for this text comparison.

| WAV | Duration | SenseVoice | Qwen3-ASR-0.6B |
| --- | ---: | --- | --- |
| John / Samantha | 5.182 s | `With me to John chapter 3 verse 16.` | `Turn with me to John chapter three, verse sixteen.` |
| John / Daniel | 5.305 s | `Turn to John chapter 3 verse 16.` | `Turn to John chapter 3 verse 16.` |
| Psalm 23 | 5.055 s | `The Lord is my shepherd, I shall not want.` | `The Lord is my shepherd; I shall not wand.` |
| First Corinthians | 3.135 s | `To 1 Corinthians chapter 5 verse 17.` | `Turn to First Corinthians chapter 5, verse 17.` |
| John / slow pause | 3.387 s | `ers 6.` | `Turn with me to John chapter three, verse sixteen.` |

Reference accuracy:

- Qwen correctly recovered **John 3:16** in all three John recordings,
  including the slow/paused one that SenseVoice failed.
- Qwen correctly recovered **First Corinthians 5:17** and preserved the spoken
  “First Corinthians” form.
- Qwen made one word error in Psalm 23: **“wand”** instead of “want”; the first
  six words “The Lord is my shepherd” still match the paraphrase FTS index.
- SenseVoice missed the leading “Turn” on the Samantha recording and failed the
  slow/paused recording, but was perfect on the Psalm and First Corinthians
  files.

Deterministic parser compatibility:

| Qwen output | Parser result |
| --- | --- |
| `Turn with me to John chapter three, verse sixteen.` | `John 3:16` |
| `Turn to John chapter 3 verse 16.` | `John 3:16` |
| `Turn to First Corinthians chapter 5, verse 17.` | `1 Corinthians 5:17` |
| `The Lord is my shepherd; I shall not wand.` | no explicit reference; FTS paraphrase still matches Psalm 23:1 |

## Latency measurements

| Measurement | Qwen3-ASR-0.6B | SenseVoice (current) |
| --- | ---: | ---: |
| Model load (first process) | **6,482 ms** | 4,692 ms |
| John / Samantha (5.182 s) | **113,027 ms** | 1,525 ms |
| John / Daniel (5.305 s) | **80,427 ms** | 1,749 ms |
| Psalm 23 (5.055 s) | **79,254 ms** | 1,474 ms |
| First Corinthians (3.135 s) | **63,631 ms** | 1,693 ms |
| John / slow (3.387 s) | **72,577 ms** | 1,935 ms |
| 3.2 s segment | **71,548 ms** | ~1,500–1,900 ms (full pipeline) |
| Streaming first partial | **not available on CPU** | ~250 ms after last word (streaming Zipformer) |

Qwen real-time factor: ~20–22× real time on this CPU (a 5 s clip takes 80–113 s;
a 3.2 s clip takes 71.5 s). SenseVoice is ~0.3× real time (faster than real time)
on the same files. The first Qwen run was slower (113 s) due to warm-up; steady
state was still 64–80 s per 3–5 s clip.

Peak Qwen process RSS was ~1.4–1.6 GB with BF16 weights and generation overhead.

## Accuracy assessment

- **Better on malformed/incomplete speech:** Qwen recovered “Turn” and the
  slow/paused John phrase where SenseVoice lost words.
- **Comparable on clean speech:** Both produced the correct references for John
  / Daniel and First Corinthians.
- **Slightly worse on one Psalm word:** “wand” vs “want”.
- **No evidence of fewer hallucinations in this small sample**; neither model
  hallucinated a reference on these clean files. SenseVoice’s failure was a
  dropped/chopped segment, not a hallucination.

## Recommendation

**Do not replace the SenseVoice + streaming Zipformer dual pipeline with
Qwen3-ASR-0.6B for real-time use on this CPU.**

Reasons:

1. **Latency:** 64–113 s per 3–5 s clip vs 1.5–1.9 s for SenseVoice, and
   ~250 ms for the Zipformer direct-reference partial. Qwen cannot meet the
   <500 ms target on this hardware.
2. **No CPU streaming:** The qwen-asr streaming API requires the vLLM backend;
   vLLM is not available for this Intel-Mac CPU environment. There is no
   first-partial latency to measure.
3. **Accuracy gain is modest:** One corrected leading word, one recovered
   paused phrase, one new “wand” error. Not enough to justify a 20× slowdown.
4. **Memory/CPU:** BF16 inference uses ~1.5 GB RSS on a 2-core/8 GB machine and
   saturates the CPU for over a minute.

## If a GPU/vLLM deployment is added

Qwen3-ASR-0.6B could be considered as a high-accuracy offline pass or a
GPU-backed fallback. Integration outline:

1. Run a Linux/NVIDIA host with vLLM (`pip install qwen-asr[vllm]`) and start
   the Qwen3-ASR model server; use the streaming API for partial text.
2. Keep SenseVoice + Zipformer for local real-time direct detection; call Qwen
   only for the final settled transcript or for difficult/noisy segments.
3. Add a model-server client to `zoe-engine` with a timeout/health check;
   do not block the audio thread.
4. Reuse the existing deterministic parser on Qwen text (it already handles
   Qwen’s word-number outputs, as verified above).
5. Add a confidence/arbitration layer: prefer SenseVoice/Zipformer real-time
   hits and use Qwen to correct the settled transcript when its latency budget
   is available.

For the current CPU-only product, the existing dual pipeline remains the right
choice.

## Artifacts

- Raw results: `/private/var/folders/qv/lqyc76_s6vlcmpxqcj9xz8h00000gn/T/opencode/qwen-results.json`
- SenseVoice comparison: `/private/var/folders/qv/lqyc76_s6vlcmpxqcj9xz8h00000gn/T/opencode/sensevoice-results.json`
- Isolated environment: `/private/var/folders/qv/lqyc76_s6vlcmpxqcj9xz8h00000gn/T/opencode/qwen-venv`
- Model: `/private/var/folders/qv/lqyc76_s6vlcmpxqcj9xz8h00000gn/T/opencode/Qwen3-ASR-0.6B`
