#!/usr/bin/env python3
"""Calibration tool for Audio Notes recognition settings.

Talks to the plugin line by line: one line of stdout is one JSON object.
Event format and the meaning of each value are described in the passport,
section 8.

    python measure.py --dump               snapshot of config.json
    python measure.py --apply              write values, JSON comes from stdin
    python measure.py --measure mic        microphone measurement
    python measure.py --measure system     system audio and leak measurement

Microphone: 5 seconds of silence, then 10 seconds of speech.
System audio: waits for sound, then records 10 seconds with the microphone open.

Events:
    {"event": "stage",  "text": "Speak", "seconds": 10}
    {"event": "error",  "text": "no speech detected"}
    {"event": "result", "values": {"gate.silence_db": -49.0}, "info": {...}}
    {"event": "config", "path": "...", "config": {...}}
    {"event": "ok"}
"""

from __future__ import annotations

import argparse
import json
import sys
import time
from pathlib import Path
from typing import Any

from i18n import normalize_lang, set_lang, t

BASE_DIR = Path(__file__).resolve().parent.parent
CONFIG_PATH = BASE_DIR / "config.json"

# Levels are measured over 0.1 s blocks. The engine works with 0.6 s blocks,
# so every threshold keeps a margin.
BLOCK_SECONDS = 0.1
MIC_SILENCE_SECONDS = 5.0
MIC_SPEECH_SECONDS = 10.0
SYSTEM_WINDOW_SECONDS = 10.0
SYSTEM_WAIT_SECONDS = 60.0
# Sound is playing: -40 dBFS. The loopback noise floor reaches -56 dBFS,
# so a lower trigger took noise for speech.
SYSTEM_TRIGGER = 0.01
# Consecutive blocks above the trigger needed to accept that sound has started.
SYSTEM_TRIGGER_BLOCKS = 3
# A system channel median below this level means nothing is playing.
SYSTEM_MIN_MEDIAN_DB = -45.0
# Blocks below this level count as digital silence and are skipped.
ACTIVE_DBFS = -70.0

# Limits of every computed value: the measurement never goes beyond them.
SILENCE_LIMITS = (-65.0, -45.0)
VOICE_FLOOR_LIMITS = (-60.0, -20.0)
SYSTEM_LIMITS = (-75.0, -40.0)
MARGIN_LIMITS = (10.0, 30.0)
ACTIVITY_LIMITS = (0.001, 0.5)
ACTIVITY_CEILING_DB = -30.0

# Below this ratio the leak is too loud: the channels cannot be separated.
MIN_LEAK_RATIO = 20.0

Message = dict[str, Any]


# ------------------------------------------------------------------ helpers


def emit(event: str, **fields: Any) -> None:
    """One line of JSON to stdout."""
    print(json.dumps({"event": event, **fields}, ensure_ascii=False), flush=True)


def clamp(value: float, limits: tuple[float, float]) -> float:
    return max(limits[0], min(limits[1], value))


def read_config() -> dict[str, Any]:
    if not CONFIG_PATH.exists():
        raise FileNotFoundError(t("apply.config_missing", path=CONFIG_PATH))

    return json.loads(CONFIG_PATH.read_text(encoding="utf-8"))


def write_config(data: dict[str, Any]) -> None:
    text = json.dumps(data, ensure_ascii=False, indent=4) + "\n"
    temp = CONFIG_PATH.parent / f"{CONFIG_PATH.name}.tmp"
    # newline="\n": without it Windows turns LF into CRLF and a save without
    # any real change would rewrite the whole file.
    temp.write_text(text, encoding="utf-8", newline="\n")
    temp.replace(CONFIG_PATH)


# -------------------------------------------------------- config editing


def get_path(data: dict[str, Any], path: str) -> Any:
    node: Any = data
    for part in path.split("."):
        if not isinstance(node, dict) or part not in node:
            raise KeyError(part)
        node = node[part]
    return node


def set_path(data: dict[str, Any], path: str, value: Any) -> None:
    parts = path.split(".")
    node: Any = data
    for part in parts[:-1]:
        node = node[part]
    node[parts[-1]] = value


