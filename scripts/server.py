#!/usr/bin/env python3
"""Audio Notes local WebSocket server.

Accepts plugin commands on ws://127.0.0.1:8765, drives the two audio channels
and streams recognition results back.

Wire protocol: passport, section 9.

Start:
    python server.py --demo   # synthetic replies, no audio and no models
    python server.py          # capture both channels

Invariants (passport, section 12):
    - the WebSocket is never touched from worker threads: results go through a
      thread safe queue.Queue and are sent by the asyncio loop;
    - the PID is written to runtime/ano.pid inside the project folder;
    - with no client for IDLE_TIMEOUT seconds the process exits by itself;
    - after stop the process keeps waiting: only capture and recognisers are
      finished, the client gets an empty status and ready;
    - stop state is reset: every start creates a fresh engine.

Statuses:
    ""          - not recording, no new fragments will arrive;
    "Preparing" - start accepted, the channels are still opening;
    "Recording" - published by the engine once capture really runs.
The ready message means the server can accept start.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import os
import queue
import secrets
import threading
import time
from http import HTTPStatus
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, urlparse

from i18n import get_lang, normalize_lang, set_lang, t
from messages import activity, error, status, transcript
from websockets.asyncio.server import ServerConnection, serve
from websockets.exceptions import ConnectionClosed

# ---------------------------------------------------------------- constants

HOST = "127.0.0.1"
PORT = 8765

BASE_DIR = Path(__file__).resolve().parent.parent
RUNTIME_DIR = BASE_DIR / "runtime"
PID_FILE = RUNTIME_DIR / "ano.pid"

IDLE_TIMEOUT = 10.0
# How often we check that the engine is still alive (a channel failure stops it).
ENGINE_POLL = 0.5
QUEUE_POLL = 0.05
STOP_JOIN_TIMEOUT = 5.0
FLUSH_TIMEOUT = 2.0

# Queue marker: everything before it has already been sent to the client.
FLUSH_KEY = "__flush__"

Message = dict[str, Any]


def log(text: str) -> None:
    """One console line with a timestamp. Logs are always English."""
    print(f"[{time.strftime('%H:%M:%S')}] {text}", flush=True)


# ---------------------------------------------------------------- messages


def ready() -> Message:
    """The server can accept start: no fragments are pending, the last run is closed."""
    return {"type": "ready"}


# ---------------------------------------------------------------- engines


class Engine:
    """Source of results. Runs in a separate thread."""

    def start(self) -> None:
        raise NotImplementedError

    def stop(self) -> None:
        raise NotImplementedError

    def is_running(self) -> bool:
        """Is capture running. False means the engine stopped by itself (channel failure)."""
        return True

    @property
    def failed(self) -> bool:
        """The stop was caused by a channel error, not by the stop command."""
        return False


DEMO_DIALOG_RU: tuple[tuple[str, str], ...] = (
    ("mic", "Здравствуйте, давайте начнём"),
    ("system", "Здравствуйте, я готов"),
    ("mic", "Расскажите, что вас привело"),
    ("system", "В последнее время мне трудно сосредоточиться на работе"),
    ("mic", "Когда это началось"),
)

DEMO_DIALOG_EN: tuple[tuple[str, str], ...] = (
    ("mic", "Hello, let us start"),
    ("system", "Hello, I am ready"),
    ("mic", "Tell me what brought you here"),
    ("system", "Lately it is hard for me to focus at work"),
    ("mic", "When did it start"),
)


class DemoEngine(Engine):
    """Synthetic replies to test the panel and note insertion."""

    PARTIAL_DELAY = 0.25
    PAUSE = 0.6

    def __init__(self, out: queue.Queue[Message]) -> None:
        self._out = out
        self._stop = threading.Event()
        self._thread = threading.Thread(
            target=self._run,
            name="DemoEngine",
            daemon=True,
        )
        self._started_at = 0.0
        self._counter = 0
        self._dialog = DEMO_DIALOG_EN if get_lang() == "en" else DEMO_DIALOG_RU

    def start(self) -> None:
        self._started_at = time.monotonic()
        self._thread.start()

    def stop(self) -> None:
        self._stop.set()
        self._thread.join(timeout=STOP_JOIN_TIMEOUT)

    # -------------------------------------------------------------- internals

    def _elapsed(self) -> float:
        return time.monotonic() - self._started_at

    def _next_id(self, speaker: str) -> str:
        self._counter += 1
        return f"{speaker}-{self._counter}"

    def _emit(self, message: Message) -> None:
        self._out.put(message)

    def _run(self) -> None:
        # Capture is open - only from this moment the state is "Recording".
        self._emit(status(t("status.recording")))

        for speaker, text in self._dialog:
            if self._stop.is_set():
                return

            uid = self._next_id(speaker)
            words = text.split()
            shown: list[str] = []

            self._emit(activity(speaker, True))

            for word in words:
                if self._stop.is_set():
                    self._finish_line(speaker, shown, uid)
                    return

                shown.append(word)
                self._emit(
                    transcript(
                        speaker=speaker,
                        text=" ".join(shown),
                        timestamp=self._elapsed(),
                        final=False,
                        uid=uid,
                    )
                )
                time.sleep(self.PARTIAL_DELAY)

            self._finish_line(speaker, shown, uid)

            if self._stop.is_set():
                return

            time.sleep(self.PAUSE)

    def _finish_line(self, speaker: str, words: list[str], uid: str) -> None:
        text = " ".join(words).strip()
        if not text:
            return

        self._emit(
            transcript(
                speaker=speaker,
                text=text,
                timestamp=self._elapsed(),
                final=True,
                uid=uid,
            )
        )
        self._emit(activity(speaker, False))


def create_engine(out: queue.Queue[Message], demo: bool) -> Engine:
    if demo:
        return DemoEngine(out)

    # Real capture: imported inside the function so --demo does not pull audio.
    from engine import CaptureEngine

    return CaptureEngine(out)


def release_models() -> None:
    """Free the recognition models (called when the socket closes)."""
    from recognizer import release_models as release

    release()


# ---------------------------------------------------------------- PID file


def write_pid() -> None:
    RUNTIME_DIR.mkdir(parents=True, exist_ok=True)
    PID_FILE.write_text(str(os.getpid()), encoding="utf-8")
    log(f"PID {os.getpid()} written to {PID_FILE}")


def remove_pid() -> None:
    try:
        PID_FILE.unlink()
    except FileNotFoundError:
        return
    except OSError as exc:
        log(f"could not remove the PID file: {exc}")


# ---------------------------------------------------------------- server


class AudioNotesServer:
    def __init__(self, demo: bool, token: str = "") -> None:
        self._demo = demo
        self._token = token
        self._out: queue.Queue[Message] = queue.Queue()
        self._engine: Engine | None = None
        self._monitor: asyncio.Task[None] | None = None
        self._recording = False
        self._client: ServerConnection | None = None
        self._last_client_at = time.monotonic()
        self._finished = asyncio.Event()
        self._flush_event = asyncio.Event()

    # -------------------------------------------------------------- protection

    def guard(self, connection: ServerConnection, request: Any) -> Any:
        """Reject a connection with a wrong token when a token is set."""
        if not self._token:
            return None

        path = getattr(request, "path", "") or ""
        supplied = parse_qs(urlparse(path).query).get("token", [""])[0]

        if secrets.compare_digest(supplied, self._token):
            return None

        log("connection rejected: bad token")
        return connection.respond(HTTPStatus.UNAUTHORIZED, "unauthorized\n")

    # ---------------------------------------------------------------- client

    async def handler(self, connection: ServerConnection) -> None:
        if self._client is not None:
            await connection.send(
                json.dumps(error(t("error.client_busy")), ensure_ascii=False)
            )
            await connection.close()
            return

        self._client = connection
        self._last_client_at = time.monotonic()
        self._drain_queue()
        log("client connected")

        pump = asyncio.create_task(self._pump(connection))

        if not self._recording:
            self._send(ready())

        try:
            async for raw in connection:
                self._last_client_at = time.monotonic()
                await self._handle_command(str(raw))
        except ConnectionClosed:
            pass
        finally:
            pump.cancel()
            if self._client is connection:
                self._client = None
                self._last_client_at = time.monotonic()
            log("client disconnected")
            await self._stop_engine(announce=False)
            release_models()

    async def _pump(self, connection: ServerConnection) -> None:
        while True:
            message = self._take_message()
            if message is None:
                await asyncio.sleep(QUEUE_POLL)
                continue

            if message.get(FLUSH_KEY):
                self._flush_event.set()
                continue

            try:
                await connection.send(json.dumps(message, ensure_ascii=False))
            except ConnectionClosed:
                self._flush_event.set()
                return

    async def _flush(self) -> None:
        """Wait until the sending loop has handed everything to the client."""
        if self._client is None:
            return

        self._flush_event.clear()
        self._out.put({FLUSH_KEY: True})

        try:
            await asyncio.wait_for(self._flush_event.wait(), timeout=FLUSH_TIMEOUT)
        except asyncio.TimeoutError:
            log(f"queue did not drain within {FLUSH_TIMEOUT:.1f} s")

    async def _handle_command(self, raw: str) -> None:
        try:
            message = json.loads(raw)
        except json.JSONDecodeError:
            log(f"invalid JSON: {raw!r}")
            self._send(error(t("error.bad_message")))
            return

        if not isinstance(message, dict):
            self._send(error(t("error.not_object")))
            return

        kind = message.get("type")

        if kind == "start":
            await self.start_session()
        elif kind == "stop":
            await self._stop_engine(announce=True)
        elif kind == "set_lang":
            self._apply_lang(message.get("lang"))
            log(f"language set to {get_lang()}")
        elif kind == "shutdown":
            await self._stop_engine(announce=False)
            await self._flush()
            log("shutdown command: leaving")
            self._finished.set()
        else:
            log(f"unknown command: {kind!r}")
            self._send(error(t("error.unknown_command", command=kind)))

    def _apply_lang(self, value: Any) -> None:
        """Switch the language of the messages Python sends to the plugin."""
        set_lang(normalize_lang(str(value or "")))

    # ----------------------------------------------------------------- queue

    def _take_message(self) -> Message | None:
        try:
            return self._out.get_nowait()
        except queue.Empty:
            return None

    def _drain_queue(self) -> None:
        while self._take_message() is not None:
            pass

    def _send(self, message: Message) -> None:
        self._out.put(message)

    # ---------------------------------------------------------------- session

    async def start_session(self) -> None:
        if self._recording:
            self._send(error(t("error.already_recording")))
            return

        try:
            engine = create_engine(self._out, self._demo)
        except RuntimeError as exc:
            log(str(exc))
            self._send(error(str(exc)))
            return

        self._engine = engine
        self._recording = True

        # "Preparing" - the channels are still opening. "Recording" is published
        # by the engine itself once capture really runs.
        self._send(status(t("status.preparing")))

        try:
            engine.start()
        except Exception as exc:  # noqa: BLE001 — the engine must not take the server down
            self._engine = None
            self._recording = False
            log(f"engine start failed: {exc}")
            self._send(error(t("error.engine_start", text=exc)))
            self._send(ready())
            return

        log("session started")

        # The engine may stop by itself (a channel is gone); the session must be
        # closed, otherwise the panel stays in "Recording" until a manual stop.
        self._monitor = asyncio.create_task(self._watch_engine(engine))

    async def _watch_engine(self, engine: Engine) -> None:
        while True:
            await asyncio.sleep(ENGINE_POLL)

            if self._engine is not engine:
                return

            if engine.is_running():
                continue

            reason = "channel failure" if engine.failed else "engine finished"
            log(f"engine stopped by itself: {reason}")

            # Drop the reference before stopping: otherwise _stop_engine would
            # cancel the very task it is running in.
            self._monitor = None
            await self._stop_engine(announce=True)
            return

    async def _stop_engine(self, announce: bool) -> None:
        """Stop capture. New fragments are refused from the first line on.

        announce=True sends an empty status at once and ready after finalisation:
        the panel learns that recording is over before the recognisers flush.
        """
        if self._monitor is not None:
            self._monitor.cancel()
            self._monitor = None

        engine = self._engine
        self._engine = None
        self._recording = False

        if engine is None:
            if announce:
                self._send(ready())
            return

        if announce:
            self._send(status(""))

        await asyncio.to_thread(engine.stop)
        log("engine stopped")

        if announce:
            self._send(ready())

    # ---------------------------------------------------------------- startup

    async def _watchdog(self) -> None:
        while not self._finished.is_set():
            await asyncio.sleep(1.0)

            if self._client is not None:
                continue

            idle = time.monotonic() - self._last_client_at
            if idle <= IDLE_TIMEOUT:
                continue

            log(f"no client for {idle:.0f} s, exiting")
            self._finished.set()
            return

    async def run(self) -> int:
        write_pid()

        try:
            async with serve(
                self.handler,
                HOST,
                PORT,
                process_request=self.guard if self._token else None,
            ) as server:
                log(f"listening on ws://{HOST}:{PORT}")
                if self._token:
                    log("token required")
                else:
                    log("WARNING: no token set, any local connection is accepted")
                watchdog = asyncio.create_task(self._watchdog())

                try:
                    await self._finished.wait()
                finally:
                    watchdog.cancel()
                    await self._stop_engine(announce=False)
                    release_models()
                    server.close()
                    await server.wait_closed()
        except OSError as exc:
            log(f"could not bind {HOST}:{PORT}: {exc}")
            return 1
        finally:
            remove_pid()

        log("server stopped")
        return 0


# --------------------------------------------------------------------- CLI


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Audio Notes local WebSocket server",
    )
    parser.add_argument(
        "--demo",
        action="store_true",
        help="synthetic replies instead of audio capture",
    )
    parser.add_argument(
        "--token",
        default="",
        help="connection secret: ws://127.0.0.1:8765/?token=...",
    )
    parser.add_argument(
        "--lang",
        default="",
        help="language of the messages sent to the plugin: ru or en",
    )
    return parser.parse_args()


def main() -> int:
    args = parse_args()

    set_lang(normalize_lang(args.lang))

    if args.demo:
        log("--demo mode: synthetic replies, audio is not used")
    else:
        log("capture mode: microphone and system audio")

    server = AudioNotesServer(demo=args.demo, token=args.token)

    try:
        return asyncio.run(server.run())
    except KeyboardInterrupt:
        log("interrupted by the user")
        return 0


if __name__ == "__main__":
    raise SystemExit(main())
