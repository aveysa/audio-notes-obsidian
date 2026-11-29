"""Тексты сообщений Python на двух языках.

Логи (print в консоль) всегда английские: по ним ведут диагностику, язык
интерфейса на них не влияет. Здесь только то, что видит пользователь:
статусы, ошибки каналов, подсказки замеров и отказы правки настроек.
"""

from __future__ import annotations

LANG_RU = "ru"
LANG_EN = "en"
DEFAULT_LANG = LANG_RU

_LANG = DEFAULT_LANG

TEXTS: dict[str, dict[str, str]] = {
    # Статусы работы
    "status.preparing": {"ru": "Подготовка…", "en": "Preparing…"},
    "status.loading": {"ru": "Загрузка моделей…", "en": "Loading models…"},
    "status.recording": {"ru": "Идёт запись", "en": "Recording"},

    # Имена каналов в сообщениях об ошибках
    "channel.mic": {"ru": "Микрофон", "en": "Microphone"},
    "channel.system": {"ru": "Системный звук", "en": "System audio"},
    "channel.channels": {"ru": "Аудиоканалы", "en": "Audio channels"},

    # Ошибки движка и сервера
    "error.channel_text": {"ru": "{channel}: {text}", "en": "{channel}: {text}"},
    "error.channels_timeout": {
        "ru": "не открылись за {seconds:.0f} с",
        "en": "did not open within {seconds:.0f} s",
    },
    "error.already_recording": {"ru": "Запись уже идёт", "en": "Recording is already running"},
    "error.unknown_command": {"ru": "Неизвестная команда: {command}", "en": "Unknown command: {command}"},
    "error.client_busy": {
        "ru": "Уже есть подключённый клиент",
        "en": "A client is already connected",
    },
    "error.bad_message": {"ru": "Некорректное сообщение", "en": "Invalid message"},
    "error.not_object": {"ru": "Ожидался объект JSON", "en": "A JSON object was expected"},
    "error.engine_start": {"ru": "Ошибка запуска: {text}", "en": "Start failed: {text}"},
    "error.com_init": {
        "ru": "Ошибка инициализации COM: {code}",
        "en": "COM initialisation failed: {code}",
    },
    "error.no_output_device": {
        "ru": "Не найдено устройство вывода звука Windows.",
        "en": "No Windows output device found.",
    },
    "error.port_busy": {
        "ru": "Не удалось занять {host}:{port}: {text}",
        "en": "Could not bind {host}:{port}: {text}",
    },
    "error.device_not_found": {
        "ru": "не найдено устройство записи по имени «{name}»",
        "en": "no recording device matching \"{name}\"",
    },
    "error.config_missing": {
        "ru": "не найден файл настроек: {path}",
        "en": "settings file not found: {path}",
    },
    "error.unknown_model": {
        "ru": "неизвестная модель распознавания: {model}",
        "en": "unknown recognition model: {model}",
    },
    "error.model_missing": {
        "ru": "не найден model.onnx в папке: {path}",
        "en": "model.onnx not found in the folder: {path}",
    },
    "error.tokens_missing": {
        "ru": "не найден файл tokens.txt: {path}",
        "en": "tokens.txt not found: {path}",
    },

    # Замеры
    "measure.mic_silence": {
        "ru": "Тишина {seconds:.0f} с: молчите",
        "en": "Silence for {seconds:.0f} s: stay quiet",
    },
    "measure.mic_speech": {
        "ru": "Говорите {seconds:.0f} с: обычным голосом",
        "en": "Speak for {seconds:.0f} s in your normal voice",
    },
    "measure.system_wait": {
        "ru": "Включите звук собеседника: ждём до {seconds:.0f} с",
        "en": "Play the other side audio: waiting up to {seconds:.0f} s",
    },
    "measure.system_recording": {
        "ru": "Звук есть, пишем {seconds:.0f} с",
        "en": "Audio detected, recording {seconds:.0f} s",
    },
    "measure.no_mic_device": {"ru": "не найдено устройство записи", "en": "no recording device found"},
    "measure.no_mic_data": {
        "ru": "нет данных микрофона: не удалось записать речь",
        "en": "no microphone data: nothing was recorded",
    },
    "measure.no_speech": {
        "ru": "речь не обнаружена: микрофон не поднялся выше тишины больше чем на 15 дБ",
        "en": "no speech detected: the microphone stayed within 15 dB of the noise floor",
    },
    "measure.no_sound": {
        "ru": "звука в системе не было: включите видео или встречу и повторите",
        "en": "no system audio was detected: play some audio and repeat",
    },
    "measure.low_blocks": {
        "ru": "звук слишком тихий для настройки: прибавьте громкость и повторите",
        "en": "audio is too quiet for calibration: turn the volume up and repeat",
    },
    "measure.too_quiet": {
        "ru": "звук в системе слишком тихий для настройки ({level:.0f} dBFS): прибавьте громкость и повторите",
        "en": "system audio is too quiet for calibration ({level:.0f} dBFS): turn the volume up and repeat",
    },
    "measure.leak_loud": {
        "ru": "протечка слишком громкая: микрофон ниже системного канала всего на {ratio:.0f} дБ. "
              "Каналы не разделить — проверьте гарнитуру и разъём",
        "en": "the leak is too loud: the microphone is only {ratio:.0f} dB below the system channel. "
              "The channels cannot be separated — check the headset and the jack",
    },
    "measure.no_output": {
        "ru": "не найдено устройство вывода звука Windows",
        "en": "no Windows output device found",
    },
    "measure.device_fallback": {
        "ru": "{error} — беру устройство по умолчанию",
        "en": "{error} — using the default device",
    },
    "measure.system_device_fallback": {
        "ru": "не найдено устройство «{name}» — беру устройство по умолчанию",
        "en": "device \"{name}\" not found — using the default one",
    },

    # Правка настроек
    "apply.bad_json": {"ru": "некорректный JSON: {text}", "en": "invalid JSON: {text}"},
    "apply.expect_values": {
        "ru": "ожидался объект {\"values\": {...}}",
        "en": "expected an object {\"values\": {...}}",
    },
    "apply.no_path": {
        "ru": "{path}: такого параметра нет в конфиге",
        "en": "{path}: no such setting in the config",
    },
    "apply.expect_bool": {"ru": "{path}: ожидалось true или false", "en": "{path}: true or false expected"},
    "apply.expect_int": {"ru": "{path}: ожидалось целое число", "en": "{path}: an integer expected"},
    "apply.expect_float": {"ru": "{path}: ожидалось число", "en": "{path}: a number expected"},
    "apply.expect_string": {
        "ru": "{path}: ожидалась строка или пусто",
        "en": "{path}: a string or empty expected",
    },
    "apply.unsupported": {
        "ru": "{path}: правка этого параметра не поддерживается",
        "en": "{path}: this setting cannot be edited",
    },
    "apply.not_saved": {"ru": "значения не сохранены", "en": "values were not saved"},
    "apply.config_missing": {
        "ru": "не найден файл настроек: {path}",
        "en": "settings file not found: {path}",
    },
}


def set_lang(lang: str) -> str:
    """Переключить язык. Неизвестный язык не меняет текущий."""
    global _LANG

    value = str(lang or "").strip().lower()

    if value in (LANG_RU, LANG_EN):
        _LANG = value

    return _LANG


def get_lang() -> str:
    return _LANG


def t(key: str, **params: object) -> str:
    """Текст по ключу на текущем языке. Неизвестный ключ возвращается как есть."""
    entry = TEXTS.get(key)

    if entry is None:
        return key

    template = entry.get(_LANG) or entry[DEFAULT_LANG]

    if not params:
        return template

    try:
        return template.format(**params)
    except (KeyError, ValueError, IndexError):
        return template


def normalize_lang(value: str | None) -> str:
    """Привести значение из аргументов или команды к известному языку."""
    candidate = str(value or "").strip().lower()

    return candidate if candidate in (LANG_RU, LANG_EN) else DEFAULT_LANG
