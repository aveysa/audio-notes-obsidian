# Audio Notes project passport

**Version:** 1.0
**Status:** published version, a snapshot of the master copy taken 2026-11-29.
**Russian version:** [passport.ru.md](passport.ru.md)

---

## 1. Purpose

A local system that transcribes two audio sources live into an Obsidian note which stays editable while the session records.

Sources:

- the computer microphone — the "me" side;
- Windows system audio (loopback) — the other party.

The two sides are separated **by audio source**, not by voice: the system does not detect who is speaking, it knows where the sound came from. There is no diarisation and none is planned.

Main scenarios: a session with a client, an interview, a one-to-one call, a lecture, dictating to yourself. The interface wording is neutral; therapy is one scenario among many.

The requirement that shapes the whole design: the system processes two independent sources and at the same time does not get in the way of editing the document by hand during the session.

## 2. Environment

- Windows 10, 64 bit.
- 8 GB RAM, Intel Core i3-8130U, 2 cores / 4 threads.
- Python 3.10+, a virtual environment `.venv` inside the project folder.
- Obsidian 1.5+ desktop.
- Primary recognition language: Russian.

## 3. Functional requirements

1. Recognise speech in real time.
2. Capture the microphone and Windows system audio.
3. Separate the participants by audio source.
4. Insert confirmed utterances into the Obsidian note.
5. Allow the note to be edited while recording.
6. Never damage or overwrite manual edits.
7. Work locally, without paid or cloud services.
8. Show the current partial text of both channels in the panel.
9. Allow the user to stop all working processes manually.
10. Create a new session note from a button in the Obsidian ribbon.
11. Provide a two-language interface, Russian and English.

## 4. Architecture

Obsidian + a TypeScript plugin + Python + a local WebSocket.

### 4.1. Components

| Component | Role |
|---|---|
| `plugin\main.ts` | Session lifecycle, panels, launching Python, settings window, plugin settings |
| `plugin\panel.ts` | Control panel inside the note |
| `plugin\measureModal.ts` | Recognition settings window |
| `plugin\strings.ts` | Interface strings in both languages |
| `scripts\server.py` | WebSocket server: commands, statuses, queue, PID, token, language mode |
| `scripts\engine.py` | Two channel capture, recognition, speech indicator, leak gate, metrics; also runs as a console program |
| `scripts\recognizer.py` | Per-session model cache, reading recognition settings |
| `scripts\devices.py` | Recording device lookup by name substring |
| `scripts\measure.py` | Snapshot and write of `config.json`, two calibration measurements |
| `scripts\messages.py` | Protocol messages shared by the server and the engine |
| `scripts\i18n.py` | Python message texts in both languages |
| `scripts\models\t_one.py` | T-one model loader and the recogniser stream wrapper |

### 4.2. Transport

`ws://127.0.0.1:8765`. Protocol — section 9. One connection serves the whole note session; commands repeat inside it.

## 5. Session lifecycle

### 5.1. Panel in the note

1. Criterion: the note is inside the folder from the plugin settings or in any of its subfolders. Comparison ignores case.
2. The panel is created automatically when such a note is opened. It is never created in notes outside the folder.
3. The panel does not start recording by itself: it holds buttons, a status and indicators.
4. The panel is created in every open note of the folder. Session data is shown only by the panel of the owner note; the others stay empty. The `info` and `zap-off` buttons work in any panel, "Start recording" shows a notice and does not start anything.
5. The button is disabled only in the owner note: during "Preparing" and from the moment "Stop recording" is pressed until the server sends the ready signal.
6. The panel is a DOM element in the content area of the note; it is never written into the file, its height is fixed, and it looks the same in editing and reading modes.

### 5.2. Creating a note

The `audio-lines` button in the left ribbon.

1. Name: `YYYY-MM-DD <Other party><N>`, where the number is the lowest free one among the notes of that date. Renaming a note frees its number.
2. Content comes from the Templater template assigned to the folder; the note is created with `vault.create()` and Templater applies the template on the file creation event.
3. It opens in the current tab. Recording does not start.
4. If the template has not been applied within 3 seconds, a notice is shown; the note stays.
5. Creating a note while recording is forbidden: a new note would close the owner note.
6. With an empty folder in the settings — a notice and a jump to the settings.

### 5.3. Start and stop

Recording starts only from the button or the matching command in the palette.

