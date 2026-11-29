#!/usr/bin/env python3
"""Audio Notes two channel capture engine.

One code base serves two modes:
    - the Obsidian server: results go to a thread safe queue that the
      WebSocket server drains (passport, section 12);
    - the console mode: the same results are printed to stdout.

Console usage:
    python engine.py                 # until Ctrl+C
    python engine.py --seconds 30    # limit the duration
    python engine.py --channels mic  # one channel only

Channels: microphone - the "me" side (mic), system audio - the other side (system).
"""

from __future__ import annotations

import argparse
import ctypes
import json
import queue
import sys
import threading
import time
import warnings
from collections import deque
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Callable

import numpy as np
import soundcard as sc
import sounddevice as sd

from devices import resolve_input_device
from i18n import t
from messages import activity, error, status, transcript
from recognizer import acquire_recognizer

BASE_DIR = Path(__file__).resolve().parent.parent
CONFIG_PATH = BASE_DIR / "config.json"

CHANNEL_READY_TIMEOUT = 60.0
STOP_JOIN_TIMEOUT = 10.0

METRICS_INTERVAL = 30.0
# How many recent blocks are kept for the percentiles.
METRICS_WINDOW = 500

try:
    from soundcard.mediafoundation import SoundcardRuntimeWarning
except Exception:  # pragma: no cover - not critical for operation
    SoundcardRuntimeWarning = None  # type: ignore[assignment]


class _WarningCounter:
    """Counts SoundCard data discontinuity warnings without flooding the log."""

    def __init__(self) -> None:
        self.count = 0
        self._original = warnings.showwarning

    def install(self) -> None:
        if SoundcardRuntimeWarning is not None:
            warnings.showwarning = self._show

    def _show(self, message, category, filename, lineno, file=None, line=None) -> None:
        if SoundcardRuntimeWarning is not None and issubclass(category, SoundcardRuntimeWarning):
            self.count += 1
            return

        self._original(message, category, filename, lineno, file, line)

SPEAKER_LABEL = {"mic": "me", "system": "other"}

Message = dict[str, Any]


# ---------------------------------------------------------------- settings


@dataclass(frozen=True)
class AudioSettings:
    block_duration: float
    mic_device: int | str | None
    mic_rate: int
    system_device: str | None
    system_rate: int
    system_channels: int
    threshold: float
    release_ratio: float
    min_duration: float
    metrics: bool
    gate_enabled: bool
    gate_silence_db: float
    gate_system_db: float
    gate_margin_db: float
    gate_voice_floor_db: float


DEFAULT_AUDIO: dict[str, Any] = {
    "block_duration": 0.4,
    "mic": {"device": None, "rate": 44100},
    "system": {"device": None, "rate": 48000, "channels": 2},
}

DEFAULT_ACTIVITY: dict[str, Any] = {
    "threshold": 0.02,
    "release_ratio": 0.6,
    "min_duration": 0.15,
}

# Leak gate (passport, section 10). A microphone block is zeroed when it cannot
# be speech of that channel: absolute silence or a copy of the system audio.
# The leak sits a constant -36 dB below the system channel.
DEFAULT_GATE: dict[str, Any] = {
    "enabled": True,
    "silence_db": -60.0,
    "system_db": -55.0,
    "margin_db": 20.0,
    "voice_floor_db": -45.0,
}


