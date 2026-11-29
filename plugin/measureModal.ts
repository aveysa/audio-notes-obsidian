import { App, Modal, Notice } from 'obsidian';

import { describeParam, t, type Lang } from './strings';

/** Which channel is being measured. */
export type MeasureTarget = 'mic' | 'system';

export interface ToolEvent {
  event?: string;
  text?: string;
  seconds?: number;
  values?: Record<string, unknown>;
  errors?: unknown[];
  config?: unknown;
}

/** Everything the window needs from the plugin; the logic stays in main.ts. */
export interface MeasureHost {
  loadConfig(): Promise<Record<string, unknown> | null>;
  applyConfig(values: Record<string, unknown>): Promise<string[]>;
  measure(target: MeasureTarget, onEvent: (event: ToolEvent) => void): Promise<string | null>;
  /** Reason why a measurement is not allowed right now, or null. */
  blockedReason(): string | null;
  stopMeasure(): void;
}

interface ConfigRow {
  path: string;
  original: unknown;
  input: HTMLInputElement;
  cell: HTMLElement;
}

interface FlatEntry {
  path: string;
  value: unknown;
}

/** Flat list of settings: `gate.silence_db`, `audio.mic.device`, … */
function flatten(value: Record<string, unknown>, prefix = ''): FlatEntry[] {
  const rows: FlatEntry[] = [];

  for (const [key, item] of Object.entries(value)) {
    const path = prefix.length > 0 ? `${prefix}.${key}` : key;

    if (item !== null && typeof item === 'object' && !Array.isArray(item)) {
      rows.push(...flatten(item as Record<string, unknown>, path));
      continue;
    }

    rows.push({ path, value: item });
  }

  return rows;
}

function show(lang: Lang, value: unknown): string {
  if (value === null) return t(lang, 'measureEmpty');
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  return String(value);
}

/**
 * Settings window: current values from config.json, a channel measurement,
 * manual editing and writing the result back. Measurement formulas are
 * described in the passport, section 8.
 */
export class MeasureModal extends Modal {
  private readonly host: MeasureHost;
  private readonly lang: Lang;

  private rows: ConfigRow[] = [];
  private statusEl: HTMLElement | null = null;
  private hintEl: HTMLElement | null = null;
  private measureButtons: HTMLButtonElement[] = [];
  private saveButton: HTMLButtonElement | null = null;
  private busy = false;

  constructor(app: App, host: MeasureHost, lang: Lang) {
    super(app);
    this.host = host;
    this.lang = lang;
  }

  onOpen(): void {
    this.modalEl.addClass('ano-setup-modal');
    this.contentEl.addClass('ano-setup');
    void this.build();
  }

  onClose(): void {
    this.host.stopMeasure();
    this.contentEl.empty();
  }

  // ---------------------------------------------------------------- build

  private tr(key: string, params?: Record<string, string | number>): string {
    return t(this.lang, key, params);
  }

  private async build(): Promise<void> {
    const { contentEl } = this;
    const blocked = this.host.blockedReason();

    contentEl.empty();
    contentEl.createEl('h2', { text: this.tr('measureTitle') });
    contentEl.createEl('p', { cls: 'ano-setup-hint', text: this.tr('measureHint') });

    const buttons = contentEl.createDiv({ cls: 'ano-setup-buttons' });
    this.measureButtons = [];

    const micButton = buttons.createEl('button', {
      cls: 'mod-cta',
      text: this.tr('measureButtonMic')
    });
    micButton.addEventListener('click', () => void this.runMeasure('mic'));
    this.measureButtons.push(micButton);

    const systemButton = buttons.createEl('button', {
      text: this.tr('measureButtonSystem')
    });
    systemButton.addEventListener('click', () => void this.runMeasure('system'));
    this.measureButtons.push(systemButton);

    this.hintEl = contentEl.createEl('p', { cls: 'ano-setup-hint', text: '' });
    this.statusEl = contentEl.createEl('p', {
      cls: 'ano-setup-status',
      text: this.tr('measureStatusLoading')
    });

    if (blocked) {
      this.hintEl.setText(blocked);
      this.setMeasureEnabled(false);
    }

    // Buttons are created up front: they are needed even when the config
    // cannot be read.
    const footer = contentEl.createDiv({ cls: 'ano-setup-footer' });

    this.saveButton = footer.createEl('button', {
      cls: 'mod-cta',
      text: this.tr('measureSave')
    });
    this.saveButton.addEventListener('click', () => void this.save());

    const cancelButton = footer.createEl('button', { text: this.tr('measureCancel') });
    cancelButton.addEventListener('click', () => this.close());

    const config = await this.host.loadConfig();

    if (!config) {
      this.setStatus(this.tr('measureStatusConfigFail'));
      contentEl.appendChild(footer);
      return;
    }

    this.renderTable(config);
    contentEl.appendChild(footer);

    if (!blocked) {
      this.setStatus(this.tr('measureStatusReady'));
      this.setMeasureEnabled(true);
    }
  }