1. Check: no session is running; port 8765 is not taken.
2. The plugin launches `server.py` with a hidden window and passes a one-time token.
3. The server publishes "Preparing", then the engine opens both channels and publishes "Recording".
4. "Loading models" is published only on a real load, that is on the first start of the session. Later starts reuse the model from memory.

Stop:

1. Capture stops at once and no new audio is accepted.
2. The panel immediately gets an empty status; the button is still disabled.
3. The recognisers silently flush the tail, and the last confirmed fragments reach the note.
4. The worker threads finish; the process and the socket stay, the server waits.
5. After finalisation the ready signal arrives and the button re-enables.

Automatic stop: the note is closed, Obsidian is closed, the plugin is unloaded — the session ends; Python exits by itself after 10 seconds without a client.

A failed audio channel is also a stop: the engine stops capture by itself, the panel receives the full error text, then an empty status and the ready signal. The session never continues on one channel.

Autostart is forbidden: not when a note is opened, not when the plugin loads, not after a stop, not after a connection loss, not after Python exits by itself.

### 5.4. Several notes

The session is bound to a `TFile` object, not to a path string.

- Renaming and moving inside the folder neither break recording nor recreate the panel.
- Moving outside the folder stops recording with a notice.
- Deleting the owner note shows a notice and stops recording.
- One active session per application.

## 6. Working with the document

- The note that starts the session is pinned.
- Utterances are appended to the end of the document; the cursor position does not matter.
- Manual edits are preserved; previously inserted text is never rewritten.
- Partial text never reaches the note, only the panel.
- The two recognisers keep independent state.
- Insertion is sequential through a promise queue: the order in the document matches the order of arrival.
- Appending goes through `vault.process()`.

Utterance format:

```
**(Me):**
utterance text
```

```
**(O):**
utterance text
```

- The "me" label marks the microphone channel; the label of the other party comes from the "Other party name" setting and the block uses its first letter in upper case.
- Time is not written into the note; the timestamp stays in the protocol only.
- Empty utterances are not inserted.

## 7. Control panel

Three rows, pinned while scrolling:

```
[play] Start recording    Status: (empty)        [info] [zap-off]
<Other party>  [volume-2 / volume-x]   partial text, grey
Me             [mic / mic-off]         partial text, grey
```

Row 1: the recording button (`play` / `square`), the status, `info` — a state snapshot shown as a notice for 6 seconds, `zap-off` — panic stop with confirmation.

Statuses:

| Status | Meaning | Button |
|---|---|---|
| empty | not recording, no new fragments will arrive | enabled when the server is ready |
| Preparing… | start accepted, the channels are opening | disabled |
| Loading models… | the model is being read from disk | disabled |
| Recording | capture has really started | enabled, the action is stop |
| Error | connection or start failure | per the server ready signal |

Rules:

- "Recording" is published by Python once both channels are open.
- The speech indicator is driven by the block loudness with hysteresis, never by the recognition text.
- Indicators and partial text are reset on any transition out of recording.
- Partial text updates as recognition goes and never reaches the document.
- After a stop the panel stays and shows "Start recording".

## 8. Recognition settings window

The "Configure recognition settings" button in the plugin settings.

### 8.1. What it shows

The whole contents of `config.json`, line by line: the setting path, the value stored in the file (read only) and the editable value to be written. Under the path — a short explanation of the setting in plain words, in the interface language. Values produced by a measurement are highlighted.

Buttons: "Measure microphone", "Measure headphones", "Save", "Cancel". Nothing changes in the file until "Save" is pressed. New values take effect on the next recording start. Measurements are forbidden while recording: the devices are busy.

### 8.2. Microphone measurement

5 seconds of silence, then 10 seconds of speech.

| Setting | Formula |
|---|---|
| `audio.mic.device` | the actual name of the capture device |
| `gate.silence_db` | silence + 12 dB, limited to −65…−45 |
| `gate.voice_floor_db` | the greater of (silence + 6 dB) and (speech median − 5 dB), limited to −60…−20 |
| `activity.threshold` | speech peak − 12 dB, not below `silence_db`, not above −30 dBFS, converted to amplitude |

Speech counts as detected when the peak is at least 15 dB above silence and voiced blocks make up at least a fifth of all blocks. Otherwise the measurement reports "no speech detected" and nothing changes.

### 8.3. System channel measurement

The other party audio is played. Sound start is 3 consecutive blocks above −40 dBFS (the loopback noise floor reaches −56). Then 10 seconds of the system channel and the microphone are recorded together.

