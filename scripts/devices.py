"""Look up capture devices by name.

The module deliberately does not import sounddevice at module level: measure.py
needs it only when a measurement actually starts, while --dump must stay fast.
"""

from __future__ import annotations

from i18n import t


def resolve_input_device(name: str | None) -> int | None:
    """Index of the recording device matching a name substring.

    A substring, not a full name: the Windows driver truncates long names
    (MME keeps 31 characters), so an exact match is not reliable.
    """
    if name is None:
        return None

    key = str(name).strip().lower()
    if not key:
        return None

    import sounddevice as sd

    matches = [
        index
        for index, device in enumerate(sd.query_devices())
        if device["max_input_channels"] > 0 and key in str(device["name"]).lower()
    ]

    if not matches:
        raise RuntimeError(t("error.device_not_found", name=name))

    # One device is visible in several host APIs: prefer the default one.
    default_api = sd.default.hostapi
    for index in matches:
        if sd.query_devices(index)["hostapi"] == default_api:
            return index

    return matches[0]
