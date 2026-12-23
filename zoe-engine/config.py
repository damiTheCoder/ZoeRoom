"""Central configuration for Zoe Engine.

Every tunable used by the perception layer lives here so it can be reviewed
without hunting through the code.  Values may be overridden with environment
variables of the same name where noted.
"""

import os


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