def load_settings(path: Path = CONFIG_PATH) -> AudioSettings:
    raw: dict[str, Any] = {}

    if path.exists():
        try:
            raw = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError) as exc:
            print(f"could not read {path}: {exc}", file=sys.stderr, flush=True)

    audio = {**DEFAULT_AUDIO, **(raw.get("audio") or {})}
    mic = {**DEFAULT_AUDIO["mic"], **(audio.get("mic") or {})}
    system = {**DEFAULT_AUDIO["system"], **(audio.get("system") or {})}
    work = {**DEFAULT_ACTIVITY, **(raw.get("activity") or {})}
    gate = {**DEFAULT_GATE, **(raw.get("gate") or {})}

    return AudioSettings(
        block_duration=float(audio.get("block_duration", DEFAULT_AUDIO["block_duration"])),
        mic_device=mic.get("device"),
        mic_rate=int(mic.get("rate", DEFAULT_AUDIO["mic"]["rate"])),
        system_device=system.get("device"),
        system_rate=int(system.get("rate", DEFAULT_AUDIO["system"]["rate"])),
        system_channels=int(system.get("channels", DEFAULT_AUDIO["system"]["channels"])),
        threshold=float(work.get("threshold", DEFAULT_ACTIVITY["threshold"])),
        release_ratio=float(work.get("release_ratio", DEFAULT_ACTIVITY["release_ratio"])),
        min_duration=float(work.get("min_duration", DEFAULT_ACTIVITY["min_duration"])),
        metrics=bool(raw.get("metrics", False)),
        gate_enabled=bool(gate.get("enabled", DEFAULT_GATE["enabled"])),
        gate_silence_db=float(gate.get("silence_db", DEFAULT_GATE["silence_db"])),
        gate_system_db=float(gate.get("system_db", DEFAULT_GATE["system_db"])),
        gate_margin_db=float(gate.get("margin_db", DEFAULT_GATE["margin_db"])),
        gate_voice_floor_db=float(gate.get("voice_floor_db", DEFAULT_GATE["voice_floor_db"])),
    )


# ------------------------------------------------------------- measurement


def process_rss_mb() -> float | None:
    """Process memory in megabytes (Windows, no external dependencies)."""

    class Counters(ctypes.Structure):
        _fields_ = [
            ("cb", ctypes.c_ulong),
            ("PageFaultCount", ctypes.c_ulong),
            ("PeakWorkingSetSize", ctypes.c_size_t),
            ("WorkingSetSize", ctypes.c_size_t),
            ("QuotaPeakPagedPoolUsage", ctypes.c_size_t),
            ("QuotaPagedPoolUsage", ctypes.c_size_t),
            ("QuotaPeakNonPagedPoolUsage", ctypes.c_size_t),
            ("QuotaNonPagedPoolUsage", ctypes.c_size_t),
            ("PagefileUsage", ctypes.c_size_t),
            ("PeakPagefileUsage", ctypes.c_size_t),
        ]

    try:
        counters = Counters()
        counters.cb = ctypes.sizeof(Counters)

        kernel32 = ctypes.windll.kernel32
        handle = kernel32.GetCurrentProcess()

        # On current Windows the function lives in kernel32 (K32...), the old
        # psapi is the fallback path.
        getter = getattr(kernel32, "K32GetProcessMemoryInfo", None)

        if getter is None:
            getter = getattr(ctypes.windll.psapi, "GetProcessMemoryInfo", None)

        if getter is not None:
            getter.restype = ctypes.c_int
            getter.argtypes = [ctypes.c_void_p, ctypes.c_void_p, ctypes.c_ulong]

            if getter(handle, ctypes.byref(counters), counters.cb):
                return counters.WorkingSetSize / (1024 * 1024)
    except Exception:
        return None

    return None


# ------------------------------------------------------------------ engine


