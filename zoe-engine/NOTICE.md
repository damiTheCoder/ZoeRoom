# Third-party notices

## Speech-to-text

Speech-to-text is provided by **Deepgram Nova-3** streaming transcription
(`wss://api.deepgram.com/v1/listen`). No local ASR model, VAD model or
inference runtime (Moonshine Voice, X-ASR/sherpa-onnx, Silero VAD, ONNX
Runtime, Muse, SenseVoice) is bundled or required by Zoe Engine. Earlier
phases used those components; their code, models and runtime dependencies have
been removed.

- Deepgram: <https://deepgram.com/>

## PyInstaller

The standalone engine binary is built with PyInstaller. PyInstaller's
bootloader is distributed under its GPL-2.0-or-later license with the
PyInstaller exception that permits building and distributing bundled
applications.

- Source: <https://pyinstaller.org/>

## Python dependencies

`numpy`, `sounddevice` (PortAudio), `requests`, `websockets`, `certifi` and
`pytest` retain their own licenses. See the installed package
metadata for details.

## Historical Earlybird code

Earlier Zoe Studio phases used Earlybird. Its vendored source and PyTorch
dependencies have been removed from the runtime and requirements; historical
reports in this directory are retained only for project history.
