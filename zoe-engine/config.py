"""Central configuration for Zoe Engine.

Every tunable used by the perception layer lives here so it can be reviewed
without hunting through the code.  Values may be overridden with environment
variables of the same name where noted.
"""

import os
from pathlib import Path


def _local_deepseek_key() -> str:
    """Read the provisioned key from ``~/.zoe/deepseek.key`` if present.

    Keeping the key outside the repository lets a machine be provisioned once
    without baking the secret into source or the packaged binary. The studio
    can still override it at runtime from Settings → AI.
    """
    try:
        return (Path.home() / ".zoe" / "deepseek.key").read_text().strip()
    except OSError:
        return ""


# --- Zoe Studio -----------------------------------------------------------
# Phase 5 splits display into two steps: queue the verse, then trigger it.
# ZOE_ENDPOINT is kept as a backwards-compatible alias for the queue endpoint,
# so older scripts that still set it keep working.
ZOE_BASE_URL = os.environ.get("ZOE_BASE_URL", "http://127.0.0.1:17890")
ZOE_QUEUE_ENDPOINT = os.environ.get(
    "ZOE_QUEUE_ENDPOINT",
    os.environ.get("ZOE_ENDPOINT", f"{ZOE_BASE_URL}/queue-verse"),
)
ZOE_TRIGGER_ENDPOINT = os.environ.get(
    "ZOE_TRIGGER_ENDPOINT", f"{ZOE_BASE_URL}/trigger-display"
)
ZOE_DETECTION_ENDPOINT = os.environ.get(
    "ZOE_DETECTION_ENDPOINT", f"{ZOE_BASE_URL}/detection-event"
)
ZOE_TRANSCRIPT_ENDPOINT = os.environ.get(
    "ZOE_TRANSCRIPT_ENDPOINT", f"{ZOE_BASE_URL}/transcript-update"
)
ZOE_ENDPOINT = ZOE_QUEUE_ENDPOINT

# Detection and transcript events are best-effort telemetry; keep their
# timeouts shorter than the queue request so an unavailable backend cannot
# stall audio processing.
DETECTION_HTTP_TIMEOUT_SECONDS = float(
    os.environ.get("ZOE_DETECTION_TIMEOUT", "1.0")
)
TRANSCRIPT_HTTP_TIMEOUT_SECONDS = float(
    os.environ.get("ZOE_TRANSCRIPT_TIMEOUT", "1.0")
)

# When the React studio talks to the engine over WebSocket there is no Java
# HTTP backend to call.  Disable the legacy HTTP telemetry so every update
# does not pay a connection-refused penalty or log noise.
HTTP_DISABLED = os.environ.get("ZOE_HTTP_DISABLED", "").strip().lower() in {
    "1",
    "true",
    "yes",
    "on",
}

# How long to wait after the latest detected reference before asking Zoe
# Studio to push the queued verse live.  A new reference restarts the wait.
AUTO_TRIGGER_DELAY_SECONDS = float(
    os.environ.get("ZOE_AUTO_TRIGGER_DELAY", "2.0")
)

# --- Paraphrase detection ------------------------------------------------
# The engine opens the same Bible database the studio uses and builds a small
# in-memory FTS5 index for the selected translation. This detects quoted
# scripture ("The Lord is my shepherd") without touching the explicit parser.
BIBLE_DB_PATH = os.environ.get("ZOE_BIBLE_DB", "").strip()
BIBLE_TRANSLATION = os.environ.get("ZOE_BIBLE_TRANSLATION", "eng-kjv2006")
PARAPHRASE_MIN_WORDS = int(os.environ.get("ZOE_PARAPHRASE_MIN_WORDS", "5"))
PARAPHRASE_MAX_WORDS = int(os.environ.get("ZOE_PARAPHRASE_MAX_WORDS", "7"))
PARAPHRASE_STABILITY_SECONDS = float(
    os.environ.get("ZOE_PARAPHRASE_STABILITY", "0.2")
)
PARAPHRASE_DEDUP_SECONDS = float(
    os.environ.get("ZOE_PARAPHRASE_DEDUP", "10.0")
)
PARAPHRASE_MIN_INTERVAL_SECONDS = float(
    os.environ.get("ZOE_PARAPHRASE_INTERVAL", "2.0")
)

