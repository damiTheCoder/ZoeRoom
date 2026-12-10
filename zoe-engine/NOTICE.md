# Third-party notices

## Historical ASR models (removed)

Earlier phases used SenseVoiceSmall and a streaming Zipformer through
sherpa-onnx. Those models and the sherpa-onnx runtime are no longer bundled or
required; the engine uses Meta Muse Voice Transcribe for speech-to-text.

## Silero VAD

The local speech gate uses the Silero VAD ONNX model, bundled at
`models/silero_vad.onnx` (~2 MB).

- Source: <https://github.com/snakers4/silero-vad>
- License: MIT

## ONNX Runtime

The Silero model runs on **ONNX Runtime**.

- Source: <https://github.com/microsoft/onnxruntime>
- License: MIT

## PyInstaller

The standalone engine binary is built with PyInstaller. PyInstaller's
bootloader is distributed under its GPL-2.0-or-later license with the
PyInstaller exception that permits building and distributing bundled
applications.

- Source: <https://pyinstaller.org/>

## Python dependencies

`numpy`, `onnxruntime`, `sounddevice`, `requests`, `websockets` and `pytest`
retain their own licenses. See the installed package metadata for details.

## Historical Earlybird code

Earlier Zoe Studio phases used Earlybird. Its vendored source and PyTorch
dependencies have been removed from the runtime and requirements; historical
reports in this directory are retained only for project history.