class CaptureEngine:
    """Microphone and system audio capture with recognition."""

    def __init__(
        self,
        out: queue.Queue[Message],
        settings: AudioSettings | None = None,
        channels: str = "both",
    ) -> None:
        self._out = out
        self._settings = settings or load_settings()
        self._block_ms = self._settings.block_duration * 1000
        self._channels = channels if channels in ("mic", "system") else "both"
        self._expected_channels = 1 if self._channels in ("mic", "system") else 2

        self._stop = threading.Event()
        self._failed = threading.Event()
        self._channels_ready = threading.Event()

        self._lock = threading.Lock()
        self._threads: list[threading.Thread] = []
        self._opened = 0
        self._counter = 0
        self._started_at = 0.0
        self._loading_announced = False

        # Level of the latest block of each channel, dBFS. Needed by the leak
        # gate: the microphone is compared with the system channel at that moment.
        self._levels: dict[str, float] = {"mic": -200.0, "system": -200.0}
        # How many microphone blocks were dropped as leak (for the metric).
        self._suppressed = 0

        self._activity: dict[str, dict[str, Any]] = {
            "mic": {"active": False, "candidate": False, "since": 0.0},
            "system": {"active": False, "candidate": False, "since": 0.0},
        }

        # Sliding window of measurements: the last METRICS_WINDOW blocks per
        # channel. queue is how much audio was already waiting in the device
        # buffer when the block was read.
        self._stats: dict[str, dict[str, Any]] = {
            "mic": {"blocks": 0, "read": deque(maxlen=METRICS_WINDOW),
                    "accept": deque(maxlen=METRICS_WINDOW),
                    "text": deque(maxlen=METRICS_WINDOW),
                    "cpu": deque(maxlen=METRICS_WINDOW),
                    "queue": deque(maxlen=METRICS_WINDOW)},
            "system": {"blocks": 0, "read": deque(maxlen=METRICS_WINDOW),
                       "accept": deque(maxlen=METRICS_WINDOW),
                       "text": deque(maxlen=METRICS_WINDOW),
                       "cpu": deque(maxlen=METRICS_WINDOW),
                       "queue": deque(maxlen=METRICS_WINDOW)},
        }
        self._mic_overflow = 0
        self._warnings = _WarningCounter()

    # -------------------------------------------------------------- interface

    def start(self) -> None:
        self._started_at = time.monotonic()
        self._warnings.install()

        if self._channels in ("mic", "both"):
            self._threads.append(
                threading.Thread(target=self._run_microphone, name="mic", daemon=True)
            )

        if self._channels in ("system", "both"):
            self._threads.append(
                threading.Thread(target=self._run_system, name="system", daemon=True)
            )

        for thread in self._threads:
            thread.start()

        threading.Thread(target=self._announce_ready, name="ready", daemon=True).start()

        if self._settings.metrics:
            threading.Thread(target=self._metrics_loop, name="metrics", daemon=True).start()

    def stop(self) -> None:
        self._stop.set()

        for thread in self._threads:
            thread.join(timeout=STOP_JOIN_TIMEOUT)

        if self._settings.metrics:
            self._print_metrics(final=True)

    def is_running(self) -> bool:
        """Are the capture threads alive. False means the engine stopped by itself."""
        return any(thread.is_alive() for thread in self._threads)

    @property
    def failed(self) -> bool:
        """The engine stopped because of a channel error."""
        return self._failed.is_set()

    # --------------------------------------------------------------- helpers

    def _emit(self, message: Message) -> None:
        self._out.put(message)

    def _elapsed(self) -> float:
        return time.monotonic() - self._started_at

    def _next_id(self, speaker: str) -> str:
        with self._lock:
            self._counter += 1
            return f"{speaker}-{self._counter}"

    def _announce_loading(self) -> None:
        """Once per session: tell the plugin that the model is being loaded."""
        with self._lock:
            if self._loading_announced:
                return
            self._loading_announced = True

        print("loading models", flush=True)
        self._emit(status(t("status.loading")))

    def _mark_opened(self, channel_key: str) -> None:
        print(f"{channel_key} opened", flush=True)

        with self._lock:
            self._opened += 1
            if self._opened >= self._expected_channels:
                self._channels_ready.set()

    def _fail(self, channel_key: str, exc: BaseException) -> None:
        self._failed.set()
        self._stop.set()
        self._emit(
            error(t("error.channel_text", channel=t(channel_key), text=exc))
        )

    def _announce_ready(self) -> None:
        deadline = time.monotonic() + CHANNEL_READY_TIMEOUT

        while time.monotonic() < deadline:
            if self._failed.is_set() or self._stop.is_set():
                return

            if self._channels_ready.is_set():
                self._emit(status(t("status.recording")))
                return

            self._channels_ready.wait(0.05)

        self._fail(
            "channel.channels",
            RuntimeError(t("error.channels_timeout", seconds=CHANNEL_READY_TIMEOUT)),
        )

    # ---------------------------------------------------------------- channels

    def _run_microphone(self) -> None:
        settings = self._settings
        samples = int(settings.block_duration * settings.mic_rate)
        recognizer = None

        try:
            device_index = resolve_input_device(settings.mic_device)
            actual = (
                sd.query_devices(device_index)
                if device_index is not None
                else sd.query_devices(kind="input")
            )
            print(f"microphone: {str(actual['name']).strip()}", flush=True)

            recognizer = acquire_recognizer(BASE_DIR, on_load=self._announce_loading)

            with sd.InputStream(
                device=device_index,
                samplerate=settings.mic_rate,
                channels=1,
                dtype="float32",
                blocksize=samples,
            ) as stream:
                self._mark_opened("channel.mic")

                def read() -> np.ndarray:
                    data, overflowed = stream.read(samples)

                    if overflowed:
                        with self._lock:
                            self._mic_overflow += 1

                    return data.reshape(-1)

                self._pump(read, settings.mic_rate, "mic", recognizer)
        except Exception as exc:
            self._fail("channel.mic", exc)
        finally:
            self._finalize(recognizer, settings.mic_rate, "mic")

    def _run_system(self) -> None:
        settings = self._settings
        samples = int(settings.block_duration * settings.system_rate)
        recognizer = None
        ole32 = None

        try:
            ole32 = ctypes.windll.ole32
            com_result = ole32.CoInitialize(None)

            if com_result < 0:
                raise OSError(
                    t("error.com_init", code=f"0x{com_result & 0xFFFFFFFF:08X}")
                )

            configured = (settings.system_device or "").strip()

            if configured:
                loopback = sc.get_microphone(id=configured, include_loopback=True)
            else:
                device = sc.default_speaker()

                if device is None:
                    raise RuntimeError(t("error.no_output_device"))

                loopback = sc.get_microphone(id=device.name, include_loopback=True)

            print(f"system audio: {loopback.name}", flush=True)

            recognizer = acquire_recognizer(BASE_DIR, on_load=self._announce_loading)

            with loopback.recorder(
                samplerate=settings.system_rate,
                channels=settings.system_channels,
                blocksize=samples,
            ) as recorder:
                self._mark_opened("channel.system")

                def read() -> np.ndarray:
                    audio = recorder.record(numframes=samples)
                    data = np.asarray(audio, dtype=np.float32)

                    if data.ndim > 1:
                        return data.mean(axis=1)

                    return data

                self._pump(read, settings.system_rate, "system", recognizer)
        except Exception as exc:
            self._fail("channel.system", exc)
        finally:
            self._finalize(recognizer, settings.system_rate, "system")

            if ole32 is not None:
                try:
                    ole32.CoUninitialize()
                except Exception:
                    pass

    # ----------------------------------------------------------- recognition

    def _pump(
        self,
        read: Callable[[], np.ndarray],
        rate: int,
        speaker: str,
        recognizer,
    ) -> None:
        pending_id: str | None = None
        last_text = ""
        stats = self._stats[speaker]

        while not self._stop.is_set():
            started = time.perf_counter()
            cpu_started = time.process_time()
            audio = read()
            read_done = time.perf_counter()

            # Leak gate (passport, section 10): a microphone block that cannot be
            # speech of this channel is replaced with zeros. Zeros, not a skipped
            # block: the recogniser has to see silence, otherwise phrase end
            # detection never fires.
            rms = float(np.sqrt(np.mean(np.square(audio)))) if audio.size else 0.0
            level_db = float(20.0 * np.log10(rms)) if rms > 0.0 else -200.0

            with self._lock:
                self._levels[speaker] = level_db

            gated = self._is_leak_block(speaker, level_db)

            if gated:
                with self._lock:
                    self._suppressed += 1

                audio = np.zeros_like(audio)

            recognizer.accept_audio(rate, audio)
            accept_done = time.perf_counter()

            text = recognizer.get_text()
            text_done = time.perf_counter()
            cpu_done = time.process_time()

            if self._settings.metrics:
                read_ms = (read_done - started) * 1000

                with self._lock:
                    stats["blocks"] += 1
                    stats["read"].append(read_ms)
                    stats["accept"].append((accept_done - read_done) * 1000)
                    stats["text"].append((text_done - accept_done) * 1000)
                    stats["cpu"].append((cpu_done - cpu_started) * 1000)
                    # Reading a block returns earlier than its duration when the
                    # audio already piled up in the device buffer: the difference
                    # is the buffer depth at read time.
                    stats["queue"].append(max(0.0, self._block_ms - read_ms))

            self._update_activity(speaker, 0.0 if gated else rms)

            if text != last_text:
                if pending_id is None:
                    pending_id = self._next_id(speaker)

                self._emit(transcript(speaker, text, self._elapsed(), False, pending_id))
                last_text = text

            if recognizer.is_endpoint():
                if text.strip():
                    if pending_id is None:
                        pending_id = self._next_id(speaker)

                    self._emit(
                        transcript(speaker, text.strip(), self._elapsed(), True, pending_id)
                    )

                recognizer.reset()
                last_text = ""
                pending_id = None

        self._set_activity(speaker, False)

    def _finalize(self, recognizer, rate: int, speaker: str) -> None:
        if recognizer is not None:
            try:
                text = recognizer.finish(rate)

                if text.strip():
                    self._emit(
                        transcript(
                            speaker,
                            text.strip(),
                            self._elapsed(),
                            True,
                            self._next_id(speaker),
                        )
                    )
            except Exception as exc:
                print(f"finalise {speaker}: {exc}", file=sys.stderr, flush=True)

        self._set_activity(speaker, False)

    # -------------------------------------------------------------- activity

    def _is_leak_block(self, speaker: str, level_db: float) -> bool:
        """Can this block be speech of its channel (passport, section 10).

        The headphone to microphone leak sits a constant -36 dB below the system
        channel, while speech does not depend on the system channel at all. An
        absolute threshold cannot help: quiet speech and the leak overlap.
        """
        settings = self._settings

        if speaker != "mic" or not settings.gate_enabled:
            return False

        # Absolute silence: below the threshold there is no speech in the channel.
        if level_db < settings.gate_silence_db:
            return True

        with self._lock:
            system_db = self._levels["system"]

        if system_db <= settings.gate_system_db:
            return False

        # A loud microphone block is never dropped: it is certainly voice, even
        # if the other side is louder at that moment.
        return (
            level_db < system_db - settings.gate_margin_db
            and level_db < settings.gate_voice_floor_db
        )

    def _update_activity(self, speaker: str, rms: float) -> None:
        now = time.monotonic()

        threshold_in = self._settings.threshold
        threshold_out = threshold_in * self._settings.release_ratio

        state = self._activity[speaker]
        target = state["active"]

        if not state["active"] and rms > threshold_in:
            target = True
        elif state["active"] and rms < threshold_out:
            target = False

        if target != state["candidate"]:
            state["candidate"] = target
            state["since"] = now

        if state["candidate"] != state["active"]:
            if now - state["since"] >= self._settings.min_duration:
                state["active"] = state["candidate"]
                self._emit(activity(speaker, state["active"]))

    def _set_activity(self, speaker: str, active: bool) -> None:
        state = self._activity[speaker]

        if state["active"] == active:
            return

        state["active"] = active
        state["candidate"] = active
        state["since"] = time.monotonic()
        self._emit(activity(speaker, active))

    # --------------------------------------------------------------- metrics

    def _metrics_loop(self) -> None:
        while not self._stop.wait(METRICS_INTERVAL):
            self._print_metrics(final=False)

    def _print_metrics(self, final: bool) -> None:
        block_ms = self._block_ms
        prefix = "TOTAL" if final else "METRIC"

        for speaker, label in (("mic", "me"), ("system", "other")):
            if speaker == "mic" and self._channels == "system":
                continue
            if speaker == "system" and self._channels == "mic":
                continue

            with self._lock:
                blocks = int(self._stats[speaker]["blocks"])
                read = list(self._stats[speaker]["read"])
                accept = list(self._stats[speaker]["accept"])
                text = list(self._stats[speaker]["text"])
                cpu = list(self._stats[speaker]["cpu"])
                queue_depth = list(self._stats[speaker]["queue"])
                suppressed = int(self._suppressed)

            if blocks == 0 or not read:
                continue

            lost = self._mic_overflow if speaker == "mic" else self._warnings.count
            processing = [a + t for a, t in zip(accept, text)]

            # Reading a block means waiting for the audio itself, not engine work:
            # only recognition and the device buffer depth take part in the
            # lag verdict (the depth grows when the engine cannot keep up).
            behind = (
                self._percentile(processing, 95) > block_ms * 0.9
                or self._percentile(queue_depth, 95) > block_ms * 0.5
            )
            verdict = "behind" if behind else "keeps up"
            load = self._percentile(processing, 50) / block_ms * 100

            print(
                f"[{prefix}] {label}: block {block_ms:.0f} ms | "
                f"read {self._triple(read)} | "
                f"recognise {self._triple(processing)} "
                f"(accept {self._triple(accept)}, text {self._triple(text)}) | "
                f"queue {self._triple(queue_depth)} | "
                f"CPU {sum(cpu) / len(cpu) / block_ms * 100:.0f}% | "
                f"load {load:.0f}% | {verdict} | lost {lost} | "
                f"gated {suppressed if speaker == 'mic' else 0}",
                flush=True,
            )

    @staticmethod
    def _percentile(values: list[float], percent: float) -> float:
        if not values:
            return 0.0

        ordered = sorted(values)
        index = min(len(ordered) - 1, int(round((percent / 100) * (len(ordered) - 1))))

        return ordered[index]

    def _triple(self, values: list[float]) -> str:
        """p50 / p95 / max in milliseconds."""
        return (
            f"{self._percentile(values, 50):.0f}/"
            f"{self._percentile(values, 95):.0f}/"
            f"{max(values):.0f}"
        )


