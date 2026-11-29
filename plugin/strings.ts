import { moment } from 'obsidian';

/** Язык интерфейса. Поддерживаются два. */
export type Lang = 'ru' | 'en';

interface Entry {
  ru: string;
  en: string;
}

/** Язык Obsidian, если он нам известен, иначе английский. */
export function detectLang(): Lang {
  const locale = (moment.locale() || '').toLowerCase();

  return locale.startsWith('ru') ? 'ru' : 'en';
}

const TEXT: Record<string, Entry> = {
  // Общее
  appName: { ru: 'Audio Notes', en: 'Audio Notes' },
  ribbon: { ru: 'Создать заметку с аудиозаписью', en: 'Create a note with audio' },
  cmdCreate: { ru: 'Создать заметку с аудиозаписью', en: 'Create a note with audio' },
  cmdStart: { ru: 'Начать запись', en: 'Start recording' },
  cmdStop: { ru: 'Остановить запись', en: 'Stop recording' },
  cmdPanic: { ru: 'Аварийная остановка', en: 'Panic stop' },

  // Уведомления
  noticeNoNoteWithPanel: {
    ru: 'откройте заметку, в которой есть панель управления',
    en: 'open a note that has the control panel'
  },
  noticePanelOutsideFolder: {
    ru: 'панель не создана — заметка вне папки, заданной в настройках плагина',
    en: 'no panel here — the note is outside the folder set in the plugin settings'
  },
  noticeRecordingStarted: {
    ru: 'запись уже начата — {note}',
    en: 'recording already started — {note}'
  },
  noticeRecordingStarting: {
    ru: 'запись уже начинается — {note}',
    en: 'recording is already starting — {note}'
  },
  noticePreviousStopping: {
    ru: 'предыдущая запись ещё завершается',
    en: 'the previous recording is still finishing'
  },
  noticeNoteNotFound: { ru: 'не найдена заметка для записи', en: 'no note to record into' },
  noticeSessionNoteDeleted: {
    ru: 'заметка сессии удалена, запись остановлена',
    en: 'the session note was deleted, recording stopped'
  },
  noticeMovedOutsideFolder: {
    ru: 'запись остановлена — заметка перенесена за пределы папки',
    en: 'recording stopped — the note was moved outside the folder'
  },
  noticeConnectionClosed: {
    ru: 'соединение с Python закрыто',
    en: 'connection to Python closed'
  },
  noticeSocketError: {
    ru: 'нет связи с Python-программой. Проверьте, запущена ли она',
    en: 'no connection to the Python program. Check that it is running'
  },
  noticeSocketAddress: {
    ru: 'неверный адрес WebSocket в настройках',
    en: 'invalid WebSocket address in the settings'
  },
  noticeStartTimeout: {
    ru: 'сервер не подтвердил старт. Причина — в консоли плагина',
    en: 'the server did not confirm the start. See the plugin console'
  },
  noticePortTimeout: {
    ru: 'сервер не открыл порт за 15 с.{detail}',
    en: 'the server did not open the port within 15 s.{detail}'
  },
  noticePythonLaunchFailed: {
    ru: 'не удалось запустить Python: {text}',
    en: 'could not start Python: {text}'
  },
  noticeProjectDirMissing: {
    ru: 'не задана папка проекта в настройках плагина',
    en: 'the project folder is not set in the plugin settings'
  },
  noticePythonExeExpected: {
    ru: 'ожидался python.exe, получено «{path}». Запуск отменён',
    en: 'expected python.exe, got "{path}". Launch cancelled'
  },
  noticePythonMissing: { ru: 'не найден python.exe: {path}', en: 'python.exe not found: {path}' },
  noticeScriptMissing: { ru: 'не найден server.py: {path}', en: 'server.py not found: {path}' },
  noticeAppendFailed: {
    ru: 'не удалось записать фрагмент: {text}',
    en: 'could not write the fragment: {text}'
  },
  noticeTemplateNotApplied: {
    ru: 'шаблон Templater для папки не применился. Проверьте folder_templates',
    en: 'the Templater template for the folder was not applied. Check folder_templates'
  },
  noticeConfigNotRead: {
    ru: 'не удалось прочитать config.json: {text}',
    en: 'could not read config.json: {text}'
  },
  noticeParamsSaved: {
    ru: 'параметры сохранены. Новые значения начнут действовать при следующем старте записи',
    en: 'settings saved. New values take effect on the next recording start'
  },
  noticePanicDone: {
    ru: 'все процессы остановлены',
    en: 'all processes stopped'
  },
  noticeNoFolderConfigured: {
    ru: 'не задана папка заметок в настройках плагина',
    en: 'the notes folder is not set in the plugin settings'
  },
  noticeCreateFolderFailed: {
    ru: 'не удалось создать папку {path}: {text}',
    en: 'could not create the folder {path}: {text}'
  },
  noticeCreateNoteFailed: {
    ru: 'не удалось создать заметку {name}: {text}',
    en: 'could not create the note {name}: {text}'
  },
  noticeNoStoredNote: {
    ru: 'не найдена заметка, закреплённая при старте записи',
    en: 'the note pinned at recording start was not found'
  },

  // Панель управления
  panelStart: { ru: 'Начать запись', en: 'Start recording' },
  panelStop: { ru: 'Остановить запись', en: 'Stop recording' },
  panelInfoTitle: { ru: 'Состояние', en: 'Status' },
  panelPanicTitle: { ru: 'Аварийная остановка', en: 'Panic stop' },
  panelMe: { ru: 'Я', en: 'Me' },
  panelDefaultOther: { ru: 'Собеседник', en: 'Other' },
  ownerUnknown: { ru: 'другая заметка', en: 'another note' },

  // Статусы работы
  statusPreparing: { ru: 'Подготовка…', en: 'Preparing…' },
  statusLoadingModels: { ru: 'Загрузка моделей…', en: 'Loading models…' },
  statusRecording: { ru: 'Идёт запись', en: 'Recording' },
  statusError: { ru: 'Ошибка', en: 'Error' },
  statusNoConnection: { ru: 'Нет связи', en: 'No connection' },

  // Диагностика
  infoPythonRunning: { ru: 'Python: ✔ pid {pid}', en: 'Python: ✔ pid {pid}' },
  infoPythonManual: { ru: 'Python: ✔ pid {pid} (запущен вручную)', en: 'Python: ✔ pid {pid} (started manually)' },
  infoPythonExited: { ru: 'Python: ✖ завершён, код {code}', en: 'Python: ✖ exited, code {code}' },
  infoPythonNotRunning: { ru: 'Python: ✖ не запущен', en: 'Python: ✖ not running' },
  infoPortBusy: { ru: 'Порт: ✔ {port} занят', en: 'Port: ✔ {port} busy' },
  infoPortFree: { ru: 'Порт: ✖ свободен', en: 'Port: ✖ free' },
  infoChannelReady: { ru: 'Канал: ✔ готов', en: 'Channel: ✔ ready' },
  infoChannelOpened: { ru: 'Канал: ✖ открыт, готовности нет', en: 'Channel: ✖ open, not ready' },
  infoChannelConnecting: { ru: 'Канал: ✖ подключение', en: 'Channel: ✖ connecting' },
  infoChannelClosed: { ru: 'Канал: ✖ закрыт', en: 'Channel: ✖ closed' },
  infoChannelNone: { ru: 'Канал: ✖ нет связи', en: 'Channel: ✖ no connection' },
  infoPhaseRecording: { ru: 'Запись: ✔ идёт', en: 'Recording: ✔ running' },
  infoPhasePreparing: { ru: 'Запись: ✔ подготовка', en: 'Recording: ✔ preparing' },
  infoPhaseStopping: { ru: 'Запись: ✔ остановка', en: 'Recording: ✔ stopping' },
  infoPhaseIdle: { ru: 'Запись: · нет', en: 'Recording: · none' },
  infoNoteNone: { ru: 'Запись в: · —', en: 'Writing to: · —' },
  infoNoteName: { ru: 'Запись в: ✔ {name}', en: 'Writing to: ✔ {name}' },
  infoModelsDemo: { ru: 'Модели: · demo', en: 'Models: · demo' },
  infoModelsLoaded: { ru: 'Модели: ✔ загружены', en: 'Models: ✔ loaded' },
  infoModelsLoading: { ru: 'Модели: ✔ загружаются', en: 'Models: ✔ loading' },
  infoModelsNotLoaded: { ru: 'Модели: · не загружены', en: 'Models: · not loaded' },  infoError: { ru: 'Ошибка: ✖ {text}', en: 'Error: ✖ {text}' },

  // Настройки
  settingsParamsName: { ru: 'Параметры распознавания', en: 'Recognition settings' },
  settingsParamsDesc: {
    ru: 'Окно со всеми значениями config.json: замер микрофона и наушников, ручная правка и запись новых значений в файл',
    en: 'A window with every value of config.json: measure the microphone and the headphones, edit by hand and write the values to the file'
  },
  settingsParamsButton: {
    ru: 'Настроить параметры распознавания',
    en: 'Configure recognition settings'
  },
  settingsFolderName: { ru: 'Папка заметок', en: 'Notes folder' },
  settingsFolderDesc: {
    ru: 'Заметки из этой папки и её подпапок получают панель управления. Здесь же создаётся заметка кнопкой в левой панели инструментов',
    en: 'Notes in this folder and its subfolders get the control panel. The ribbon button creates new notes here too'
  },
  settingsOtherName: { ru: 'Имя собеседника', en: 'Other party name' },
  settingsOtherNameDesc: {
    ru: 'Слово в имени новой заметки и метка второго канала: «2026-11-22 Клиент1». В блоке реплики берётся первая буква',
    en: 'The word used in new note names and as the second channel label: "2026-11-22 Client1". The transcript block uses its first letter'
  },
  settingsLanguageName: { ru: 'Язык интерфейса', en: 'Interface language' },
  settingsLanguageDesc: {
    ru: 'Язык панели, уведомлений, окон и сообщений Python',
    en: 'Language of the panel, notices, windows and Python messages'
  },
  languageRu: { ru: 'Русский', en: 'Russian' },
  languageEn: { ru: 'Английский', en: 'English' },
  settingsWsName: { ru: 'Адрес WebSocket', en: 'WebSocket address' },
  settingsWsDesc: { ru: 'Адрес локальной Python-программы', en: 'Address of the local Python program' },
  settingsSectionPython: { ru: 'Запуск Python', en: 'Running Python' },
  settingsProjectName: { ru: 'Папка проекта', en: 'Project folder' },
  settingsProjectDesc: {
    ru: 'Отсюда берутся .venv\\Scripts\\python.exe, scripts\\server.py и runtime\\ano.pid',
    en: 'python.exe, scripts\\server.py and runtime\\ano.pid are resolved from here'
  },
  settingsPythonName: { ru: 'Путь к Python (необязательно)', en: 'Python path (optional)' },
  settingsPythonDesc: {
    ru: 'Только если python.exe лежит не в .venv проекта. Допускается лишь файл python.exe',
    en: 'Only when python.exe is not in the project .venv. Only a python.exe file is accepted'
  },
  settingsPythonPlaceholder: {
    ru: 'пусто — .venv\\Scripts\\python.exe',
    en: 'empty — .venv\\Scripts\\python.exe'
  },
  settingsArgsName: { ru: 'Аргументы запуска', en: 'Launch arguments' },
  settingsArgsDesc: {
    ru: 'Пусто для боевого режима. --demo включает синтетические реплики без звука. Токен добавляется плагином',
    en: 'Empty for real capture. --demo produces synthetic replies without audio. The token is added by the plugin'
  },
  settingsSectionDiag: { ru: 'Диагностика', en: 'Diagnostics' },
  settingsDiagRefresh: { ru: 'Обновить', en: 'Refresh' },

  // Окно настройки параметров
  measureTitle: { ru: 'Параметры распознавания', en: 'Recognition settings' },
  measureHint: {
    ru: 'Замер подставляет значения в колонку «Новое». Значения можно править вручную. В файл настроек они попадут по кнопке «Сохранить»',
    en: 'A measurement fills the "New" column. Values can be edited by hand. They reach the settings file only after you press "Save"'
  },
  measureButtonMic: { ru: 'Настроить микрофон', en: 'Measure microphone' },
  measureButtonSystem: { ru: 'Настроить наушники', en: 'Measure headphones' },
  measureColumnParam: { ru: 'Параметр', en: 'Setting' },
  measureColumnCurrent: { ru: 'Сейчас', en: 'Current' },
  measureColumnNew: { ru: 'Новое', en: 'New' },
  measureSave: { ru: 'Сохранить', en: 'Save' },
  measureCancel: { ru: 'Отмена', en: 'Cancel' },
  measureStatusLoading: { ru: 'Загрузка настроек…', en: 'Loading settings…' },
  measureStatusReady: {
    ru: 'готово: выберите замер или правьте значения вручную',
    en: 'ready: run a measurement or edit the values by hand'
  },
  measureStatusConfigFail: {
    ru: 'не удалось прочитать config.json — проверьте «Папку проекта» в настройках',
    en: 'could not read config.json — check the "Project folder" setting'
  },
  measureStartMic: {
    ru: 'замер микрофона: пять секунд молчите, затем говорите',
    en: 'microphone measurement: stay silent for five seconds, then speak'
  },
  measureStartSystem: {
    ru: 'замер наушников: включите звук собеседника',
    en: 'headphone measurement: play the other side audio'
  },
  measureStageSeconds: { ru: '{text} ({seconds} с)', en: '{text} ({seconds} s)' },
  measureResultOk: {
    ru: 'замер выполнен: новые значения в правой колонке, проверьте и сохраните',
    en: 'measurement done: new values are in the right column, check them and save'
  },
  measureResultNone: {
    ru: 'замер выполнен, но подходящих параметров в конфиге нет',
    en: 'measurement done, but the config has no matching settings'
  },
  measureErrorPrefix: { ru: 'ошибка: {text}', en: 'error: {text}' },
  measureSaveFailed: { ru: 'не сохранено — {text}', en: 'not saved — {text}' },
  measureNumberExpected: { ru: '{path}: ожидалось число', en: '{path}: a number is expected' },
  measureEmpty: { ru: '(пусто)', en: '(empty)' },
  measureBlocked: {
    ru: 'сейчас идёт запись — устройства заняты. Остановите запись и повторите замер',
    en: 'recording is running — the devices are busy. Stop it and repeat the measurement'
  },
  toolMissingPaths: {
    ru: 'не найдены «Папка проекта», python.exe или scripts\\measure.py',
    en: '"Project folder", python.exe or scripts\\measure.py not found'
  },
  toolNoAnswer: { ru: 'нет ответа от measure.py', en: 'no answer from measure.py' },
  toolExitCode: { ru: 'measure.py завершился с кодом {code}', en: 'measure.py exited with code {code}' }
};

