# Third-party notices

## SenseVoiceSmall

Zoe Engine uses the SenseVoiceSmall ONNX model from FunAudioLLM / Alibaba
DAMO. The model is distributed separately from this source tree.

- Model: <https://huggingface.co/FunAudioLLM/SenseVoiceSmall>
- GGUF/ONNX runtime project: <https://github.com/QwenAudio/SenseVoice>
- Model card: see the Hugging Face page for the current license terms.

## Streaming Zipformer

The optional streaming partial model is
`sherpa-onnx-streaming-zipformer-en-2023-06-26`, distributed through the
sherpa-onnx `asr-models` release.

- Source: <https://github.com/k2-fsa/sherpa-onnx/releases/tag/asr-models>
- Training model: <https://huggingface.co/Zengwei/icefall-asr-librispeech-streaming-zipformer-2023-05-17>
- License: Apache License 2.0 (per the model archive's README)

## sherpa-onnx

The Python runtime and native libraries are provided by **sherpa-onnx**.

- Source: <https://github.com/k2-fsa/sherpa-onnx>
- License: Apache License 2.0

The SenseVoice ONNX export and Silero VAD assets used here are downloaded from
the official sherpa-onnx model releases.

## Silero VAD

Voice activity detection uses the Silero VAD ONNX model.

- Source: <https://github.com/snakers4/silero-vad>
- License: MIT

## PyInstaller

The standalone engine binary is built with PyInstaller. PyInstaller's
bootloader is distributed under its GPL-2.0-or-later license with the
PyInstaller exception that permits building and distributing bundled
applications.

- Source: <https://pyinstaller.org/>

## OpenAI Python SDK

The optional DeepSeek fallback uses the official **OpenAI Python SDK** with a
custom `base_url` pointing at DeepSeek's OpenAI-compatible endpoint.

- Source: <https://github.com/openai/openai-python>
- License: Apache License 2.0

## Python dependencies

`numpy`, `sounddevice`, `requests`, `websockets`, `soundfile`, `sherpa-onnx`,
`openai` and `pytest` retain their own licenses. See the installed package
metadata for details.

## Historical Earlybird code

Earlier Zoe Studio phases used Earlybird. Its vendored source and PyTorch
dependencies have been removed from the runtime and requirements; historical
reports in this directory are retained only for project history.
