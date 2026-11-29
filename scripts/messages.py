"""Audio Notes protocol messages (passport, section 9)."""

from __future__ import annotations

from typing import Any

Message = dict[str, Any]


def status(text: str) -> Message:
    return {"type": "status", "message": text}


def error(text: str) -> Message:
    return {"type": "error", "message": text}


def activity(speaker: str, active: bool) -> Message:
    return {"type": "activity", "speaker": speaker, "active": active}


def transcript(
    speaker: str,
    text: str,
    timestamp: float,
    final: bool,
    uid: str,
) -> Message:
    return {
        "type": "transcript",
        "speaker": speaker,
        "text": text,
        "timestamp": int(timestamp),
        "final": final,
        "id": uid,
    }
