# Audio Notes for Obsidian

Local realtime transcription of two audio channels — microphone and system audio — into an Obsidian note you can edit while it records.

![Control panel in a note](docs/screenshots/panel.png)

Everything runs on your machine: no cloud, no paid APIs, no telemetry, and the audio is never written to disk. Only text reaches the note.

## What it does

- Recognises two sources separately: your microphone ("Me") and the Windows system audio ("Other"), so you always know who said what.
- Appends confirmed utterances to the note as `**(Me):**` and `**(O):**` blocks.
- Keeps the note editable during the session: manual edits are never overwritten.
- Shows partial text of both channels in a control panel above the note.
- Creates new session notes from a ribbon button.
- Has a settings window with every tuning value, two automatic measurements and manual editing.

Russian speech recognition (T-one, 8 kHz, Apache-2.0).

## Why two channels instead of speaker detection

Speaker diarisation guesses who is talking and gets it wrong on similar voices, short replies and crosstalk. Here the separation comes from the audio source: the microphone is you, the loopback stream is the other party. It cannot confuse the two.

The price is that the microphone must not pick up the headphones. That is the "leak" described below.

## Requirements

- Windows 10 64-bit (system audio capture uses WASAPI loopback).
- Obsidian 1.5 or newer, desktop only.
- Python 3.10 or newer.
- About 400 MB RAM while recording and 1 GB of disk with the model.
- A headset with a microphone is strongly recommended.

## Install

### 1. Get the code

```
git clone https://github.com/aveysa/audio-notes-obsidian.git
cd audio-notes-obsidian
```

### 2. Python environment

```
python -m venv .venv
.venv\Scripts\python -m pip install -r requirements.txt
```

### 3. Speech model

The model is not shipped with the repository; download it and unpack it into `models\t-one-russian`:

```
curl -L -o model.tar.bz2 https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-streaming-t-one-russian-2025-09-08.tar.bz2
tar -xf model.tar.bz2
move sherpa-onnx-streaming-t-one-russian-2025-09-08 models\t-one-russian
del model.tar.bz2
```

After that `models\t-one-russian` must contain `model.onnx`, `tokens.txt`, `LICENSE`, `README.md` and `0.wav`.

### 4. Settings file

```
copy config.example.json config.json
```

The defaults are the tested mode. `config.json` is yours: keep it out of version control, it holds device names and tuning values.

### 5. Build the plugin

```
cd plugin
npm install
npm run build
```

Then copy `main.js`, `manifest.json`, `styles.css` and `versions.json` into `<vault>\.obsidian\plugins\audio-notes-obsidian\`. `plugin\deploy.example.bat` does this for you once you set the `VAULT` path inside it.

### 6. Enable the plugin

Obsidian → Settings → Community plugins → enable **Audio Notes**.

In the plugin settings set **Project folder** to the folder you cloned: it contains `.venv`, `scripts` and `runtime`.

## First run

1. Open or create a note inside the folder set in **Notes folder**. The control panel appears above the text; notes outside that folder never get a panel.
2. Open Settings → **Configure recognition settings** and run both measurements:
   - **Measure microphone**: five seconds of silence, then ten seconds of speech in your normal voice.
   - **Measure headphones**: play some audio of the other party and let it run for ten seconds.
   Press **Save** afterwards. The values take effect on the next recording start.
3. Press **Start recording**.

![Recording panel](docs/screenshots/panel.png)

The same place is reached from the plugin settings tab, where the button opens the window:

![Plugin settings tab](docs/screenshots/plugin-settings.png)
![Configure recognition settings](docs/screenshots/settings.png)
## Using it

### Control panel

| Status | Meaning | Button |
|---|---|---|
| empty | not recording | enabled once the server is ready |
| Preparing… | start accepted, the channels are opening | disabled |
| Loading models… | the model is read from disk, first start only | disabled |
| Recording | capture is running | enabled, stops recording |
| Error | start or connection failure | per the server readiness |

`info` shows a compact state snapshot: Python process, port, channel, phase, models, the note being written to, the last error. `zap-off` is a panic stop.

### New note

The `audio-lines` ribbon button creates `YYYY-MM-DD <Other party><N>` inside the notes folder and opens it in the current tab. Templater applies its folder template if configured; a note about a missing template appears after three seconds. Creating a note while recording is refused, because a new note would close the session note.

### Language

The interface, the notices, the settings window and the messages coming from Python all follow **Interface language** in the plugin settings. The default is the Obsidian language when it is Russian or English. Command names in the palette and the ribbon tooltip update after Obsidian restarts.

### Tuning by hand

The settings window lists every value of `config.json` with a plain-language explanation, the current value and an editable one. Nothing is written until **Save**. See the passport for the meaning of each value.

## The leak: why the microphone can "hear" the headphones

In a combined 3.5 mm jack the headphone output and the headset microphone share a common wire. The signal from the output reaches the microphone input electrically, about 36 dB below the played sound, and a speech recogniser will happily turn that whisper into text — you get the same sentence twice, once as "Me" and once as "Other".

Audio Notes measures the leak and suppresses it: a microphone block that is far below the system channel is treated as silence. The rule, its margins and the measurements behind it are in the passport, section 10.

If the leak is loud — say less than 20 dB below the system channel — the measurement refuses to calibrate and asks you to check the headset and the jack. In that case a USB sound card or separate microphone and headphones without a shared wire is the reliable fix.

## Use cases

- a one-to-one session with a client, where the note must stay editable;
- an interview or a call with a colleague;
- a lecture or a video where you only need the far side transcribed;
- dictating to yourself, with the microphone channel only.

## Known limitations

- Windows only.
- Two participants at most: separation is by source, not by voice.
- The model is narrowband, 8 kHz; quality depends on diction and background noise.
- No audio recording: the vault gets text only.
- Russian and English interface, Russian recognition.

## Privacy

The project processes speech. Everything runs locally: no network calls except the local WebSocket on `127.0.0.1`, no telemetry, no audio written to disk. If you record other people, obtaining consent and complying with your local data protection law is your responsibility. This is not a medical device.

## Documentation

- [`docs/passport.md`](docs/passport.md) — the full design document: architecture, protocol, measurements, gate rules, acceptance criteria.
- [`docs/passport.ru.md`](docs/passport.ru.md) — the same in Russian.
- [`README.ru.md`](README.ru.md) — Russian readme.

## License

MIT, see [`LICENSE`](LICENSE). Third-party components and the speech model licenses are listed in [`THIRD-PARTY.md`](THIRD-PARTY.md).