# ------------------------------------------------------------------ console


def print_message(message: Message) -> None:
    kind = message.get("type")

    if kind == "transcript":
        label = SPEAKER_LABEL.get(str(message.get("speaker")), "?")
        mark = "[FINAL] " if message.get("final") else ""
        print(f"[{label}] {mark}{message.get('text', '')}", flush=True)
        return

    if kind == "activity":
        label = SPEAKER_LABEL.get(str(message.get("speaker")), "?")
        state = "speaking" if message.get("active") else "silent"
        print(f"[{label}] {state}", flush=True)
        return

    if kind == "status":
        print(f"[STATUS] {message.get('message', '')}", flush=True)
        return

    if kind == "error":
        print(f"[ERROR] {message.get('message', '')}", flush=True)


def run_console(seconds: float | None, channels: str = "both") -> int:
    out: queue.Queue[Message] = queue.Queue()
    settings = load_settings()
    engine = CaptureEngine(out, settings, channels)

    if settings.metrics:
        before = process_rss_mb()
        if before is not None:
            print(f"[METRIC] RSS before start: {before:.0f} MB", flush=True)

    print(f"Starting recognition, channels: {channels}.", flush=True)
    print("Microphone: me, system audio: other. Ctrl+C stops.", flush=True)

    engine.start()
    deadline = None if seconds is None else time.monotonic() + seconds

    try:
        while True:
            if deadline is not None and time.monotonic() >= deadline:
                break

            try:
                message = out.get(timeout=0.2)
            except queue.Empty:
                continue

            print_message(message)
    except KeyboardInterrupt:
        print("\nStopping...", flush=True)
    finally:
        engine.stop()

        if settings.metrics:
            after = process_rss_mb()
            if after is not None:
                print(f"[METRIC] RSS after stop: {after:.0f} MB", flush=True)

    print("Finished.", flush=True)
    return 0


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Audio Notes two channel capture")
    parser.add_argument(
        "--seconds",
        type=float,
        default=None,
        help="limit the duration, seconds",
    )
    parser.add_argument(
        "--channels",
        choices=("both", "mic", "system"),
        default="both",
        help="which channels to capture: both, microphone only or system audio only",
    )
    parser.add_argument(
        "--lang",
        default="",
        help="language of the messages: ru or en",
    )
    return parser.parse_args()


def main() -> int:
    from i18n import normalize_lang, set_lang

    args = parse_args()
    set_lang(normalize_lang(args.lang))

    return run_console(args.seconds, args.channels)


if __name__ == "__main__":
    raise SystemExit(main())
