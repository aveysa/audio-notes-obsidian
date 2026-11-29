import { execFile, spawn, type ChildProcess } from 'child_process';
import { existsSync, readFileSync } from 'fs';
import { connect } from 'net';
import { basename, join } from 'path';

import {
  App,
  MarkdownView,
  Notice,
  Plugin,
  PluginSettingTab,
  Setting,
  TAbstractFile,
  TFile,
  TFolder,
  WorkspaceLeaf,
  moment
} from 'obsidian';

import { AudioNotesPanel, type PanelTexts } from './panel';
import { MeasureModal, type MeasureTarget, type ToolEvent } from './measureModal';
import { detectLang, t, type Lang } from './strings';

interface AudioNotesSettings {
  websocketUrl: string;
  notesFolder: string;
  /** Name of the other party: note names and the second channel label. */
  otherName: string;
  /** Interface language: 'ru' or 'en'. */
  lang: Lang;
  /** Project folder: python.exe, scripts/server.py and runtime/ano.pid resolve from it. */
  projectDir: string;
  /** Optional python.exe override. */
  pythonPath: string;
  /** Server launch arguments: empty for real capture, --demo for synthetic replies. */
  serverArgs: string;
}

const DEFAULT_SETTINGS: AudioNotesSettings = {
  websocketUrl: 'ws://127.0.0.1:8765',
  notesFolder: '',
  otherName: '',
  lang: 'en',
  projectDir: '',
  pythonPath: '',
  serverArgs: ''
};