def coerce(original: Any, new: Any) -> tuple[Any, str | None]:
    """Convert a new value to the type of the original one.

    Returns the value and, on failure, the i18n key of the reason.
    """
    if isinstance(original, bool):
        if isinstance(new, bool):
            return new, None
        return None, "apply.expect_bool"

    if original is None:
        if new is None:
            return None, None
        if isinstance(new, str) and not new.strip():
            return None, None
        if isinstance(new, str):
            return new.strip(), None
        return None, "apply.expect_string"

    if isinstance(original, int):
        try:
            number = float(new)
        except (TypeError, ValueError):
            return None, "apply.expect_int"
        if number != int(number):
            return None, "apply.expect_int"
        return int(number), None

    if isinstance(original, float):
        try:
            return float(new), None
        except (TypeError, ValueError):
            return None, "apply.expect_float"

    if isinstance(original, str):
        return ("" if new is None else str(new)), None

    return None, "apply.unsupported"


def apply_values(values: dict[str, Any]) -> list[str]:
    data = read_config()
    errors: list[str] = []

    for path, new in values.items():
        try:
            original = get_path(data, path)
        except KeyError:
            errors.append(t("apply.no_path", path=path))
            continue

        converted, problem = coerce(original, new)

        if problem is not None:
            errors.append(t(problem, path=path))
            continue

        set_path(data, path, converted)

    if errors:
        return errors

    write_config(data)
    return []


# ------------------------------------------------------------------ measurement


def level_db(rms: float) -> float:
    import numpy as np

    return float(20.0 * np.log10(rms)) if rms > 0.0 else -200.0


def rms(samples: Any) -> float:
    import numpy as np

    if len(samples) == 0:
        return 0.0

    return float(np.sqrt(np.mean(np.square(samples))))


def block_levels(samples: Any, rate: int) -> list[float]:
    """Levels in dBFS, one per 0.1 s block."""
    import numpy as np

    size = max(1, int(rate * BLOCK_SECONDS))
    levels: list[float] = []

    for start in range(0, len(samples) - size + 1, size):
        chunk = np.asarray(samples[start:start + size], dtype=np.float32)
        levels.append(level_db(rms(chunk)))

    return levels


def percentile(values: list[float], percent: float) -> float:
    if not values:
        return -200.0

    ordered = sorted(values)
    index = min(len(ordered) - 1, int(round((percent / 100) * (len(ordered) - 1))))
    return ordered[index]


def record_mic(seconds: float, rate: int, device: int | None) -> Any:
    """Record the microphone block by block, so no block boundary is lost."""
    import numpy as np
    import sounddevice as sd

    size = max(1, int(rate * BLOCK_SECONDS))
    chunks: list[Any] = []

    with sd.InputStream(
        device=device,
        samplerate=rate,
        channels=1,
        dtype="float32",
        blocksize=size,
    ) as stream:
        deadline = time.monotonic() + seconds

        while time.monotonic() < deadline:
            data, _overflowed = stream.read(size)
            chunks.append(data.reshape(-1).copy())

    if not chunks:
        return np.zeros(0, dtype=np.float32)

    return np.concatenate(chunks)


