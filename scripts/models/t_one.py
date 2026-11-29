"""T-one Russian model for sherpa-onnx.

The model is loaded once per session (see recognizer.acquire_recognizer), while
a recognition stream is created on every recording start.
"""

from pathlib import Path

import numpy as np
import sherpa_onnx

from i18n import t

MODEL_RATE = 8000

# Default endpoints: 1.0 s of silence on an unrecognised tail, 0.8 s on a
# recognised one, a forced phrase break after 8 s. Values from config.json
# (recognition.endpoint) override these.
DEFAULT_ENDPOINT = {"rule1": 1.0, "rule2": 0.8, "rule3": 8.0}


def load_model(
    base_dir: Path,
    folder: str,
    num_threads: int = 1,
    endpoint: dict | None = None,
):
    """Load the model into memory and return the sherpa-onnx object."""
    model_dir = Path(base_dir) / "models" / folder
    model_files = list(model_dir.glob("**/model.onnx"))

    if not model_files:
        raise FileNotFoundError(t("error.model_missing", path=model_dir))

    model = model_files[0]
    tokens = model.parent / "tokens.txt"

    if not tokens.exists():
        raise FileNotFoundError(t("error.tokens_missing", path=tokens))

    rules = {**DEFAULT_ENDPOINT, **(endpoint or {})}

    return sherpa_onnx.OnlineRecognizer.from_t_one_ctc(
        model=str(model),
        tokens=str(tokens),
        num_threads=num_threads,
        sample_rate=MODEL_RATE,
        enable_endpoint_detection=True,
        rule1_min_trailing_silence=float(rules["rule1"]),
        rule2_min_trailing_silence=float(rules["rule2"]),
        rule3_min_utterance_length=float(rules["rule3"]),
        debug=False,
    )


class TOneRecognizer:
    """A recognition stream on top of the shared model."""

    def __init__(self, recognizer) -> None:
        self.recognizer = recognizer
        self.model_rate = MODEL_RATE
        self.stream = recognizer.create_stream()

    def accept_audio(self, sample_rate: int, audio: np.ndarray) -> None:
        self.stream.accept_waveform(sample_rate, audio)

        while self.recognizer.is_ready(self.stream):
            self.recognizer.decode_stream(self.stream)

    def get_text(self) -> str:
        return self.recognizer.get_result(self.stream)

    def is_endpoint(self) -> bool:
        return self.recognizer.is_endpoint(self.stream)

    def reset(self) -> None:
        self.recognizer.reset(self.stream)

    def finish(self, sample_rate: int, tail_duration: float = 0.6) -> str:
        tail = np.zeros(int(tail_duration * sample_rate), dtype=np.float32)

        self.accept_audio(sample_rate, tail)
        self.stream.input_finished()

        while self.recognizer.is_ready(self.stream):
            self.recognizer.decode_stream(self.stream)

        return self.get_text()