# --- DeepSeek LLM correction ---------------------------------------------
# SenseVoice frequently mangles spoken references ("John Cha four verse
# five").  When the deterministic parser cannot resolve a transcript, the
# engine can ask DeepSeek to clean it up and extract the reference.  The
# fallback is optional and can be disabled for fully offline operation.
DEEPSEEK_API_KEY = (
    os.environ.get("DEEPSEEK_API_KEY", "").strip() or _local_deepseek_key()
)
DEEPSEEK_BASE_URL = os.environ.get(
    "DEEPSEEK_BASE_URL", "https://api.deepseek.com"
).rstrip("/")
DEEPSEEK_MODEL = os.environ.get("DEEPSEEK_MODEL", "deepseek-flash")
USE_LLM_FALLBACK = os.environ.get(
    "USE_LLM_FALLBACK", "true"
).strip().lower() in {"1", "true", "yes", "on"}
# DeepSeek's first call can take several seconds while the connection is
# established. The request runs off the audio thread and a newer transcript
# supersedes stale results, so a generous timeout is safe.
DEEPSEEK_TIMEOUT_SECONDS = float(os.environ.get("DEEPSEEK_TIMEOUT", "10.0"))

# --- Audio ----------------------------------------------------------------
SAMPLE_RATE = 16000          # sherpa-onnx expects 16 kHz mono float32
CHUNK_MS = 80                # audio tick per VAD/partial update
CHUNK_SAMPLES = SAMPLE_RATE * CHUNK_MS // 1000  # 1280 samples

# --- SenseVoice / sherpa-onnx --------------------------------------------
# Empty means "resolve the models bundled next to main.py or in the
# PyInstaller _MEIPASS directory".
SENSEVOICE_MODEL_DIR = os.environ.get("ZOE_SENSEVOICE_MODEL_DIR", "")
SENSEVOICE_LANGUAGE = os.environ.get("ZOE_ASR_LANGUAGE", "en")
SENSEVOICE_NUM_THREADS = int(os.environ.get("ZOE_ASR_THREADS", "4"))
SENSEVOICE_PARTIAL_INTERVAL_SECONDS = float(
    os.environ.get("ZOE_PARTIAL_INTERVAL", "0.35")
)
# Cap the partial decode to the most recent audio. SenseVoice decode time grows
# superlinearly with segment length, so a 2.5 s window keeps partials bounded.
SENSEVOICE_PARTIAL_WINDOW_SECONDS = float(
    os.environ.get("ZOE_PARTIAL_WINDOW", "2.5")
)

