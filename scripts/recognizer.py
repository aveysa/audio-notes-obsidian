"""Audio Notes recognisers.

The model is cached for the whole session: the first recording start loads it,
later starts get the same sherpa-onnx object plus a fresh recognition stream.
release_models() frees it when the socket closes (passport, section 12).
"""

from __future__ import annotations

import json
import threading
import time
from pathlib import Path
from typing import Any, Callable

from i18n import t
from models.t_one import DEFAULT_ENDPOINT, TOneRecognizer, load_model

_MODELS: dict[tuple, object] = {}
_LOCK = threading.Lock()


def _read_settings(base_dir: Path) -> tuple[str, str, int, dict[str, float]]:
    config_path = Path(base_dir) / "config.json"

    if not config_path.exists():
        raise FileNotFoundError(t("error.config_missing", path=config_path))

    with open(config_path, "r", encoding="utf-8") as file:
        config = json.load(file)

    settings = config.get("recognition", {})
    endpoint: dict[str, Any] = settings.get("endpoint") or {}
    rules = {key: float(endpoint.get(key, value)) for key, value in DEFAULT_ENDPOINT.items()}

    return (
        str(settings.get("model", "t-one")),
        str(settings.get("folder", "t-one-russian")),
        int(settings.get("num_threads", 1)),
        rules,
    )


def acquire_recognizer(
    base_dir: Path,
    on_load: Callable[[], None] | None = None,
) -> TOneRecognizer:
    """A new recognition stream on the shared model (the model loads once).

    on_load fires only on a real model load, not on a cache hit: that is the
    signal the plugin turns into "Loading models".
    """
    model_name, folder, num_threads, endpoint = _read_settings(base_dir)

    if model_name != "t-one":
        raise ValueError(t("error.unknown_model", model=model_name))

    key = (
        str(Path(base_dir).resolve()),
        folder,
        num_threads,
        tuple(sorted(endpoint.items())),
    )

    with _LOCK:
        model = _MODELS.get(key)

        if model is None:
            if on_load is not None:
                on_load()

            print("loading T-one Russian...", flush=True)
            started = time.monotonic()
            model = load_model(base_dir, folder, num_threads, endpoint)
            _MODELS[key] = model
            print(f"model loaded in {time.monotonic() - started:.1f} s", flush=True)

    return TOneRecognizer(model)


def create_recognizer(base_dir: Path) -> TOneRecognizer:
    """Compatibility shim for the old test scripts."""
    return acquire_recognizer(base_dir)


def release_models() -> None:
    """Free the models: called when the socket closes."""
    with _LOCK:
        if _MODELS:
            print("models released", flush=True)
        _MODELS.clear()