| Setting | Formula |
|---|---|
| `audio.system.device` | the actual name of the loopback device |
| `gate.system_db` | 10th percentile of the system channel − 10 dB, limited to −75…−40 |
| `gate.margin_db` | (system median − leak) − 8 dB, limited to 10…30 |

Refusals: no sound found, system median below −45 dBFS, leak closer than 20 dB to the system channel.

### 8.4. Writing values

`config.json` is written by Python: it checks the paths, converts the values to the original types, writes atomically and keeps the file byte for byte when nothing is edited. A bad value is rejected and the file stays untouched.

## 9. Transport protocol

### 9.1. Plugin to Python

```
{"type":"start"}
{"type":"stop"}
{"type":"shutdown"}
{"type":"set_lang","lang":"ru|en"}
```

### 9.2. Python to plugin

```
{"type":"status","message":"<text>"}
{"type":"ready"}
{"type":"error","message":"<text>"}
{"type":"activity","speaker":"mic|system","active":true}
{"type":"transcript","speaker":"mic|system","text":"...","timestamp":125,"final":true,"id":"..."}
```

Rules:

- `status` with an empty string means recording has stopped and no new fragments will arrive; it is sent right after `stop`, before finalisation.
- `ready` arrives on connect (when not recording), after finalisation following `stop`, and after an automatic stop caused by a channel failure. The absence of `ready` means recording cannot be started.
- `transcript` with `final:false` is partial text; the plugin sends it to the panel only.
- `timestamp` is seconds from the recording start and never reaches the note.
- `id` is a unique utterance identifier; repeated ids are dropped.
- Status and error texts are localised to the current language.

### 9.3. Connection protection

- The plugin generates a one-time token and passes it as `--token`; the connection goes to `ws://127.0.0.1:8765/?token=<value>`.
- The server compares the token in `process_request` and answers `401` without opening the WebSocket.
- A server started by hand without `--token` accepts any local connection and logs a warning.

## 10. Microphone leak gate

### 10.1. Cause

In a combined 3.5 mm jack the headphone output and the headset microphone share a common wire, so the output signal reaches the microphone input electrically. There is no acoustic coupling.

Measurements on the reference machine (in-ear headset, 3.5 mm jack, Windows 10):

| Condition | System channel | Microphone |
|---|---|---|
| Audio playing, user silent | median −31.6, peak −22.5 dBFS | median −76.6, peak −58.3 dBFS |
| User speaking, no audio | −188 (digital zero) | median of loud blocks −36.7, peak −26.3 dBFS |
| Silent room | — | −96 dBFS |

The leak sits a constant **−36 dB** below the system channel. An absolute threshold cannot separate it: the leak occupies −76…−58 and quiet speech −58…−50, the intervals overlap.

### 10.2. The rule

A microphone block is replaced with zeros when

```
mic < silence_db
or  (system > system_db  and  mic < system − margin_db  and  mic < voice_floor_db)
```

Defaults: `silence_db = −60`, `system_db = −55`, `margin_db = 20`, `voice_floor_db = −45`.

Zeros, not a skipped block: the recogniser has to see silence, otherwise phrase end detection never fires.

Margins on the reference machine: the leak is 7 dB below the cut-off line, the speech peak is 23 dB above it, and a block louder than −45 dBFS is never zeroed.

### 10.3. Devices

`audio.mic.device` and `audio.system.device` are substrings, not full names: the driver truncates long names. The actual names are printed to the log when capture starts; a missing device is a channel failure.

## 11. Metrics and performance

Working mode: block **600 ms**, capture **44100 Hz** (microphone) and **48000 Hz** (system), `num_threads = 1`.

| Mode | Read p50/p95/max, ms | Recognition p50/p95/max, ms | CPU of block time |
|---|---|---|---|
| Two channels | 477/498/683 | 122/210/262 | 40 % |
| Microphone only | 519/590/612 | 82/96/123 | 14 % |
| System only | 492/595/594 | 108/133/199 | 19 % |

Conclusions:

1. `get_text()` is effectively free; the time is spent in `accept_waveform` — feature extraction and CTC decoding.
2. Resampling is not the source of the cost: moving the system channel to 8000 Hz gained 5 % and lost quality, so the mode was rejected.
3. One model is cached per session: RSS 43 → 367 MB, memory does not double.
4. The "behind" verdict is based on recognition: `recognition p95 > 90 % of the block` or `buffer depth p95 > 50 % of the block`. Read time is not part of the criterion.
5. The microphone is at the edge: read max 612 ms against a 600 ms block. When losses appear, raise the block to 700–800 ms.
6. Endpoint settings: `rule1 = 1.0`, `rule2 = 0.8`, `rule3 = 8.0`. The default `rule3 = 20` produced unfinalised phrases up to 20 seconds long and recognition of 250–370 ms.
7. A metric line is printed every 30 seconds; on live sessions the load was 14–19 %, CPU 34–43 %, losses 0–1.

Speed-up candidates (not implemented): `num_threads` 1 → 2, skipping silence, a quantised int8 model.

## 12. Technical constraints

- The WebSocket is never touched from recogniser threads; results go through `queue.Queue` and are sent by the asyncio loop.
- A stop finishes both recognisers correctly; on an abrupt close the loss of the last utterance is acceptable.
- Stop state is reset on every start: a fresh engine is created each time.
- The Python process writes its PID to `runtime\ano.pid`; the plugin uses it to check and to terminate the process.
- "The process is alive" means port 8765 is listening and the process with that PID exists.
- The server exits by itself when no client has been present for 10 seconds.
- Forced termination on Windows: `taskkill /PID <pid> /T /F`; only `python.exe` is killed.
- Models load once per session and are released when the socket closes; a recognition stream is created for every start.
- All paths derive from the "Project folder" setting; no absolute paths are hard-coded.
- The plugin starts the server with `spawn` in a hidden window; the working directory is the project folder.
- If the port is already taken (a server started by hand), the plugin connects to it and starts nothing; the token is not used in that case.
- Waiting for the start confirmation is limited to 20 seconds; after that the panel returns to the empty state with a notice.
- Waiting for ready after a stop is limited to 10 seconds.
- The note creation button is protected against a double click.
- The panel is checked for `isConnected` on every redraw; a detached element is recreated.
- An `error` message is remembered and shown instead of the generic "connection closed".
- Interface texts follow the "Interface language" setting; by default the Obsidian language when it is Russian or English.

## 13. Directory layout

```
audio-notes-obsidian\          repository root
├─ README.md, README.ru.md
├─ LICENSE                     MIT
├─ THIRD-PARTY.md
├─ .gitignore, .gitattributes
├─ config.example.json         settings template, published
├─ requirements.txt
├─ docs\
│  ├─ passport.md              English public version
│  ├─ passport.ru.md           Russian public version
│  └─ screenshots\
├─ plugin\                     Obsidian plugin sources
│  ├─ main.ts, panel.ts, measureModal.ts, strings.ts
│  ├─ styles.css, manifest.json, versions.json
│  ├─ esbuild.config.mjs, package.json, package-lock.json, tsconfig.json
│  └─ deploy.example.bat
└─ scripts\                    Python
   ├─ server.py, engine.py, recognizer.py, messages.py, i18n.py
   ├─ devices.py, measure.py
   └─ models\t_one.py
```

Local only, outside the repository: `.venv\`, `models\`, `runtime\`, `audio\`, `config.json`, `plugin\main.js`, `plugin\deploy.bat`, `_local\`.

## 14. Acceptance

1. The environment is in place: `.venv\Scripts\python -c "import sherpa_onnx, sounddevice, soundcard, websockets"` — no errors.
2. Build the plugin: `npm run build`, deploy into the vault.
3. Settings: "Project folder", "Other party name", "Launch arguments" — empty for real capture.
4. Record and stop; the panel, the indicators, utterances inserted as `**(Me):**` and `**(O):**`.
5. Measurements in the settings window on the reference machine; the values are close to those in section 10.
6. A 60 second run with audio playing while the user is silent: not a single "me" utterance appears in the note.
7. Scenarios: a second note, renaming during recording, moving into a subfolder and outside the folder, panic stop, the `info` button.
8. Repeated start/stop cycles: the model loads once, memory does not grow.

## 15. Limitations

- Windows only: system audio is taken through WASAPI loopback.
- Separation by source, not by voice: two participants at most.
- The model is narrowband, 8 kHz; quality depends on diction and background noise.
- A headset with a microphone or a separate microphone is expected; with the built-in microphone and speakers the system still works, but with a leak.
- The interface is bilingual, Russian and English; no other languages.
- Audio is never written to disk: only text reaches the note.