def compute_mic(
    floor_db: float,
    levels: list[float],
) -> tuple[dict[str, float], dict[str, Any]] | str:
    """Thresholds from the microphone measurement (passport, section 8)."""
    if not levels:
        return t("measure.no_mic_data")

    # Speech blocks are counted from the speech peak, not from silence: in a
    # quiet room "silence + 10 dB" is below the noise and nothing is found.
    peak_db = percentile(levels, 95)

    if peak_db < floor_db + 15.0:
        return t("measure.no_speech")

    voiced = [
        value for value in levels if value > max(peak_db - 30.0, floor_db + 15.0)
    ]

    if len(voiced) < max(5, len(levels) // 5):
        return t("measure.no_speech")

    voice_p10 = percentile(voiced, 10)
    voice_p50 = percentile(voiced, 50)

    silence_db = clamp(round(floor_db + 12.0, 1), SILENCE_LIMITS)
    # The "definitely voice" floor: above the silence level and near the speech median.
    voice_floor_db = clamp(
        round(max(silence_db + 6.0, voice_p50 - 5.0), 1), VOICE_FLOOR_LIMITS
    )
    # Speech indicator threshold: peak minus 12 dB, never below the gate.
    activity_db = clamp(round(peak_db - 12.0, 1), (silence_db, ACTIVITY_CEILING_DB))
    activity = clamp(round(10 ** (activity_db / 20.0), 4), ACTIVITY_LIMITS)

    return (
        {
            "gate.silence_db": silence_db,
            "gate.voice_floor_db": voice_floor_db,
            "activity.threshold": activity,
        },
        {
            "silence_floor_db": round(floor_db, 1),
            "peak_db": round(peak_db, 1),
            "voice_p10_db": round(voice_p10, 1),
            "voice_p50_db": round(voice_p50, 1),
            "activity_db": activity_db,
            "voiced_blocks": len(voiced),
            "blocks": len(levels),
        },
    )


def compute_system(
    system_levels: list[float],
    mic_levels: list[float],
) -> tuple[dict[str, float], dict[str, Any]] | str:
    """Thresholds from the system audio and leak measurement."""
    active = [value for value in system_levels if value > ACTIVE_DBFS]

    if len(active) < 5:
        return t("measure.low_blocks")

    system_p10 = percentile(active, 10)
    system_p50 = percentile(active, 50)

    if system_p50 < SYSTEM_MIN_MEDIAN_DB:
        return t("measure.too_quiet", level=system_p50)

    leak = percentile(mic_levels, 90)
    ratio = system_p50 - leak
    info = {
        "system_p10_db": round(system_p10, 1),
        "system_p50_db": round(system_p50, 1),
        "leak_p90_db": round(leak, 1),
        "leak_max_db": round(max(mic_levels), 1),
        "ratio_db": round(ratio, 1),
    }

    if ratio < MIN_LEAK_RATIO:
        return t("measure.leak_loud", ratio=ratio)

    return (
        {
            "gate.system_db": clamp(round(system_p10 - 10.0, 1), SYSTEM_LIMITS),
            "gate.margin_db": clamp(round(ratio - 8.0, 1), MARGIN_LIMITS),
        },
        info,
    )


def measure_mic() -> int:
    import sounddevice as sd

    from devices import resolve_input_device

    config = read_config()
    audio = config.get("audio") or {}
    mic = audio.get("mic") or {}
    rate = int(mic.get("rate", 44100))

    device: int | None = None
    configured = str(mic.get("device") or "").strip()

    if configured:
        try:
            device = resolve_input_device(configured)
        except RuntimeError as exc:
            emit("stage", text=t("measure.device_fallback", error=str(exc)))

    actual = sd.query_devices(device) if device is not None else sd.query_devices(kind="input")
    device_name = str(actual["name"]).strip()

    if not device_name:
        emit("error", text=t("measure.no_mic_device"))
        return 1

    emit(
        "stage",
        text=t("measure.mic_silence", seconds=MIC_SILENCE_SECONDS),
        seconds=MIC_SILENCE_SECONDS,
    )
    silence = record_mic(MIC_SILENCE_SECONDS, rate, device)
    floor = percentile(block_levels(silence, rate), 90)

    emit(
        "stage",
        text=t("measure.mic_speech", seconds=MIC_SPEECH_SECONDS),
        seconds=MIC_SPEECH_SECONDS,
    )
    speech = record_mic(MIC_SPEECH_SECONDS, rate, device)
    levels = block_levels(speech, rate)
    computed = compute_mic(floor, levels)

    if isinstance(computed, str):
        emit("error", text=computed)
        return 1

    values, info = computed
    values["audio.mic.device"] = device_name
    info["device"] = device_name

    emit("result", values=values, info=info)
    return 0


def measure_system(wait_seconds: float) -> int:
    import warnings

    import numpy as np
    import soundcard as sc
    import sounddevice as sd

    from devices import resolve_input_device

    # Loopback discontinuities do not matter here: only levels are measured.
    warnings.filterwarnings("ignore", category=UserWarning)

    config = read_config()
    audio = config.get("audio") or {}
    system = audio.get("system") or {}
    mic_cfg = audio.get("mic") or {}
    rate = int(system.get("rate", 48000))
    channels = int(system.get("channels", 2))

    speaker = sc.default_speaker()

    if speaker is None:
        emit("error", text=t("measure.no_output"))
        return 1

    loopback = None
    configured = str(system.get("device") or "").strip()

    if configured:
        try:
            loopback = sc.get_microphone(id=configured, include_loopback=True)
        except Exception:
            emit(
                "stage",
                text=t("measure.system_device_fallback", name=configured),
            )

    if loopback is None:
        loopback = sc.get_microphone(id=speaker.name, include_loopback=True)

    mic_device: int | None = None

    if str(mic_cfg.get("device") or "").strip():
        try:
            mic_device = resolve_input_device(str(mic_cfg.get("device")))
        except RuntimeError:
            mic_device = None

    size = max(1, int(rate * BLOCK_SECONDS))
    system_chunks: list[Any] = []
    mic_chunks: list[Any] = []
    started: float | None = None
    hits = 0

    emit(
        "stage",
        text=t("measure.system_wait", seconds=wait_seconds),
        seconds=wait_seconds,
    )

    with loopback.recorder(samplerate=rate, channels=channels, blocksize=size) as recorder:
        mic_stream = sd.InputStream(
            device=mic_device,
            samplerate=rate,
            channels=1,
            dtype="float32",
            blocksize=size,
        )

        with mic_stream as stream:
            deadline = time.monotonic() + wait_seconds

            while time.monotonic() < deadline:
                block = np.asarray(recorder.record(numframes=size), dtype=np.float32)
                mono = block.mean(axis=1) if block.ndim > 1 else block
                mic_block, _overflowed = stream.read(size)
                mic_mono = mic_block.reshape(-1)

                if started is None:
                    hits = hits + 1 if rms(mono) > SYSTEM_TRIGGER else 0

                    if hits >= SYSTEM_TRIGGER_BLOCKS:
                        started = time.monotonic()
                        emit(
                            "stage",
                            text=t("measure.system_recording", seconds=SYSTEM_WINDOW_SECONDS),
                            seconds=SYSTEM_WINDOW_SECONDS,
                        )

                if started is not None:
                    system_chunks.append(mono)
                    mic_chunks.append(mic_mono)

                    if time.monotonic() - started >= SYSTEM_WINDOW_SECONDS:
                        break

    if not system_chunks:
        emit("error", text=t("measure.no_sound"))
        return 1

    system_levels = block_levels(np.concatenate(system_chunks), rate)
    mic_levels = block_levels(np.concatenate(mic_chunks), rate)
    computed = compute_system(system_levels, mic_levels)

    if isinstance(computed, str):
        emit("error", text=computed)
        return 1

    values, info = computed
    values["audio.system.device"] = loopback.name
    info["device"] = loopback.name

    emit("result", values=values, info=info)
    return 0


# ----------------------------------------------------------------------- CLI


def dump() -> int:
    data = read_config()
    emit("config", path=str(CONFIG_PATH), config=data)
    return 0


def apply_stdin() -> int:
    raw = sys.stdin.read()

    try:
        payload = json.loads(raw)
    except json.JSONDecodeError as exc:
        emit("error", text=t("apply.bad_json", text=exc))
        return 1

    values = payload.get("values") if isinstance(payload, dict) else None

    if not isinstance(values, dict):
        emit("error", text=t("apply.expect_values"))
        return 1

    errors = apply_values(values)

    if errors:
        emit("error", text=t("apply.not_saved"), errors=errors)
        return 1

    emit("ok", path=str(CONFIG_PATH))
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description="Audio Notes calibration tool")
    parser.add_argument("--dump", action="store_true", help="print config.json")
    parser.add_argument("--apply", action="store_true", help="write values from stdin")
    parser.add_argument("--measure", choices=("mic", "system"), help="which channel to measure")
    parser.add_argument(
        "--wait",
        type=float,
        default=SYSTEM_WAIT_SECONDS,
        help="how long to wait for system audio, seconds",
    )
    parser.add_argument(
        "--lang",
        default="",
        help="interface language: ru or en",
    )
    args = parser.parse_args()

    set_lang(normalize_lang(args.lang))

    try:
        if args.dump:
            return dump()

        if args.apply:
            return apply_stdin()

        if args.measure == "mic":
            return measure_mic()

        if args.measure == "system":
            return measure_system(args.wait)

        emit("error", text="no mode given: --dump, --apply or --measure mic|system")
        return 2
    except Exception as exc:  # noqa: BLE001 — the tool must never fail silently
        emit("error", text=str(exc))
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
