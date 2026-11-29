import { setIcon } from 'obsidian';

export type PanelStatus = 'idle' | 'starting' | 'loading' | 'recording' | 'error';

type Speaker = 'mic' | 'system';

/** Everything the panel needs to render, already translated by main.ts. */
export interface PanelTexts {
  me: string;
  other: string;
  start: string;
  stop: string;
  statusIdle: string;
  statusStarting: string;
  statusLoading: string;
  statusRecording: string;
  statusError: string;
  infoTitle: string;
  panicTitle: string;
}

const IDLE_ICON: Record<Speaker, string> = {
  mic: 'mic-off',
  system: 'volume-x'
};

const ACTIVE_ICON: Record<Speaker, string> = {
  mic: 'mic',
  system: 'volume-2'
};

export interface PanelCallbacks {
  onStart: () => void;
  onStop: () => void;
  onPanic: () => void;
  onInfo: () => void;
}

interface ChannelRow {
  labelEl: HTMLElement;
  activityEl: HTMLElement;
  textEl: HTMLElement;
}

export class AudioNotesPanel {
  readonly el: HTMLElement;

  private readonly callbacks: PanelCallbacks;

  private readonly actionButton: HTMLButtonElement;
  private readonly actionIconEl: HTMLElement;
  private readonly actionLabelEl: HTMLElement;
  private readonly statusEl: HTMLElement;
  private readonly infoButton: HTMLButtonElement;
  private readonly panicButton: HTMLButtonElement;
  private readonly rows: Record<Speaker, ChannelRow>;

  private texts: PanelTexts;
  private status: PanelStatus = 'idle';
  /** Custom status text, for example an error coming from Python. */
  private statusMessage: string | null = null;
  private ready = false;

  constructor(parent: HTMLElement, texts: PanelTexts, callbacks: PanelCallbacks) {
    this.texts = texts;
    this.callbacks = callbacks;

    this.el = parent.createDiv({ cls: 'ano-panel' });

    const firstRow = this.el.createDiv({ cls: 'ano-row ano-row-first' });

    this.actionButton = firstRow.createEl('button', {
      cls: 'ano-btn',
      attr: { type: 'button' }
    });

    this.actionIconEl = this.actionButton.createSpan({ cls: 'ano-btn-icon' });
    this.actionLabelEl = this.actionButton.createSpan({ cls: 'ano-btn-label' });

    this.actionButton.addEventListener('click', () => {
      if (this.status === 'recording') this.callbacks.onStop();
      else this.callbacks.onStart();
    });

    this.statusEl = firstRow.createSpan({ cls: 'ano-status' });

    this.infoButton = firstRow.createEl('button', {
      cls: 'ano-panic',
      attr: { type: 'button', 'aria-label': texts.infoTitle }
    });
    setIcon(this.infoButton, 'info');
    this.infoButton.addEventListener('click', () => this.callbacks.onInfo());

    this.panicButton = firstRow.createEl('button', {
      cls: 'ano-panic',
      attr: { type: 'button', 'aria-label': texts.panicTitle }
    });
    setIcon(this.panicButton, 'zap-off');
    this.panicButton.addEventListener('click', () => this.callbacks.onPanic());

    this.rows = {
      system: this.createChannelRow('system'),
      mic: this.createChannelRow('mic')
    };

    this.setStatus('idle');
    this.setPartial('system', '');
    this.setPartial('mic', '');
    this.setActivity('system', false);
    this.setActivity('mic', false);
  }

  private createChannelRow(speaker: Speaker): ChannelRow {
    const row = this.el.createDiv({ cls: 'ano-row ano-channel' });

    const labelEl = row.createSpan({
      cls: 'ano-label',
      text: speaker === 'mic' ? this.texts.me : this.texts.other
    });
    const activityEl = row.createSpan({ cls: 'ano-activity' });
    setIcon(activityEl, IDLE_ICON[speaker]);

    const textEl = row.createSpan({ cls: 'ano-text' });

    return { labelEl, activityEl, textEl };
  }

  /** Apply new translations or a new name of the other party. */
  setTexts(texts: PanelTexts): void {
    this.texts = texts;

    this.rows.system.labelEl.setText(texts.other);
    this.rows.mic.labelEl.setText(texts.me);

    this.infoButton.setAttr('aria-label', texts.infoTitle);
    this.panicButton.setAttr('aria-label', texts.panicTitle);

    this.statusEl.setText(this.statusMessage ?? this.statusText());
    this.updateButton();
  }

  private statusText(): string {
    switch (this.status) {
      case 'starting': return this.texts.statusStarting;
      case 'loading': return this.texts.statusLoading;
      case 'recording': return this.texts.statusRecording;
      case 'error': return this.texts.statusError;
      default: return this.texts.statusIdle;
    }
  }

  private updateButton(): void {
    const isRecording = this.status === 'recording';
    const isBusy = this.status === 'starting' || this.status === 'loading';

    this.actionButton.toggleClass('is-stop', isRecording);
    this.actionButton.disabled = isBusy || (!isRecording && !this.ready);

    setIcon(this.actionIconEl, isRecording ? 'square' : 'play');
    this.actionLabelEl.setText(isRecording ? this.texts.stop : this.texts.start);
  }

  setStatus(status: PanelStatus, message?: string): void {
    this.status = status;
    this.statusMessage = message ?? null;

    this.statusEl.setText(this.statusMessage ?? this.statusText());
    this.updateButton();

    // Outside recording the channels cannot be speaking: otherwise the icon
    // sticks in its last state when no activity event arrives.
    if (status !== 'recording') this.clearChannels();
  }

  /** The server can accept start. While false the button stays disabled. */
  setReady(ready: boolean): void {
    this.ready = ready;
    this.updateButton();
  }

  setPartial(speaker: Speaker, text: string): void {
    const row = this.rows[speaker];
    const value = (text ?? '').replace(/\s+/g, ' ').trim();

    row.textEl.setText(value);
    row.textEl.toggleClass('is-empty', value.length === 0);
  }

  setActivity(speaker: Speaker, active: boolean): void {
    const row = this.rows[speaker];

    row.activityEl.toggleClass('is-active', active);
    setIcon(row.activityEl, active ? ACTIVE_ICON[speaker] : IDLE_ICON[speaker]);
  }

  clearPartials(): void {
    this.setPartial('mic', '');
    this.setPartial('system', '');
  }

  /** Clear partial texts and speech indicators of both channels. */
  clearChannels(): void {
    this.clearPartials();
    this.setActivity('mic', false);
    this.setActivity('system', false);
  }

  destroy(): void {
    this.el.remove();
  }
}