  private renderTable(config: Record<string, unknown>): void {
    const table = this.contentEl.createEl('table', { cls: 'ano-setup-table' });
    const head = table.createEl('thead').createEl('tr');

    head.createEl('th', { text: this.tr('measureColumnParam') });
    head.createEl('th', { text: this.tr('measureColumnCurrent') });
    head.createEl('th', { text: this.tr('measureColumnNew') });

    const body = table.createEl('tbody');
    this.rows = [];

    for (const entry of flatten(config)) {
      const tr = body.createEl('tr');
      const pathCell = tr.createEl('td', { cls: 'ano-setup-path' });

      pathCell.createDiv({ cls: 'ano-setup-key', text: entry.path });

      const doc = describeParam(this.lang, entry.path);

      if (doc.length > 0) {
        pathCell.createDiv({ cls: 'ano-setup-doc', text: doc });
      }

      tr.createEl('td', { cls: 'ano-setup-as-is', text: show(this.lang, entry.value) });

      const cell = tr.createEl('td');
      const input = cell.createEl('input', { cls: 'ano-setup-input' });
      const row: ConfigRow = { path: entry.path, original: entry.value, input, cell };

      if (typeof entry.value === 'boolean') {
        input.type = 'checkbox';
        input.addClass('ano-setup-check');
        input.checked = entry.value;
      } else {
        input.type = 'text';
        input.value = entry.value === null ? '' : String(entry.value);
      }

      input.addEventListener('input', () => this.markChanged(row));
      this.rows.push(row);
    }
  }

  // ------------------------------------------------------------ measurement

  private async runMeasure(target: MeasureTarget): Promise<void> {
    if (this.busy) return;

    const blocked = this.host.blockedReason();

    if (blocked) {
      new Notice(`Audio Notes: ${blocked}`);
      return;
    }

    this.setBusy(true);
    this.setStatus(this.tr(target === 'mic' ? 'measureStartMic' : 'measureStartSystem'));

    const failure = await this.host.measure(target, (event) => this.onEvent(event));

    this.setBusy(false);

    if (failure) {
      this.setStatus(this.tr('measureErrorPrefix', { text: failure }));
      return;
    }

    if (this.hintEl) this.hintEl.setText('');
  }

  private onEvent(event: ToolEvent): void {
    const kind = event.event ?? '';

    if (kind === 'stage') {
      const text = event.text ?? '';
      const seconds = typeof event.seconds === 'number' ? Math.round(event.seconds) : 0;

      this.setStatus(
        seconds > 0 ? this.tr('measureStageSeconds', { text, seconds }) : text
      );
      return;
    }

    if (kind === 'error') {
      this.setStatus(this.tr('measureErrorPrefix', {
        text: event.text ?? this.tr('measureResultNone')
      }));
      return;
    }

    if (kind === 'result') {
      const applied = this.applyResult(event.values);

      this.setStatus(
        this.tr(applied > 0 ? 'measureResultOk' : 'measureResultNone')
      );
    }
  }

  private applyResult(values: Record<string, unknown> | undefined): number {
    if (!values) return 0;

    let applied = 0;

    for (const [path, value] of Object.entries(values)) {
      const row = this.rows.find((item) => item.path === path);

      if (!row) continue;

      if (typeof row.original === 'boolean') {
        row.input.checked = value === true;
      } else {
        row.input.value = value === null ? '' : String(value);
      }

      row.cell.addClass('is-new');
      applied += 1;
    }

    return applied;
  }

  // ---------------------------------------------------------------- editing

  private markChanged(row: ConfigRow): void {
    const current = typeof row.original === 'boolean'
      ? String(row.input.checked)
      : row.input.value;
    const original = typeof row.original === 'boolean'
      ? String(row.original)
      : (row.original === null ? '' : String(row.original));

    row.cell.toggleClass('is-edited', current !== original);
  }

  private collect(): { values: Record<string, unknown>; errors: string[] } {
    const values: Record<string, unknown> = {};
    const errors: string[] = [];

    for (const row of this.rows) {
      if (typeof row.original === 'boolean') {
        values[row.path] = row.input.checked;
        continue;
      }

      const text = row.input.value.trim();

      if (row.original === null) {
        values[row.path] = text.length > 0 ? text : null;
        continue;
      }

      if (typeof row.original === 'number') {
        const parsed = Number(text.replace(',', '.'));

        if (!Number.isFinite(parsed)) {
          errors.push(this.tr('measureNumberExpected', { path: row.path }));
          continue;
        }

        values[row.path] = parsed;
        continue;
      }

      values[row.path] = text;
    }

    return { values, errors };
  }

  private async save(): Promise<void> {
    if (this.busy) return;

    const { values, errors } = this.collect();

    if (errors.length > 0) {
      this.setStatus(this.tr('measureSaveFailed', { text: errors[0] }));
      return;
    }

    this.setBusy(true);
    const problems = await this.host.applyConfig(values);
    this.setBusy(false);

    if (problems.length === 0) {
      new Notice(`Audio Notes: ${this.tr('noticeParamsSaved')}`);
      this.close();
      return;
    }

    this.setStatus(this.tr('measureSaveFailed', { text: problems[0] }));
  }

  // ----------------------------------------------------------------- state

  private setStatus(text: string): void {
    this.statusEl?.setText(text);
  }

  private setBusy(busy: boolean): void {
    this.busy = busy;
    this.setMeasureEnabled(!busy);
    if (this.saveButton) this.saveButton.disabled = busy;
  }

  private setMeasureEnabled(enabled: boolean): void {
    for (const button of this.measureButtons) button.disabled = !enabled;
  }
}