# --- Streaming Zipformer (Phase 10) --------------------------------------
# A small streaming transducer provides near-instant partial text for direct
# reference detection while SenseVoice remains the high-quality final pass.
USE_STREAMING_PARTIALS = os.environ.get(
    "USE_STREAMING_PARTIALS", "true"
).strip().lower() in {"1", "true", "yes", "on"}
STREAMING_MODEL_SUBDIR = "streaming-zipformer"
STREAMING_MODEL_DIR = os.environ.get("ZOE_STREAMING_MODEL_DIR", "").strip()
STREAMING_NUM_THREADS = int(os.environ.get("ZOE_STREAMING_THREADS", "2"))
# Hotword biasing nudges the streaming transducer toward Bible book names.
# It requires modified_beam_search plus a BPE vocabulary; the files live next to
# tokens.txt in the streaming model directory. Set ZOE_STREAMING_HOTWORDS=false
# to fall back to plain greedy decoding if a model does not support biasing.
STREAMING_HOTWORDS_ENABLED = os.environ.get(
    "ZOE_STREAMING_HOTWORDS", "true"
).strip().lower() in {"1", "true", "yes", "on"}
STREAMING_HOTWORDS_FILE = os.environ.get("ZOE_HOTWORDS_FILE", "").strip()
STREAMING_BPE_VOCAB = os.environ.get("ZOE_STREAMING_BPE_VOCAB", "").strip()
STREAMING_HOTWORDS_SCORE = float(os.environ.get("ZOE_HOTWORDS_SCORE", "1.8"))
# Segments quieter than this RMS are treated as room noise and never sent to
# SenseVoice. Raise it if the microphone picks up a lot of hiss; lower it for a
# very quiet speaker.
SENSEVOICE_RMS_THRESHOLD = float(os.environ.get("ZOE_RMS_THRESHOLD", "0.010"))
# Silero VAD tuning. The 0.5 threshold rejects more room noise; set
# ZOE_VAD_THRESHOLD=0.3 if the pastor speaks softly and speech is being missed.
SENSEVOICE_VAD_THRESHOLD = float(os.environ.get("ZOE_VAD_THRESHOLD", "0.5"))
# Wait 250 ms of silence before declaring the utterance finished. The direct
# parser now also runs on partials, so this endpoint is mostly for the final
# confirmation and the legacy HTTP path.
SENSEVOICE_VAD_MIN_SILENCE_SECONDS = float(
    os.environ.get("ZOE_VAD_MIN_SILENCE", "0.25")
)
SENSEVOICE_VAD_MIN_SPEECH_SECONDS = float(
    os.environ.get("ZOE_VAD_MIN_SPEECH", "0.25")
)
SENSEVOICE_VAD_MAX_SPEECH_SECONDS = float(
    os.environ.get("ZOE_VAD_MAX_SPEECH", "15.0")
)

# --- Audio diagnostics ----------------------------------------------------
# Every second the engine prints the peak amplitude of the microphone input.
# Three consecutive windows below the low threshold trigger a microphone
# warning; a window above the high threshold suggests strong input, so any
# remaining nonsense is likely accent/background noise rather than gain.
AUDIO_DIAGNOSTIC_LOW_THRESHOLD = float(
    os.environ.get("ZOE_AUDIO_LOW_THRESHOLD", "0.05")
)
AUDIO_DIAGNOSTIC_HIGH_THRESHOLD = float(
    os.environ.get("ZOE_AUDIO_HIGH_THRESHOLD", "0.3")
)
AUDIO_DIAGNOSTIC_LOW_SECONDS = float(
    os.environ.get("ZOE_AUDIO_LOW_SECONDS", "3.0")
)
# Peak amplitude measured from microphone start; below the low threshold the
# engine prints an explicit System Settings hint once.
AUDIO_STARTUP_SECONDS = float(os.environ.get("ZOE_AUDIO_STARTUP_SECONDS", "3.0"))

# --- Confidence -----------------------------------------------------------
# Target confidence for a "clean" word.  Words between
# MIN_REFERENCE_CONFIDENCE and this value are accepted but logged as moderate.
CONFIDENCE_THRESHOLD = 0.9
# Hard gate: every word that makes up a reference must be at least this
# confident before we send anything to Zoe Studio.
MIN_REFERENCE_CONFIDENCE = 0.85

# --- Deduplication --------------------------------------------------------
DEDUP_WINDOW_SECONDS = 30.0

# --- Parsing / display ----------------------------------------------------
# Only look at the most recent N committed words when deciding whether the
# pastor just said a reference.  This prevents re-sending an old reference
# that is still present earlier in the transcript.
TAIL_WORDS = 24

# --- HTTP -----------------------------------------------------------------
# Queue/trigger calls run on the JavaFX thread. A short timeout would drop a
# reference whenever the backend is busy decoding or rendering, so allow a
# generous local timeout (and let operators override it if needed).
HTTP_TIMEOUT_SECONDS = float(os.environ.get("ZOE_HTTP_TIMEOUT", "15.0"))
