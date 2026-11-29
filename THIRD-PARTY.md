# Third-party components

Audio Notes itself is licensed under the MIT License (see `LICENSE`). It uses
the components below; each keeps its own license.

## Runtime dependencies

| Component | Version | License | Link |
|---|---|---|---|
| sherpa-onnx | 2.0.2 | Apache-2.0 | https://github.com/k2-fsa/sherpa-onnx |
| websockets | 17.4 | BSD-3-Clause | https://github.com/python-websockets/websockets |
| sounddevice | 0.5.6 | MIT | https://github.com/spatialaudio/python-sounddevice |
| SoundCard | 0.4.6 | BSD-3-Clause | https://github.com/bastibe/SoundCard |
| numpy | 2.5.5 | BSD-3-Clause | https://github.com/numpy/numpy |

`soundfile` and `cffi` arrive as transitive dependencies of the packages above.

## Speech model

**T-one Russian** by T-Software DC, licensed under the **Apache License 2.0**.
The model is not included in this repository; it is downloaded separately, see
the README.

- Original project: https://github.com/voicekit-team/T-one
- ONNX export used here: https://huggingface.co/csukuangfj/sherpa-onnx-streaming-t-one-russian-2025-09-08
- Download: https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-streaming-t-one-russian-2025-09-08.tar.bz2

If you redistribute the model, keep its `LICENSE` file and the attribution
above. Apache-2.0 also requires a NOTICE: this file serves as that notice.

## Development dependencies

| Component | License |
|---|---|
| esbuild | MIT |
| typescript | Apache-2.0 |
| obsidian (type definitions) | MIT |
| builtin-modules | MIT |

## Obsidian API

The plugin runs inside Obsidian and uses its public plugin API. Obsidian itself
is proprietary software and is not distributed with this project.