const NAME_DATE_FORMAT = 'YYYY-MM-DD';
const DEFAULT_OTHER_NAME = 'note';
const READY_TIMEOUT_MS = 10000;
/** How long we wait for the Templater template before warning. */
const TEMPLATE_WAIT_MS = 3000;
const TEMPLATE_POLL_MS = 250;
const INVALID_NAME_CHARS = /[\\/:*?"<>|]/g;
/** How long we wait for the launched server to open its port. */
const SPAWN_TIMEOUT_MS = 15000;
const SPAWN_POLL_MS = 300;
const PORT_PROBE_TIMEOUT_MS = 400;
const DEFAULT_WS_PORT = 8765;
/** How long we wait for the server to confirm the recording start. */
const STARTING_TIMEOUT_MS = 60000;
/** How many server log lines are kept for diagnostics. */
const SERVER_LOG_LIMIT = 200;

type Speaker = 'mic' | 'system';

/**
 * idle      - not recording;
 * starting  - start sent, the channels are opening;
 * recording - the "Recording" status arrived;
 * stopping  - stop sent, waiting for the empty status and readiness.
 */
type Phase = 'idle' | 'starting' | 'recording' | 'stopping';

interface TranscriptMessage {
  type: 'transcript';
  speaker?: string;
  text?: string;
  timestamp?: number | string;
  final?: boolean;
  id?: string;
}

interface ActivityMessage {
  type: 'activity';
  speaker?: string;
  active?: boolean;
}

interface PanelEntry {
  panel: AudioNotesPanel;
  file: TFile;
}

interface ToolResult {
  code: number | null;
  lines: string[];
  error: string | null;
}

export default class AudioNotesPlugin extends Plugin {
  settings: AudioNotesSettings;
  socket: WebSocket | null = null;

  /** Owner note of the session. Kept as an object: renaming does not break it. */
  sessionFile: TFile | null = null;

  ready = false;
  phase: Phase = 'idle';
  statusBar: HTMLElement;
  seenIds = new Set<string>();

  private panels = new Map<WorkspaceLeaf, PanelEntry>();
  private readyTimer: number | null = null;
  private startingTimer: number | null = null;
  private child: ChildProcess | null = null;
  private creatingNote = false;
  /** Token our own server process was started with. */
  private activeToken: string | null = null;
  private lastServerError: string | null = null;
  private socketWait: { socket: WebSocket; promise: Promise<WebSocket | null> } | null = null;
  /** Append queue: guarantees the order of utterances in the document. */
  private appendQueue: Promise<void> = Promise.resolve();
  /** Latest server log lines, for the diagnostics section. */
  private serverLog: string[] = [];
  /** Models are loading (status from the server). */
  private modelsLoading = false;
  /** Running calibration tool (measure.py), if any. */
  private tool: ChildProcess | null = null;

  async onload() {
    await this.loadSettings();

    this.statusBar = this.addStatusBarItem();
    this.statusBar.addClass('mod-clickable');
    this.statusBar.addEventListener('click', () => this.openSettings());
    this.setStatusBar('');

    this.addRibbonIcon('audio-lines', this.tr('ribbon'), () => {
      void this.createVoiceNote();
    });

    this.addCommand({
      id: 'create-voice-note',
      name: this.tr('cmdCreate'),
      callback: () => void this.createVoiceNote()
    });

    this.addCommand({
      id: 'start-recording',
      name: this.tr('cmdStart'),
      callback: () => void this.startSessionFromActiveView()
    });

    this.addCommand({
      id: 'stop-recording',
      name: this.tr('cmdStop'),
      callback: () => void this.stopSession()
    });

    this.addCommand({
      id: 'panic-stop',
      name: this.tr('cmdPanic'),
      callback: () => void this.panic()
    });

    this.registerEvent(this.app.workspace.on('layout-change', () => this.refreshPanels()));
    this.registerEvent(this.app.workspace.on('file-open', () => this.refreshPanels()));
    this.registerEvent(this.app.workspace.on('active-leaf-change', () => this.refreshPanels()));

    // Renaming and moving a note: neither the session nor the panel may suffer.
    this.registerEvent(this.app.vault.on('rename', (file: TAbstractFile) => this.onVaultRename(file)));
    this.registerEvent(this.app.vault.on('delete', (file: TAbstractFile) => {
      if (file instanceof TFile && this.sessionFile && this.sessionFile === file) {
        new Notice(`Audio Notes: ${this.tr('noticeSessionNoteDeleted')}`);
        void this.stopSession();
      }
    }));

    this.app.workspace.onLayoutReady(() => this.refreshPanels());

    this.addSettingTab(new AudioNotesSettingTab(this.app, this));
  }

  onunload() {
    for (const entry of this.panels.values()) entry.panel.destroy();
    this.panels.clear();
    this.killTool();
    this.closeSession();
  }

  async loadSettings() {
    const stored = (await this.loadData()) as Record<string, unknown> | null;

    this.settings = Object.assign({}, DEFAULT_SETTINGS, stored ?? {});

    // Older versions stored the name of the other party as clientName.
    const legacy = stored?.['clientName'];
    if (!this.settings.otherName && typeof legacy === 'string') {
      this.settings.otherName = legacy;
    }

    if (this.settings.lang !== 'ru' && this.settings.lang !== 'en') {
      this.settings.lang = detectLang();
    }
  }

  async saveSettings() {
    await this.saveData(this.settings);
  }

  /** Current interface language. */
  lang(): Lang {
    return this.settings.lang === 'ru' ? 'ru' : 'en';
  }

  /** Text in the current interface language. */
  tr(key: string, params?: Record<string, string | number>): string {
    return t(this.lang(), key, params);
  }

  /** Label of the other party: the setting value or the localised default. */
  private otherLabel(): string {
    const value = (this.settings.otherName ?? '').trim();

    return value.length > 0 ? value : this.tr('panelDefaultOther');
  }

  /** Same label, but safe to use inside a file name. */
  private otherForFileName(): string {
    return this.otherLabel().replace(INVALID_NAME_CHARS, '-').trim() || DEFAULT_OTHER_NAME;
  }

  /** The first letter of the other party label, used in the transcript block. */
  private otherLetter(): string {
    const label = this.otherLabel();

    return (label[0] ?? 'O').toUpperCase();
  }

  /** Apply a language change to everything that is already on screen. */
  applyLanguage(): void {
    for (const entry of this.panels.values()) entry.panel.setTexts(this.panelTexts());

    const socket = this.socket;
    if (socket && socket.readyState === WebSocket.OPEN) {
      this.send(socket, { type: 'set_lang', lang: this.lang() });
    }

    this.refreshPanels();
  }

  /** Texts for a panel, rebuilt whenever the language or the label changes. */
  private panelTexts(): PanelTexts {    return {
      me: this.tr('panelMe'),
      other: this.otherLabel(),
      start: this.tr('panelStart'),
      stop: this.tr('panelStop'),
      statusIdle: '',
      statusStarting: this.tr('statusPreparing'),
      statusLoading: this.tr('statusLoadingModels'),
      statusRecording: this.tr('statusRecording'),
      statusError: this.tr('statusError'),
      infoTitle: this.tr('panelInfoTitle'),
      panicTitle: this.tr('panelPanicTitle')
    };
  }

  // ------------------------------------------------------------------ panel

  refreshPanels() {
    const folder = this.normalizeFolder(this.settings.notesFolder);
    const openPaths = new Set<string>();

    for (const leaf of this.app.workspace.getLeavesOfType('markdown')) {
      const view = leaf.view;
      if (!(view instanceof MarkdownView)) continue;

      const file = view.file;
      if (!file) continue;

      openPaths.add(file.path);

      const inFolder = folder.length > 0 && this.isInFolder(file.path, folder);
      const isOwner = this.isSessionOwner(file);
      // The owner note is kept even when it was moved outside the folder.
      const allowed = inFolder || (isOwner && this.phase !== 'idle');

      let entry = this.panels.get(leaf);

      // Obsidian may recreate the container: the panel element is detached.
      if (entry && !entry.panel.el.isConnected) {
        entry.panel.destroy();
        this.panels.delete(leaf);
        entry = undefined;
      }

      if (!allowed) {
        if (entry) {
          entry.panel.destroy();
          this.panels.delete(leaf);
        }
        continue;
      }

      if (entry && this.isSameFile(entry.file, file)) {
        entry.file = file;
        this.applyPanelState(entry);
        continue;
      }

      if (entry) {
        entry.panel.destroy();
        this.panels.delete(leaf);
      }

      this.attachPanel(leaf, view, file);
    }

    for (const [leaf, entry] of Array.from(this.panels.entries())) {
      if (!openPaths.has(entry.file.path)) {
        entry.panel.destroy();
        this.panels.delete(leaf);
      }
    }

    if (this.sessionFile && !openPaths.has(this.sessionFile.path)) {
      this.closeSession();
    }
  }

  private attachPanel(leaf: WorkspaceLeaf, view: MarkdownView, file: TFile) {
    const contentEl = view.containerEl.querySelector('.view-content');
    const parent = contentEl?.parentElement;

    if (!contentEl || !parent) return;

    const panel = new AudioNotesPanel(parent, this.panelTexts(), {
      onStart: () => void this.startSession(file),
      onStop: () => void this.stopSession(),
      onPanic: () => void this.panic(),
      onInfo: () => void this.showState()
    });

    parent.insertBefore(panel.el, contentEl);

    const entry: PanelEntry = { panel, file };
    this.panels.set(leaf, entry);
    this.applyPanelState(entry);
  }

  /**
   * Session state is shown only by the owner panel. Other panels of the folder
   * stay empty; info and zap-off work there, while "Start recording" errors.
   */
  private applyPanelState(entry: PanelEntry) {
    const isOwner = this.isSessionOwner(entry.file);

    entry.panel.setTexts(this.panelTexts());

    if (isOwner && this.phase === 'recording') entry.panel.setStatus('recording');
    else if (isOwner && this.phase === 'starting') {
      entry.panel.setStatus(this.modelsLoading ? 'loading' : 'starting');
    } else entry.panel.setStatus('idle');

    const waitingReady = isOwner && this.phase === 'stopping';
    entry.panel.setReady(!waitingReady);
  }

  private isSessionOwner(file: TFile): boolean {
    const session = this.sessionFile;
    if (!session) return false;

    return this.isSameFile(session, file);
  }

  /** The TFile object survives a rename; the path is compared just in case. */
  private onVaultRename(file: TAbstractFile) {
    if (file instanceof TFile && this.sessionFile && this.isSameFile(file, this.sessionFile)) {
      const folder = this.normalizeFolder(this.settings.notesFolder);
      const outside = folder.length === 0 || !this.isInFolder(file.path, folder);

      if (outside) {
        new Notice(`Audio Notes: ${this.tr('noticeMovedOutsideFolder')}.`);

        if (this.phase === 'recording') void this.stopSession();
        else if (this.phase !== 'idle') this.closeSession();
      }
    }

    this.refreshPanels();
  }

  private isSameFile(left: TFile | null, right: TFile | null): boolean {
    if (!left || !right) return false;
    return left === right || left.path === right.path;
  }

  private sessionPanel(): AudioNotesPanel | null {
    const session = this.sessionFile;
    if (!session) return null;

    for (const entry of this.panels.values()) {
      if (this.isSameFile(entry.file, session)) return entry.panel;
    }

    return null;
  }

  private setStatusBar(text: string) {
    this.statusBar?.setText(text.length > 0 ? `Audio Notes: ${text}` : 'Audio Notes');
  }

  private normalizeFolder(folder: string): string {
    return (folder ?? '').trim().replace(/^\/+/, '').replace(/\/+$/, '');
  }

  private isInFolder(path: string, folder: string): boolean {
    // Windows paths are case insensitive: "Notes" and "notes" are one folder.
    const target = path.toLowerCase();
    const root = folder.toLowerCase();

    return target === root || target.startsWith(`${root}/`);
  }

  // ------------------------------------------------------------- connection

  private ensureSocket(): WebSocket | null {
    if (this.socket && this.socket.readyState !== WebSocket.CLOSED) {
      return this.socket;
    }

    let socket: WebSocket;
    try {
      socket = new WebSocket(this.connectUrl());
    } catch (error) {
      console.error('Audio Notes: could not create the WebSocket', error);
      new Notice(`Audio Notes: ${this.tr('noticeSocketAddress')}`);
      return null;
    }

    this.socket = socket;
    this.ready = false;

    // start is sent only by startSession() after ensureServerRunning():
    // sending it from onopen produced a duplicate and the server answered
    // "recording is already running".

    socket.onopen = () => {
      // The server formats its own messages, so it has to know the language.
      this.send(socket, { type: 'set_lang', lang: this.lang() });
    };

    socket.onmessage = (event: MessageEvent) => {
      if (this.socket !== socket) return;
      this.handleMessage(String(event.data));
    };

    socket.onerror = () => {
      if (this.socket !== socket) return;
      this.onSocketProblem(this.tr('noticeSocketError'));
    };

    socket.onclose = () => {
      if (this.socket !== socket) return;
      this.onSocketClosed();
    };

    return socket;
  }

  private send(socket: WebSocket, payload: unknown) {
    if (socket.readyState !== WebSocket.OPEN) return;

    try {
      socket.send(JSON.stringify(payload));
    } catch (error) {
      console.warn('Audio Notes: could not send a message', error);
    }
  }

  private onSocketClosed() {
    const wasActive = this.phase !== 'idle';
    const serverError = this.lastServerError;

    this.socket = null;
    this.socketWait = null;
    this.ready = false;
    this.phase = 'idle';
    this.clearReadyTimer();
    this.clearStartingTimer();
    this.lastServerError = null;

    this.sessionPanel()?.setStatus('idle');
    this.setStatusBar('');

    if (serverError) {
      new Notice(`Audio Notes: ${serverError}`);
    } else if (wasActive) {
      new Notice(`Audio Notes: ${this.tr('noticeConnectionClosed')}`);
    }

    this.refreshPanels();
  }

  private onSocketProblem(text: string) {
    this.clearReadyTimer();
    this.clearStartingTimer();

    const panel = this.sessionPanel();

    if (this.phase === 'starting') {
      this.phase = 'idle';
      this.sessionFile = null;
    }

    panel?.setStatus('error', this.tr('statusNoConnection'));
    panel?.setReady(true);

    this.setStatusBar(this.tr('statusError'));
    new Notice(`Audio Notes: ${text}.`);
  }

  private startReadyTimer() {
    this.clearReadyTimer();

    this.readyTimer = window.setTimeout(() => {
      this.readyTimer = null;

      if (this.phase !== 'stopping') return;

      console.warn('Audio Notes: no ready signal within 10 s');
      this.phase = 'idle';
      this.refreshPanels();
      this.setStatusBar('');
    }, READY_TIMEOUT_MS);
  }

  private clearReadyTimer() {
    if (this.readyTimer !== null) {
      window.clearTimeout(this.readyTimer);
      this.readyTimer = null;
    }
  }

  // --------------------------------------------------------------- session

  private async startSessionFromActiveView() {
    const view = this.app.workspace.getActiveViewOfType(MarkdownView);
    const leaf = view?.leaf;
    const file = view?.file;

    if (!view || !leaf || !file) {
      new Notice(`Audio Notes: ${this.tr('noticeNoNoteWithPanel')}.`);
      return;
    }

    if (!this.panels.has(leaf)) {
      new Notice(`Audio Notes: ${this.tr('noticePanelOutsideFolder')}.`);
      return;
    }

    await this.startSession(file);
  }

  private async startSession(file: TFile) {
    if (this.phase === 'recording') {
      new Notice(`Audio Notes: ${this.tr('noticeRecordingStarted', { note: this.ownerName() })}`);
      return;
    }

    if (this.phase === 'starting') {
      new Notice(`Audio Notes: ${this.tr('noticeRecordingStarting', { note: this.ownerName() })}`);
      return;
    }

    if (this.phase === 'stopping') {
      new Notice(`Audio Notes: ${this.tr('noticePreviousStopping')}.`);
      return;
    }

    if (!(this.app.vault.getAbstractFileByPath(file.path) instanceof TFile)) {
      new Notice(`Audio Notes: ${this.tr('noticeNoteNotFound')}.`);
      return;
    }

    this.sessionFile = file;
    this.seenIds.clear();
    this.phase = 'starting';

    this.refreshPanels();
    this.setStatusBar(this.tr('statusPreparing'));
    this.startStartingTimer();

    const socket = await this.ensureServerRunning();
    if (!socket) {
      this.clearStartingTimer();
      this.phase = 'idle';
      this.sessionFile = null;
      this.refreshPanels();
      this.setStatusBar('');
      return;
    }

    this.send(socket, { type: 'start' });
  }

  private startStartingTimer() {
    this.clearStartingTimer();

    this.startingTimer = window.setTimeout(() => {
      this.startingTimer = null;

      if (this.phase !== 'starting') return;

      console.warn('Audio Notes: the server did not confirm start in time');
      new Notice(`Audio Notes: ${this.tr('noticeStartTimeout')}`);
      this.phase = 'idle';
      this.sessionFile = null;
      this.refreshPanels();
      this.setStatusBar('');
    }, STARTING_TIMEOUT_MS);
  }

  private clearStartingTimer() {
    if (this.startingTimer !== null) {
      window.clearTimeout(this.startingTimer);
      this.startingTimer = null;
    }
  }

  // ------------------------------------------------------- server startup

  /**
   * If the server already listens on the port, connect to it. Otherwise launch
   * the Python process (spawn, hidden window) and wait until it opens the port.
   */
  private async ensureServerRunning(): Promise<WebSocket | null> {
    const { host, port } = this.endpoint();
    const ourServerAlive = this.child !== null && this.child.exitCode === null;

    // The server already listens: either ours (keep the token) or started by hand.
    if (!ourServerAlive) this.activeToken = null;

    if (await this.portOpen(host, port, PORT_PROBE_TIMEOUT_MS)) {
      const socket = await this.openSocket(2000);
      if (socket) return socket;

      this.socket = null;
    }

    if (!this.launchServer()) return null;

    const deadline = Date.now() + SPAWN_TIMEOUT_MS;

    while (Date.now() < deadline) {
      if (await this.portOpen(host, port, PORT_PROBE_TIMEOUT_MS)) {
        const socket = await this.openSocket(3000);
        if (socket) return socket;

        this.socket = null;
      }

      await this.delay(SPAWN_POLL_MS);
    }

    const tail = this.serverLog.slice(-3);
    const detail = tail.length > 0 ? `\n${tail.join('\n')}` : '';

    new Notice(
      `Audio Notes: ${this.tr('noticePortTimeout', { detail })}`,
      10000
    );
    return null;
  }

  private async openSocket(timeoutMs: number): Promise<WebSocket | null> {
    const socket = this.ensureSocket();
    if (!socket) return null;
    if (socket.readyState === WebSocket.OPEN) return socket;

    // One socket gets one set of listeners, however often we wait for it.
    if (!this.socketWait || this.socketWait.socket !== socket) {
      this.socketWait = { socket, promise: this.waitForOpen(socket, timeoutMs) };
    }

    return await this.socketWait.promise;
  }

  private waitForOpen(socket: WebSocket, timeoutMs: number): Promise<WebSocket | null> {
    return new Promise<WebSocket | null>((resolve) => {
      let settled = false;

      const finish = (result: WebSocket | null) => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        resolve(result);
      };

      const timer = window.setTimeout(() => finish(null), timeoutMs);

      socket.addEventListener('open', () => finish(socket), { once: true });
      socket.addEventListener('error', () => finish(null), { once: true });
      socket.addEventListener('close', () => finish(null), { once: true });
    });
  }

  private portOpen(host: string, port: number, timeoutMs: number): Promise<boolean> {
    return new Promise<boolean>((resolve) => {
      const probe = connect({ host, port });
      let settled = false;

      const finish = (result: boolean) => {
        if (settled) return;
        settled = true;
        probe.destroy();
        resolve(result);
      };

      probe.setTimeout(timeoutMs);
      probe.once('connect', () => finish(true));
      probe.once('timeout', () => finish(false));
      probe.once('error', () => finish(false));
    });
  }

  private launchServer(): boolean {
    const projectDir = (this.settings.projectDir ?? '').trim();

    if (!projectDir) {
      new Notice(`Audio Notes: ${this.tr('noticeProjectDirMissing')}.`);
      this.openSettings();
      return false;
    }

    const override = (this.settings.pythonPath ?? '').trim();
    const python = override.length > 0
      ? override
      : join(projectDir, '.venv', 'Scripts', 'python.exe');
    const script = join(projectDir, 'scripts', 'server.py');

    // Only python.exe may be launched: a swapped path must not run any exe.
    if (basename(python).toLowerCase() !== 'python.exe') {
      new Notice(`Audio Notes: ${this.tr('noticePythonExeExpected', { path: python })}.`);
      this.openSettings();
      return false;
    }

    if (!existsSync(python)) {
      new Notice(`Audio Notes: ${this.tr('noticePythonMissing', { path: python })}`);
      this.openSettings();
      return false;
    }

    if (!existsSync(script)) {
      new Notice(`Audio Notes: ${this.tr('noticeScriptMissing', { path: script })}`);
      this.openSettings();
      return false;
    }

    const userArgs = (this.settings.serverArgs ?? '').trim().split(/\s+/).filter(Boolean);
    const token = window.crypto.randomUUID().replace(/-/g, '');
    const args = [script, ...userArgs, '--token', token, '--lang', this.lang()];

    try {
      const child = spawn(python, args, {
        cwd: projectDir,
        windowsHide: true,
        // Python writes into a pipe; without this Cyrillic arrives as cp866 and breaks.
        env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' },
        stdio: ['ignore', 'pipe', 'pipe']
      });

      this.child = child;
      this.activeToken = token;

      child.stdout?.on('data', (data: Buffer) => this.logServer(data));
      child.stderr?.on('data', (data: Buffer) => this.logServer(data));

      child.on('error', (error: Error) => {
        console.error('Audio Notes: Python failed to start', error);
        new Notice(`Audio Notes: ${this.tr('noticePythonLaunchFailed', { text: error.message })}`);
        if (this.child === child) this.child = null;
        this.activeToken = null;
      });

      child.on('exit', (code: number | null, signal: string | null) => {
        console.log(`Audio Notes: server exited, code ${code}, signal ${signal}`);
        if (this.child === child) {
          this.child = null;
          this.activeToken = null;
        }
      });

      console.log(`Audio Notes: starting ${python} ${args.join(' ')}`);
      return true;
    } catch (error) {
      console.error('Audio Notes: spawn failed', error);
      new Notice(`Audio Notes: ${this.tr('noticePythonLaunchFailed', { text: this.errorText(error) })}`);
      return false;
    }
  }

  private connectUrl(): string {
    const base = (this.settings.websocketUrl ?? '').trim() || DEFAULT_SETTINGS.websocketUrl;
    if (!this.activeToken) return base;

    const separator = base.includes('?') ? '&' : '?';
    return `${base}${separator}token=${encodeURIComponent(this.activeToken)}`;
  }

  private logServer(chunk: Buffer) {
    for (const line of chunk.toString('utf8').split(/\r?\n/)) {
      const text = line.trim();
      if (text.length === 0) continue;

      this.serverLog.push(text);
      if (this.serverLog.length > SERVER_LOG_LIMIT) this.serverLog.shift();

      console.log(`[ANO] ${text}`);
    }
  }

  // ---------------------------------------------------------------- state

  /** Compact snapshot: one line per indicator, ✔ / ✖ / ·. */
  async stateLines(): Promise<string[]> {
    const { host, port } = this.endpoint();
    const portBusy = await this.portOpen(host, port, PORT_PROBE_TIMEOUT_MS);
    const pid = this.readPidFile();
    const pidAlive = pid !== null ? await this.isPythonProcess(pid) : false;

    return [
      this.linePython(pid, pidAlive),
      this.tr(portBusy ? 'infoPortBusy' : 'infoPortFree', { port }),
      this.lineSocket(),
      this.linePhase(),
      this.modelsState(),
      this.lineNote(),
      this.lineError()
    ].filter((line) => line.length > 0);
  }

  private linePython(pid: number | null, pidAlive: boolean): string {
    const child = this.child;

    if (child && child.exitCode === null) return this.tr('infoPythonRunning', { pid: child.pid });
    if (pidAlive) return this.tr('infoPythonManual', { pid: pid ?? '' });
    if (child && child.exitCode !== null) {
      return this.tr('infoPythonExited', { code: child.exitCode });
    }

    return this.tr('infoPythonNotRunning');
  }

  private lineSocket(): string {
    const socket = this.socket;
    if (socket === null) return this.tr('infoChannelNone');
    if (socket.readyState === WebSocket.OPEN) {
      return this.tr(this.ready ? 'infoChannelReady' : 'infoChannelOpened');
    }
    if (socket.readyState === WebSocket.CONNECTING) return this.tr('infoChannelConnecting');

    return this.tr('infoChannelClosed');
  }

  private linePhase(): string {
    switch (this.phase) {
      case 'recording': return this.tr('infoPhaseRecording');
      case 'starting': return this.tr('infoPhasePreparing');
      case 'stopping': return this.tr('infoPhaseStopping');
      default: return this.tr('infoPhaseIdle');
    }
  }

  private lineNote(): string {
    const note = this.sessionFile;
    if (!note) return this.tr('infoNoteNone');

    const name = note.basename.length > 22
      ? `${note.basename.slice(0, 21)}…`
      : note.basename;

    return this.tr('infoNoteName', { name });
  }

  private lineError(): string {
    const error = this.lastServerError;
    if (!error) return '';

    // The text is not trimmed: in audio errors the meaningful part stands at
    // the end ("Unanticipated host error [-9999]"), not at the beginning.
    return this.tr('infoError', { text: error });
  }

  private async showState() {
    const lines = await this.stateLines();
    new Notice(['Audio Notes', ...lines].join('\n'), 6000);
  }

  private modelsState(): string {
    const args = (this.settings.serverArgs ?? '').toLowerCase();
    if (args.includes('--demo')) return this.tr('infoModelsDemo');

    // Model loading finishes before the channels open, and "Recording" is
    // published by the engine only after that.
    if (this.phase === 'recording') return this.tr('infoModelsLoaded');
    if (this.modelsLoading) return this.tr('infoModelsLoading');

    return this.tr('infoModelsNotLoaded');
  }

  private async killServer(): Promise<void> {
    const child = this.child;

    // Our own process is the most reliable source of the PID.
    if (child && child.exitCode === null && child.pid) {
      this.taskkill(child.pid);
      return;
    }

    const pid = this.readPidFile();
    if (pid === null) return;

    // The PID from the file may belong to another process: check the image.
    if (!(await this.isPythonProcess(pid))) {
      console.warn(`Audio Notes: PID ${pid} is not python.exe, taskkill cancelled`);
      return;
    }

    this.taskkill(pid);
  }

  private isPythonProcess(pid: number): Promise<boolean> {
    return new Promise<boolean>((resolve) => {
      execFile(
        'tasklist',
        ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'],
        { windowsHide: true },
        (error: Error | null, stdout: string) => {
          if (error) {
            resolve(false);
            return;
          }

          const name = (stdout.split(',')[0] ?? '').replace(/"/g, '').trim().toLowerCase();
          resolve(name === 'python.exe' || name === 'pythonw.exe');
        }
      );
    });
  }

  private taskkill(pid: number) {
    try {
      const killer = spawn('taskkill', ['/PID', String(pid), '/T', '/F'], {
        windowsHide: true,
        stdio: 'ignore'
      });
      killer.on('error', (error: Error) => console.warn('Audio Notes: taskkill failed', error));
    } catch (error) {
      console.warn('Audio Notes: taskkill failed', error);
    }
  }

  private readPidFile(): number | null {
    const file = this.pidFile();
    if (file.length === 0) return null;

    try {
      const raw = readFileSync(file, 'utf8').trim();
      return /^\d+$/.test(raw) ? Number(raw) : null;
    } catch {
      return null;
    }
  }

  private projectDir(): string {
    return (this.settings.projectDir ?? '').trim();
  }

  private pidFile(): string {
    const dir = this.projectDir();
    return dir.length > 0 ? join(dir, 'runtime', 'ano.pid') : '';
  }

  private endpoint(): { host: string; port: number } {
    try {
      const url = new URL(this.settings.websocketUrl);
      const port = url.port.length > 0 ? Number(url.port) : DEFAULT_WS_PORT;
      return { host: url.hostname || '127.0.0.1', port };
    } catch {
      return { host: '127.0.0.1', port: DEFAULT_WS_PORT };
    }
  }

  private async stopSession() {
    if (this.phase !== 'recording') {
      this.setStatusBar('');
      return;
    }

    this.phase = 'stopping';
    this.applyPanelStateForOwner();
    this.startReadyTimer();

    const socket = this.socket;
    if (!socket || socket.readyState !== WebSocket.OPEN) {
      this.clearReadyTimer();
      this.onSocketClosed();
      return;
    }

    this.send(socket, { type: 'stop' });
  }

  private applyPanelStateForOwner() {
    const panel = this.sessionPanel();
    if (!panel) return;

    panel.setStatus('idle');
    panel.setReady(false);
  }

  private ownerName(): string {
    return this.sessionFile?.basename ?? this.tr('ownerUnknown');
  }

  /** Close the session: stop recording and close the socket. */
  private closeSession() {
    const socket = this.socket;

    if (socket && socket.readyState === WebSocket.OPEN) {
      this.send(socket, { type: 'stop' });
    }

    this.socket = null;
    this.socketWait = null;
    this.clearReadyTimer();
    this.clearStartingTimer();

    if (socket && socket.readyState !== WebSocket.CLOSED) {
      socket.close();
    }

    this.phase = 'idle';
    this.ready = false;
    this.sessionFile = null;
    this.seenIds.clear();
    this.setStatusBar('');

    for (const entry of this.panels.values()) {
      entry.panel.setStatus('idle');
      entry.panel.setReady(true);
    }

    this.refreshPanels();
  }

  private async panic() {
    const socket = this.socket;

    if (socket && socket.readyState === WebSocket.OPEN) {
      this.send(socket, { type: 'shutdown' });
    }

    this.socket = null;
    this.socketWait = null;
    this.clearReadyTimer();
    this.clearStartingTimer();

    if (socket && socket.readyState !== WebSocket.CLOSED) {
      socket.close();
    }

    this.phase = 'idle';
    this.ready = false;
    this.sessionFile = null;
    this.seenIds.clear();
    this.setStatusBar('');

    for (const entry of this.panels.values()) {
      entry.panel.setStatus('idle');
      entry.panel.setReady(true);
    }

    // Normally the server exits on shutdown; taskkill is the insurance.
    await this.delay(400);
    await this.killServer();

    // The exit event is not awaited: the next start must spawn a new process,
    // not treat the one being killed right now as alive.
    this.child = null;
    this.activeToken = null;

    new Notice(`Audio Notes: ${this.tr('noticePanicDone')}`);
    this.refreshPanels();
  }

  // ----------------------------------------------------- creating a note

  private async createVoiceNote() {
    // A new note opens instead of the current one. During recording that would
    // close the session note, so creation is forbidden.
    if (this.phase !== 'idle') {
      new Notice(`Audio Notes: ${this.tr('noticeRecordingStarted', { note: this.ownerName() })}`);
      return;
    }

    if (this.creatingNote) return;
    this.creatingNote = true;

    try {
      await this.createVoiceNoteInner();
    } finally {
      this.creatingNote = false;
    }
  }

  private async createVoiceNoteInner() {
    const folder = this.normalizeFolder(this.settings.notesFolder);
    if (!folder) {
      new Notice(`Audio Notes: ${this.tr('noticeNoFolderConfigured')}.`);
      this.openSettings();
      return;
    }

    const existingFolder = this.app.vault.getAbstractFileByPath(folder);
    if (!(existingFolder instanceof TFolder)) {
      try {
        await this.app.vault.createFolder(folder);
      } catch (error) {
        console.error(`Audio Notes: create folder failed: ${folder}`, error);
        new Notice(`Audio Notes: ${this.tr('noticeCreateFolderFailed', {
          path: folder,
          text: this.errorText(error)
        })}`);
        return;
      }
    }

    const name = this.buildNoteName(folder);
    const path = `${folder}/${name}.md`;

    let file: TFile;
    try {
      file = await this.app.vault.create(path, '');
    } catch (error) {
      console.error(`Audio Notes: create failed: ${path}`, error);
      new Notice(`Audio Notes: ${this.tr('noticeCreateNoteFailed', {
        name,
        text: this.errorText(error)
      })}`);
      return;
    }

    // Open in the current tab: the new note replaces the open one.
    await this.app.workspace.getLeaf(false).openFile(file);

    void this.watchTemplateApplied(file);
  }

  /**
   * "YYYY-MM-DD NameN": the number is the lowest free one among the notes of
   * the same date. Renaming an old note frees its number.
   */
  private buildNoteName(folder: string): string {
    const date = moment().format(NAME_DATE_FORMAT);
    const base = this.otherForFileName();

    let number = 1;
    for (;;) {
      const candidate = `${date} ${base}${number}`;
      if (!this.app.vault.getAbstractFileByPath(`${folder}/${candidate}.md`)) {
        return candidate;
      }

      number += 1;
    }
  }

  private errorText(error: unknown): string {
    if (error instanceof Error && error.message) return error.message;

    return String(error);
  }

  /**
   * Templater applies the template asynchronously on the file creation event,
   * so a fixed delay is not enough. We wait for the content up to
   * TEMPLATE_WAIT_MS and warn only after that.
   */
  private async watchTemplateApplied(file: TFile) {
    const deadline = Date.now() + TEMPLATE_WAIT_MS;

    while (Date.now() < deadline) {
      const state = await this.fileState(file);

      if (state !== 'empty') return;

      await this.delay(TEMPLATE_POLL_MS);
    }

    const finalState = await this.fileState(file);
    if (finalState !== 'empty') return;

    new Notice(`Audio Notes: ${this.tr('noticeTemplateNotApplied')}.`);
  }

  private async fileState(file: TFile): Promise<'empty' | 'filled' | 'gone'> {
    if (!(this.app.vault.getAbstractFileByPath(file.path) instanceof TFile)) return 'gone';

    try {
      const content = await this.app.vault.read(file);
      return content.trim().length > 0 ? 'filled' : 'empty';
    } catch (error) {
      console.warn('Audio Notes: could not read the note', error);
      return 'gone';
    }
  }

  private delay(ms: number): Promise<void> {
    return new Promise((resolve) => window.setTimeout(resolve, ms));
  }

  // --------------------------------------------------- recognition settings

  /**
   * Settings window: a config.json snapshot, measurements and writing new
   * values. The interface lives here, all file and audio work is in
   * scripts/measure.py.
   */
  openMeasureWindow() {
    new MeasureModal(this.app, {
      loadConfig: () => this.readConfigSnapshot(),
      applyConfig: (values) => this.applyConfigValues(values),
      measure: (target, onEvent) => this.runMeasureTool(target, onEvent),
      blockedReason: () => this.measureBlockedReason(),
      stopMeasure: () => this.killTool()
    }, this.lang()).open();
  }

  private measureBlockedReason(): string | null {
    if (this.phase === 'idle') return null;

    return this.tr('measureBlocked');
  }

  private measureCommand(): { python: string; script: string } | null {
    const projectDir = this.projectDir();

    if (!projectDir) return null;

    const override = (this.settings.pythonPath ?? '').trim();
    const python = override.length > 0
      ? override
      : join(projectDir, '.venv', 'Scripts', 'python.exe');

    if (basename(python).toLowerCase() !== 'python.exe') return null;
    if (!existsSync(python)) return null;

    const script = join(projectDir, 'scripts', 'measure.py');

    if (!existsSync(script)) return null;

    return { python, script };
  }

  /** Runs measure.py: line by line stdout parsing, optional stdin input. */
  private runTool(
    args: string[],
    input?: string,
    onLine?: (line: string) => void
  ): Promise<ToolResult> {
    const command = this.measureCommand();

    if (!command) {
      return Promise.resolve({
        code: null,
        lines: [],
        error: this.tr('toolMissingPaths')
      });
    }

    return new Promise<ToolResult>((resolve) => {
      let child: ChildProcess;

      try {
        child = spawn(command.python, [command.script, ...args], {
          cwd: this.projectDir(),
          windowsHide: true,
          env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' },
          stdio: ['pipe', 'pipe', 'pipe']
        });
      } catch (error) {
        resolve({ code: null, lines: [], error: this.errorText(error) });
        return;
      }

      this.tool = child;

      const lines: string[] = [];
      let buffer = '';
      let stderr = '';

      child.stdout?.on('data', (data: Buffer) => {
        buffer += data.toString('utf8');
        const parts = buffer.split(/\r?\n/);
        buffer = parts.pop() ?? '';

        for (const part of parts) {
          const line = part.trim();

          if (line.length === 0) continue;

          lines.push(line);
          onLine?.(line);
        }
      });

      child.stderr?.on('data', (data: Buffer) => {
        stderr += data.toString('utf8');
      });

      child.on('error', (error: Error) => {
        if (this.tool === child) this.tool = null;
        resolve({ code: null, lines, error: this.errorText(error) });
      });

      child.on('exit', (code: number | null) => {
        if (this.tool === child) this.tool = null;
        resolve({ code, lines, error: stderr.trim() || null });
      });

      if (child.stdin) {
        if (input !== undefined) child.stdin.write(input);
        child.stdin.end();
      }
    });
  }

  private killTool(): void {
    const child = this.tool;
    this.tool = null;

    if (child && child.exitCode === null) {
      child.kill();
    }
  }

  private lastEvent(lines: string[]): ToolEvent | null {
    for (let index = lines.length - 1; index >= 0; index -= 1) {
      try {
        return JSON.parse(lines[index]) as ToolEvent;
      } catch {
        continue;
      }
    }

    return null;
  }

  private async readConfigSnapshot(): Promise<Record<string, unknown> | null> {
    const result = await this.runTool(['--dump', '--lang', this.lang()]);
    const event = this.lastEvent(result.lines);

    if (event && event.event === 'config' && event.config !== null && typeof event.config === 'object') {
      return event.config as Record<string, unknown>;
    }

    const detail = event && typeof event.text === 'string' ? event.text : result.error;
    new Notice(`Audio Notes: ${this.tr('noticeConfigNotRead', {
      text: detail ?? this.tr('toolNoAnswer')
    })}`);
    return null;
  }

  private async applyConfigValues(values: Record<string, unknown>): Promise<string[]> {
    const result = await this.runTool(
      ['--apply', '--lang', this.lang()],
      JSON.stringify({ values })
    );
    const event = this.lastEvent(result.lines);

    if (event && event.event === 'ok') return [];

    if (event && Array.isArray(event.errors)) {
      return event.errors.map((item) => String(item));
    }

    const detail = event && typeof event.text === 'string' ? event.text : result.error;
    return [detail ?? this.tr('toolNoAnswer')];
  }

  private async runMeasureTool(
    target: MeasureTarget,
    onEvent: (event: ToolEvent) => void
  ): Promise<string | null> {
    const result = await this.runTool(
      ['--measure', target, '--lang', this.lang()],
      undefined,
      (line) => {
        try {
          onEvent(JSON.parse(line) as ToolEvent);
        } catch {
          console.log(`[ANO] ${line}`);
        }
      }
    );

    if (result.error !== null && result.lines.length === 0) return result.error;

    return null;
  }

  private openSettings() {
    const appWithSetting = this.app as unknown as {
      setting?: { openTabById: (id: string) => void };
    };

    appWithSetting.setting?.openTabById(this.manifest.id);
  }

  // -------------------------------------------------------------- messages

  private handleMessage(raw: string) {
    let message: Record<string, unknown>;
    try {
      message = JSON.parse(raw) as Record<string, unknown>;
    } catch (error) {
      console.warn('Audio Notes: received a non-JSON message', raw, error);
      return;
    }

    if (message.type === 'ready') {
      this.handleReady();
      return;
    }

    if (message.type === 'status') {
      const text = typeof message.message === 'string' ? message.message : '';
      this.handleStatus(text);
      return;
    }

    if (message.type === 'error') {
      const text = typeof message.message === 'string' ? message.message : 'Python error';
      this.lastServerError = text;
      new Notice(`Audio Notes: ${text}`);
      this.setStatusBar(this.tr('statusError'));
      return;
    }

    if (message.type === 'activity') {
      const activity = message as unknown as ActivityMessage;
      const speaker = this.toSpeaker(activity.speaker);
      if (speaker) this.sessionPanel()?.setActivity(speaker, activity.active === true);
      return;
    }

    if (message.type !== 'transcript') return;

    const item = message as unknown as TranscriptMessage;
    const speaker = this.toSpeaker(item.speaker);

    if (speaker) {
      this.sessionPanel()?.setActivity(speaker, Boolean(item.text && item.text.trim()));
    }

    if (item.final === false) {
      if (speaker) this.sessionPanel()?.setPartial(speaker, item.text ?? '');
      return;
    }

    if (!item.text || !item.text.trim()) return;
    if (item.id && this.seenIds.has(item.id)) return;
    if (item.id) this.seenIds.add(item.id);

    // Sequential insertion: otherwise two adjacent finals may swap places.
    this.appendQueue = this.appendQueue
      .then(() => this.appendTranscript(item))
      .catch((error: unknown) => console.error('Audio Notes: append queue', error));
  }

  private handleReady() {
    this.ready = true;
    this.clearReadyTimer();

    // While preparing, the ready signal must not reset the state.
    if (this.phase === 'starting') return;

    this.phase = 'idle';
    // The session is closed: the note is no longer the owner, the socket stays.
    this.sessionFile = null;
    this.refreshPanels();
    this.setStatusBar('');
  }

  private handleStatus(text: string) {
    // Any status from the server means it is alive: extend the start timeout,
    // otherwise loading models looks like a hang.
    if (this.phase === 'starting') this.startStartingTimer();

    if (this.matchesStatus(text, 'statusLoadingModels')) {
      this.modelsLoading = true;
      this.setStatusBar(text);
      this.refreshPanels();
      return;
    }

    if (this.matchesStatus(text, 'statusRecording')) {
      this.modelsLoading = false;
      this.phase = 'recording';
      this.clearReadyTimer();
      this.clearStartingTimer();
      this.refreshPanels();
      this.setStatusBar(text);
      return;
    }

    if (text.length === 0) {
      // Recording stopped: no new fragments. The button re-enables on ready.
      this.refreshPanels();
      this.setStatusBar('');
      return;
    }

    this.refreshPanels();
    this.setStatusBar(text);
  }

  /**
   * The server sends already formatted status texts, so compare against both
   * languages: the interface may be switched while a session is running.
   */
  private matchesStatus(text: string, key: string): boolean {
    return text === t('ru', key) || text === t('en', key) || text === this.tr(key);
  }

  private toSpeaker(value: unknown): Speaker | null {
    if (value === 'mic') return 'mic';
    if (value === 'system') return 'system';
    return null;
  }

  private async appendTranscript(item: TranscriptMessage) {
    const file = this.sessionFile;

    if (!file || !(this.app.vault.getAbstractFileByPath(file.path) instanceof TFile)) {
      new Notice(`Audio Notes: ${this.tr('noticeNoStoredNote')}.`);
      return;
    }

    const speaker = item.speaker === 'mic' ? this.tr('panelMe')
      : item.speaker === 'system' ? this.otherLetter()
      : (item.speaker || '?');

    const block = `**(${speaker}):**\n${item.text.trim()}`;

    try {
      await this.app.vault.process(file, (content) => {
        const separator = content.length === 0 ? '' : (content.endsWith('\n') ? '\n' : '\n\n');
        return `${content}${separator}${block}\n`;
      });
    } catch (error) {
      console.error(`Audio Notes: append failed: ${file.path}`, error);
      new Notice(`Audio Notes: ${this.tr('noticeAppendFailed', { text: this.errorText(error) })}`);
    }
  }
}

class AudioNotesSettingTab extends PluginSettingTab {
  plugin: AudioNotesPlugin;

  constructor(app: App, plugin: AudioNotesPlugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  display(): void {
    const { containerEl } = this;
    const tr = (key: string): string => this.plugin.tr(key);

    containerEl.empty();

    containerEl.createEl('h2', { text: 'Audio Notes' });

    new Setting(containerEl)
      .setName(tr('settingsParamsName'))
      .setDesc(tr('settingsParamsDesc'))
      .addButton((button) => button
        .setButtonText(tr('settingsParamsButton'))
        .setCta()
        .onClick(() => this.plugin.openMeasureWindow()));

    new Setting(containerEl)
      .setName(tr('settingsFolderName'))
      .setDesc(tr('settingsFolderDesc'))
      .addText((text) => text
        .setPlaceholder('Notes/Meetings')
        .setValue(this.plugin.settings.notesFolder)
        .onChange(async (value) => {
          this.plugin.settings.notesFolder = value.trim();
          await this.plugin.saveSettings();
          this.plugin.refreshPanels();
        }));

    new Setting(containerEl)
      .setName(tr('settingsOtherName'))
      .setDesc(tr('settingsOtherNameDesc'))
      .addText((text) => text
        .setPlaceholder(tr('panelDefaultOther'))
        .setValue(this.plugin.settings.otherName)
        .onChange(async (value) => {
          this.plugin.settings.otherName = value;
          await this.plugin.saveSettings();
          this.plugin.refreshPanels();
        }));

    new Setting(containerEl)
      .setName(tr('settingsLanguageName'))
      .setDesc(tr('settingsLanguageDesc'))
      .addDropdown((dropdown) => dropdown
        .addOption('ru', tr('languageRu'))
        .addOption('en', tr('languageEn'))
        .setValue(this.plugin.settings.lang)
        .onChange(async (value) => {
          this.plugin.settings.lang = value === 'ru' ? 'ru' : 'en';
          await this.plugin.saveSettings();
          this.plugin.applyLanguage();
          this.display();
        }));

    new Setting(containerEl)
      .setName(tr('settingsWsName'))
      .setDesc(tr('settingsWsDesc'))
      .addText((text) => text
        .setPlaceholder('ws://127.0.0.1:8765')
        .setValue(this.plugin.settings.websocketUrl)
        .onChange(async (value) => {
          this.plugin.settings.websocketUrl = value.trim() || DEFAULT_SETTINGS.websocketUrl;
          await this.plugin.saveSettings();
        }));

    containerEl.createEl('h3', { text: tr('settingsSectionPython') });

    new Setting(containerEl)
      .setName(tr('settingsProjectName'))
      .setDesc(tr('settingsProjectDesc'))
      .addText((text) => text
        .setPlaceholder('C:\\Projects\\audio-notes-obsidian')
        .setValue(this.plugin.settings.projectDir)
        .onChange(async (value) => {
          this.plugin.settings.projectDir = value.trim();
          await this.plugin.saveSettings();
        }));

    new Setting(containerEl)
      .setName(tr('settingsPythonName'))
      .setDesc(tr('settingsPythonDesc'))
      .addText((text) => text
        .setPlaceholder(tr('settingsPythonPlaceholder'))
        .setValue(this.plugin.settings.pythonPath)
        .onChange(async (value) => {
          this.plugin.settings.pythonPath = value.trim();
          await this.plugin.saveSettings();
        }));

    new Setting(containerEl)
      .setName(tr('settingsArgsName'))
      .setDesc(tr('settingsArgsDesc'))
      .addText((text) => text
        .setPlaceholder('--demo')
        .setValue(this.plugin.settings.serverArgs)
        .onChange(async (value) => {
          this.plugin.settings.serverArgs = value.trim();
          await this.plugin.saveSettings();
        }));

    containerEl.createEl('h3', { text: tr('settingsSectionDiag') });

    const diagEl = containerEl.createDiv({ cls: 'ano-diag-block' });
    void this.renderDiagnostics(diagEl);
  }

  private async renderDiagnostics(el: HTMLElement) {
    el.empty();

    const pre = el.createEl('pre', { cls: 'ano-diag' });
    pre.setText((await this.plugin.stateLines()).join('\n'));

    new Setting(el).addButton((button) => button
      .setButtonText(this.plugin.tr('settingsDiagRefresh'))
      .onClick(() => void this.renderDiagnostics(el)));
  }
}