/** Текст по ключу. Неизвестный ключ возвращается как есть — так его видно в интерфейсе. */
export function t(lang: Lang, key: string, params?: Record<string, string | number>): string {
  const entry = TEXT[key];
  const template = entry ? entry[lang] : key;

  if (!params) return template;

  return template.replace(/\{(\w+)\}/g, (_match, name: string) => {
    const value = params[name];
    return value === undefined ? `{${name}}` : String(value);
  });
}

/**
 * Пояснение к параметру config.json простыми словами.
 * Показывается в окне настройки под путём параметра.
 */
const PARAM_DOCS: Record<string, Entry> = {
  metrics: {
    ru: 'Печатать замеры производительности в консоль раз в 30 секунд. Для обычной работы не нужно.',
    en: 'Print performance measurements to the console every 30 seconds. Not needed for normal work.'
  },
  'recognition.model': {
    ru: 'Движок распознавания. Сейчас поддерживается только t-one.',
    en: 'Recognition engine. Only t-one is supported.'
  },
  'recognition.folder': {
    ru: 'Папка с файлами модели внутри models.',
    en: 'Folder with the model files inside models.'
  },
  'recognition.num_threads': {
    ru: 'Сколько потоков процессора отдать распознаванию. 1 — безопасно для двух каналов на слабом ноутбуке.',
    en: 'How many CPU threads the recognizer may use. 1 is safe for two channels on a slow laptop.'
  },
  'recognition.endpoint.rule1': {
    ru: 'Пауза в секундах, после которой фраза закрывается, если её хвост не распознан.',
    en: 'Silence in seconds after which a phrase closes when its tail was not recognised.'
  },
  'recognition.endpoint.rule2': {
    ru: 'Пауза в секундах, после которой закрывается распознанная фраза.',
    en: 'Silence in seconds after which a recognised phrase closes.'
  },
  'recognition.endpoint.rule3': {
    ru: 'Принудительный разрыв фразы в секундах. Слишком большое значение удлиняет фразу и замедляет распознавание.',
    en: 'Forced phrase break in seconds. A large value makes phrases long and slows recognition down.'
  },
  'audio.block_duration': {
    ru: 'Размер блока захвата в секундах. 0,6 — проверенный режим; меньше — возможны потери звука на слабом процессоре.',
    en: 'Capture block size in seconds. 0.6 is the tested mode; smaller blocks may drop audio on a slow CPU.'
  },
  'audio.mic.device': {
    ru: 'Часть имени микрофона. Пусто — устройство записи по умолчанию. Замер подставляет фактическое имя.',
    en: 'Part of the microphone name. Empty means the default recording device. A measurement fills in the real name.'
  },
  'audio.mic.rate': {
    ru: 'Частота дискретизации микрофона в герцах. 44100 подходит почти любому встроенному и USB-микрофону.',
    en: 'Microphone sample rate in hertz. 44100 works for almost any built-in or USB microphone.'
  },
  'audio.system.device': {
    ru: 'Часть имени устройства вывода, с которого берётся системный звук. Пусто — устройство по умолчанию.',
    en: 'Part of the output device name the system audio is taken from. Empty means the default device.'
  },
  'audio.system.rate': {
    ru: 'Частота дискретизации системного звука в герцах. 48000 — обычная для Windows.',
    en: 'System audio sample rate in hertz. 48000 is the Windows default.'
  },
  'audio.system.channels': {
    ru: 'Сколько каналов читать у системного звука. 2 — стерео, оно сводится в моно.',
    en: 'How many channels to read from the system audio. 2 is stereo, mixed down to mono.'
  },
  'activity.threshold': {
    ru: 'Уровень, выше которого индикатор канала показывает речь. На распознавание не влияет.',
    en: 'Level above which the channel indicator shows speech. It does not affect recognition.'
  },
  'activity.release_ratio': {
    ru: 'Доля порога, ниже которой индикатор гаснет. Меньше значение — индикатор держится дольше.',
    en: 'Fraction of the threshold below which the indicator turns off. A smaller value keeps it on longer.'
  },
  'activity.min_duration': {
    ru: 'Сколько секунд речь или тишина должны длиться, чтобы индикатор переключился.',
    en: 'How many seconds speech or silence must last before the indicator switches.'
  },
  'gate.enabled': {
    ru: 'Отсечка протечки наушников в микрофон. Выключать только для диагностики.',
    en: 'Gate for headphone leak into the microphone. Turn it off only for diagnostics.'
  },
  'gate.silence_db': {
    ru: 'Всё тише этого уровня в dBFS считается тишиной и не распознаётся.',
    en: 'Anything quieter than this level in dBFS is treated as silence and is not recognised.'
  },
  'gate.system_db': {
    ru: 'Если системный канал тише этого уровня в dBFS, каналы не сравниваются.',
    en: 'If the system channel is quieter than this level in dBFS, the channels are not compared.'
  },
  'gate.margin_db': {
    ru: 'Насколько микрофон должен быть тише системного канала, чтобы блок считался протечкой, в дБ.',
    en: 'How much quieter than the system channel the microphone must be for a block to count as leak, in dB.'
  },
  'gate.voice_floor_db': {
    ru: 'Блоки микрофона громче этого уровня в dBFS не обнуляются никогда: это заведомо голос.',
    en: 'Microphone blocks louder than this level in dBFS are never zeroed: they are certainly voice.'
  }
};

/** Пояснение к параметру или пустая строка. */
export function describeParam(lang: Lang, path: string): string {
  const entry = PARAM_DOCS[path];

  return entry ? entry[lang] : '';
}
