/// <reference types="vite/client" />

import { keymaps, type KeymapKey } from '../src/io/mapping/keymap';
import { getMidiSupportInfo, inputController } from '../src/io/midi/input-controller';
import {
  PROCESSORS,
  type ControlSpec,
  type PlaygroundProcessorSpec,
  type RangeControlSpec,
} from './processors';
import { BUILTIN_SAMPLES, decodeSampleFile, type LoadedSample } from './samples';

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'] as const;
const MAX_LOG_LINES = 14;
const DEFAULT_VELOCITY = 108; // MIDI 0-127 (~85%)

function midiToName(midi: number): string {
  const octave = Math.floor(midi / 12) - 1;
  return `${NOTE_NAMES[((midi % 12) + 12) % 12]}${octave}`;
}

function mustEl<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Missing element #${id}`);
  return el as T;
}

class PlaygroundApp {
  #ctx: AudioContext | null = null;
  #node: AudioWorkletNode | null = null;
  #masterGain: GainNode | null = null;
  #spec: PlaygroundProcessorSpec = PROCESSORS[0];
  #sample: LoadedSample | null = null;
  #selectedBuiltinId = BUILTIN_SAMPLES[0].id;

  #values = new Map<string, number | boolean | string>();
  #rangeInputs = new Map<string, { input: HTMLInputElement; valueEl: HTMLElement }>();
  #triggerSeq = 1;

  #activeNotes = new Map<number, number>(); // midiNote -> refCount across keyboard/MIDI/pads/hold
  #sentNotes = new Set<number>(); // midiNotes sent to the current #node
  #heldKeys = new Map<string, number>(); // KeyboardEvent.code -> midiNote
  #holdNote: number | null = null;
  #keymapKey: KeymapKey = 'piano';
  #octaveShift = 0;

  #midiEnabled = false;
  #autoReload = true;
  #bootPromise: Promise<boolean> | null = null;
  #logLines: string[] = [];

  // DOM refs
  #statusEl = mustEl<HTMLElement>('status');
  #processorSelect = mustEl<HTMLSelectElement>('processor-select');
  #sampleSelect = mustEl<HTMLSelectElement>('sample-select');
  #fileInput = mustEl<HTMLInputElement>('file-input');
  #reloadBtn = mustEl<HTMLButtonElement>('reload-btn');
  #autoReloadInput = mustEl<HTMLInputElement>('auto-reload');
  #resetBtn = mustEl<HTMLButtonElement>('reset-btn');
  #midiBtn = mustEl<HTMLButtonElement>('midi-btn');
  #midiStatusEl = mustEl<HTMLElement>('midi-status');
  #keymapSelect = mustEl<HTMLSelectElement>('keymap-select');
  #octaveEl = mustEl<HTMLElement>('octave-display');
  #octaveDownBtn = mustEl<HTMLButtonElement>('octave-down');
  #octaveUpBtn = mustEl<HTMLButtonElement>('octave-up');
  #holdBtn = mustEl<HTMLButtonElement>('hold-btn');
  #panicBtn = mustEl<HTMLButtonElement>('panic-btn');
  #padsEl = mustEl<HTMLElement>('pads');
  #controlsEl = mustEl<HTMLElement>('controls');
  #sampleInfoEl = mustEl<HTMLElement>('sample-info');
  #notesInfoEl = mustEl<HTMLElement>('notes-info');
  #playheadInfoEl = mustEl<HTMLElement>('playhead-info');
  #loopInfoEl = mustEl<HTMLElement>('loop-info');
  #logEl = mustEl<HTMLElement>('event-log');

  init(): void {
    this.#populateProcessorSelect();
    this.#populateSampleSelect();
    this.#populateKeymapSelect();
    this.#renderPads();
    this.#resetDefaultsForSpec();
    this.#renderControls();
    this.#bindUi();
    this.#bindKeyboard();
    this.#bindDragAndDrop();
    this.#bindHotReload();
    this.#updateMidiStatus();
    this.#setStatus('Idle — play a key, click a pad, or click Reload worklet to start audio.');
  }

  #populateProcessorSelect(): void {
    this.#processorSelect.innerHTML = '';
    for (const spec of PROCESSORS) {
      const opt = document.createElement('option');
      opt.value = spec.id;
      opt.textContent = spec.label;
      this.#processorSelect.append(opt);
    }
    this.#processorSelect.value = this.#spec.id;
  }

  #populateSampleSelect(): void {
    this.#sampleSelect.innerHTML = '';
    for (const sample of BUILTIN_SAMPLES) {
      const opt = document.createElement('option');
      opt.value = sample.id;
      opt.textContent = sample.label;
      this.#sampleSelect.append(opt);
    }
    this.#sampleSelect.value = this.#selectedBuiltinId;
  }

  #populateKeymapSelect(): void {
    this.#keymapSelect.innerHTML = '';
    for (const key of Object.keys(keymaps) as KeymapKey[]) {
      const opt = document.createElement('option');
      opt.value = key;
      opt.textContent = key;
      this.#keymapSelect.append(opt);
    }
    this.#keymapSelect.value = this.#keymapKey;
  }

  #renderPads(): void {
    this.#padsEl.innerHTML = '';
    for (let midi = 60; midi <= 72; midi++) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'pad';
      btn.dataset.midi = String(midi);
      const name = midiToName(midi);
      btn.textContent = name;
      if (name.includes('#')) btn.classList.add('sharp');

      let activePointer: number | null = null;
      btn.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        btn.setPointerCapture(e.pointerId);
        activePointer = e.pointerId;
        void this.#triggerNoteOn(midi, DEFAULT_VELOCITY);
      });
      const release = (e: PointerEvent) => {
        if (activePointer !== e.pointerId) return;
        activePointer = null;
        this.#triggerNoteOff(midi);
      };
      btn.addEventListener('pointerup', release);
      btn.addEventListener('pointercancel', release);
      this.#padsEl.append(btn);
    }
  }

  #resetDefaultsForSpec(): void {
    this.#values.clear();
    const duration = this.#sample?.durationSeconds;
    for (const ctrl of this.#spec.controls) {
      if (ctrl.kind === 'range' && ctrl.defaultToDuration && duration !== undefined) {
        this.#values.set(ctrl.id, duration);
      } else {
        this.#values.set(ctrl.id, ctrl.defaultValue);
      }
    }
  }

  #renderControls(): void {
    this.#controlsEl.innerHTML = '';
    this.#rangeInputs.clear();

    const groups = new Map<string, ControlSpec[]>();
    for (const ctrl of this.#spec.controls) {
      const list = groups.get(ctrl.group) ?? [];
      list.push(ctrl);
      groups.set(ctrl.group, list);
    }

    for (const [groupName, controls] of groups) {
      const section = document.createElement('section');
      section.className = 'control-group';

      const heading = document.createElement('h2');
      heading.textContent = groupName;
      section.append(heading);

      const grid = document.createElement('div');
      grid.className = 'control-grid';

      for (const ctrl of controls) {
        grid.append(this.#createControlRow(ctrl));
      }

      section.append(grid);
      this.#controlsEl.append(section);
    }

    this.#syncDurationBounds(false);
  }

  #createControlRow(ctrl: ControlSpec): HTMLElement {
    const row = document.createElement('label');
    row.className = `control-row control-${ctrl.kind}`;

    const labelEl = document.createElement('span');
    labelEl.className = 'control-label';
    labelEl.textContent = ctrl.label;
    row.append(labelEl);

    if (ctrl.kind === 'range') {
      const current = Number(this.#values.get(ctrl.id) ?? ctrl.defaultValue);
      const input = document.createElement('input');
      input.type = 'range';
      input.min = String(ctrl.min);
      input.max = String(ctrl.max);
      input.step = String(ctrl.step);
      input.value = String(current);

      const valueEl = document.createElement('span');
      valueEl.className = 'control-value';
      valueEl.textContent = this.#formatRangeValue(ctrl, current);

      input.addEventListener('input', () => {
        const next = Number(input.value);
        this.#values.set(ctrl.id, next);
        valueEl.textContent = this.#formatRangeValue(ctrl, next);
        if (this.#node && this.#ctx) {
          ctrl.apply(this.#node, this.#ctx, next);
        }
      });

      this.#rangeInputs.set(ctrl.id, { input, valueEl });
      row.append(input, valueEl);
    } else if (ctrl.kind === 'toggle') {
      const current = Boolean(this.#values.get(ctrl.id) ?? ctrl.defaultValue);
      const input = document.createElement('input');
      input.type = 'checkbox';
      input.checked = current;
      input.addEventListener('change', () => {
        const next = input.checked;
        this.#values.set(ctrl.id, next);
        if (this.#node && this.#ctx) {
          ctrl.apply(this.#node, this.#ctx, next);
        }
      });
      row.append(input);
    } else {
      const current = String(this.#values.get(ctrl.id) ?? ctrl.defaultValue);
      const select = document.createElement('select');
      for (const opt of ctrl.options) {
        const optEl = document.createElement('option');
        optEl.value = opt.value;
        optEl.textContent = opt.label;
        select.append(optEl);
      }
      select.value = current;
      select.addEventListener('change', () => {
        const next = select.value;
        this.#values.set(ctrl.id, next);
        if (this.#node && this.#ctx) {
          ctrl.apply(this.#node, this.#ctx, next);
        }
      });
      row.append(select);
    }

    return row;
  }

  #formatRangeValue(ctrl: RangeControlSpec, value: number): string {
    const decimals = ctrl.step < 0.001 ? 4 : ctrl.step < 0.01 ? 3 : ctrl.step < 1 ? 2 : 0;
    return `${value.toFixed(decimals)}${ctrl.unit ?? ''}`;
  }

  #syncDurationBounds(resetToDuration: boolean): void {
    const duration = this.#sample?.durationSeconds;
    if (duration === undefined) return;

    for (const ctrl of this.#spec.controls) {
      if (ctrl.kind !== 'range' || !ctrl.boundsFromDuration) continue;
      const refs = this.#rangeInputs.get(ctrl.id);
      if (!refs) continue;

      const max = Math.max(0.01, duration);
      refs.input.max = String(max);

      let value = Number(this.#values.get(ctrl.id) ?? ctrl.defaultValue);
      if (resetToDuration && ctrl.defaultToDuration) {
        value = max;
      } else {
        value = Math.min(max, Math.max(ctrl.min, value));
      }

      this.#values.set(ctrl.id, value);
      refs.input.value = String(value);
      refs.valueEl.textContent = this.#formatRangeValue(ctrl, value);
      if (this.#node && this.#ctx) {
        ctrl.apply(this.#node, this.#ctx, value);
      }
    }
  }

  #applyAllControls(): void {
    if (!this.#node || !this.#ctx) return;
    for (const ctrl of this.#spec.controls) {
      const value = this.#values.get(ctrl.id);
      if (value === undefined) continue;
      if (ctrl.kind === 'range') ctrl.apply(this.#node, this.#ctx, Number(value));
      else if (ctrl.kind === 'toggle') ctrl.apply(this.#node, this.#ctx, Boolean(value));
      else ctrl.apply(this.#node, this.#ctx, String(value));
    }
  }

  async #ensureAudio(): Promise<boolean> {
    if (this.#bootPromise) return this.#bootPromise;
    if (this.#ctx && this.#node) {
      if (this.#ctx.state === 'suspended') {
        await this.#ctx.resume();
      }
      return true;
    }
    return this.#bootProcessor('Started audio');
  }

  #bootProcessor(reason: string): Promise<boolean> {
    if (this.#bootPromise) return this.#bootPromise;
    const promise = this.#runBootProcessor(reason).finally(() => {
      if (this.#bootPromise === promise) {
        this.#bootPromise = null;
      }
    });
    this.#bootPromise = promise;
    return promise;
  }

  async #runBootProcessor(reason: string): Promise<boolean> {
    this.#setStatus(`Loading ${this.#spec.processorName}...`);

    try {
      this.#sentNotes.clear();

      if (this.#node) {
        this.#node.port.onmessage = null;
        this.#node.disconnect();
        this.#node = null;
      }
      if (this.#masterGain) {
        this.#masterGain.disconnect();
        this.#masterGain = null;
      }
      if (this.#ctx) {
        await this.#ctx.close();
        this.#ctx = null;
      }

      const ctx = new AudioContext();
      if (ctx.state === 'suspended') {
        await ctx.resume();
      }

      const moduleUrl = `/__worklet?entry=${encodeURIComponent(this.#spec.entry)}&t=${Date.now()}`;
      await ctx.audioWorklet.addModule(moduleUrl);

      const masterGain = ctx.createGain();
      masterGain.gain.value = 0.9;
      masterGain.connect(ctx.destination);

      const node = this.#spec.createNode(ctx, masterGain);
      node.onprocessorerror = (event) => {
        const message =
          event instanceof ErrorEvent ? event.message : 'AudioWorklet processor error';
        this.#appendLog(`ERROR: ${message}`);
        this.#setStatus(`Processor error: ${message}`, true);
      };
      node.port.onmessage = (event: MessageEvent<unknown>) => {
        this.#handleProcessorMessage(event.data);
      };

      this.#ctx = ctx;
      this.#masterGain = masterGain;
      this.#node = node;

      if (!this.#sample) {
        this.#sample = this.#createBuiltinSample(this.#selectedBuiltinId, ctx.sampleRate);
        this.#updateSampleReadout();
        this.#syncDurationBounds(true);
      } else {
        this.#syncDurationBounds(false);
      }

      this.#spec.onReady?.(node, ctx);
      this.#spec.loadSample(node, ctx, this.#sample);
      this.#applyAllControls();

      this.#appendLog(`${reason} (${this.#spec.processorName} @ ${ctx.sampleRate} Hz)`);
      this.#setStatus(`Running — ${this.#spec.processorName} @ ${ctx.sampleRate} Hz`);

      if (this.#holdNote !== null) {
        this.#holdBtn.classList.add('active');
        this.#dispatchNoteOnIfHeld(this.#holdNote, DEFAULT_VELOCITY);
      }
      return true;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.#appendLog(`BOOT ERROR: ${message}`);
      this.#setStatus(`Error: ${message}`, true);
      return false;
    }
  }

  #createBuiltinSample(id: string, sampleRate: number): LoadedSample {
    const spec = BUILTIN_SAMPLES.find((s) => s.id === id) ?? BUILTIN_SAMPLES[0];
    return spec.create(sampleRate);
  }

  async #loadBuiltinSample(id: string): Promise<void> {
    this.#selectedBuiltinId = id;
    const sampleRate = this.#ctx?.sampleRate ?? 48000;
    this.#sample = this.#createBuiltinSample(id, sampleRate);
    this.#updateSampleReadout();
    this.#syncDurationBounds(true);
    if (this.#node && this.#ctx) {
      this.#spec.loadSample(this.#node, this.#ctx, this.#sample);
      this.#applyAllControls();
    } else {
      await this.#ensureAudio();
    }
  }

  async #loadFile(file: File): Promise<void> {
    if (!(await this.#ensureAudio()) || !this.#ctx || !this.#node) return;
    try {
      this.#setStatus(`Decoding ${file.name}...`);
      this.#sample = await decodeSampleFile(this.#ctx, file);
      this.#updateSampleReadout();
      this.#syncDurationBounds(true);
      this.#spec.loadSample(this.#node, this.#ctx, this.#sample);
      this.#applyAllControls();
      this.#setStatus(`Loaded ${file.name}`);
      this.#appendLog(`file: ${file.name} (${this.#sample.durationSeconds.toFixed(2)}s)`);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.#setStatus(`Failed to decode ${file.name}: ${message}`, true);
    }
  }

  async #triggerNoteOn(midiNote: number, velocity: number): Promise<void> {
    const count = this.#activeNotes.get(midiNote) ?? 0;
    this.#activeNotes.set(midiNote, count + 1);
    this.#updateNotesReadout();
    if (!(await this.#ensureAudio())) return;
    this.#dispatchNoteOnIfHeld(midiNote, velocity);
  }

  #dispatchNoteOnIfHeld(midiNote: number, velocity: number): void {
    if (!this.#node || !this.#ctx) return;
    if ((this.#activeNotes.get(midiNote) ?? 0) === 0) return;
    if (this.#sentNotes.has(midiNote)) return;
    this.#sentNotes.add(midiNote);
    this.#spec.noteOn(this.#node, this.#ctx, midiNote, velocity, this.#triggerSeq++);
  }

  #triggerNoteOff(midiNote: number): void {
    const count = this.#activeNotes.get(midiNote) ?? 0;
    if (count <= 1) {
      this.#activeNotes.delete(midiNote);
      if (this.#sentNotes.delete(midiNote) && this.#node && this.#ctx) {
        this.#spec.noteOff(this.#node, this.#ctx, midiNote);
      }
    } else {
      this.#activeNotes.set(midiNote, count - 1);
    }
    this.#updateNotesReadout();
  }

  #panic(): void {
    this.#holdNote = null;
    this.#holdBtn.classList.remove('active');
    this.#clearActiveNotesState();
    if (this.#node && this.#ctx) {
      this.#spec.allNotesOff(this.#node, this.#ctx);
    }
  }

  #clearActiveNotesState(): void {
    this.#activeNotes.clear();
    this.#heldKeys.clear();
    this.#sentNotes.clear();
    this.#updateNotesReadout();
  }

  #handleProcessorMessage(data: unknown): void {
    if (!data || typeof data !== 'object') return;
    const snapshot = this.#spec.parseReport?.(data as Record<string, unknown>);
    if (!snapshot) return;
    if (snapshot.playhead !== undefined) this.#playheadInfoEl.textContent = snapshot.playhead;
    if (snapshot.loop !== undefined) this.#loopInfoEl.textContent = snapshot.loop;
    if (snapshot.logLine !== undefined) this.#appendLog(snapshot.logLine);
  }

  #updateSampleReadout(): void {
    if (!this.#sample) {
      this.#sampleInfoEl.textContent = 'None';
      return;
    }
    this.#sampleInfoEl.textContent = `${this.#sample.name} — ${this.#sample.durationSeconds.toFixed(3)}s, ${this.#sample.channels.length}ch @ ${this.#sample.sampleRate} Hz`;
  }

  #updateNotesReadout(): void {
    const notes = [...this.#activeNotes.keys()].sort((a, b) => a - b);
    this.#notesInfoEl.textContent =
      notes.length === 0 ? '—' : notes.map((n) => `${midiToName(n)}(${n})`).join(', ');

    for (const pad of this.#padsEl.querySelectorAll<HTMLButtonElement>('.pad')) {
      const midi = Number(pad.dataset.midi);
      pad.classList.toggle('active', this.#activeNotes.has(midi));
    }
  }

  #setStatus(text: string, isError = false): void {
    this.#statusEl.textContent = text;
    this.#statusEl.classList.toggle('error', isError);
  }

  #appendLog(line: string): void {
    const time = new Date().toLocaleTimeString([], {
      hour12: false,
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    this.#logLines.unshift(`[${time}] ${line}`);
    if (this.#logLines.length > MAX_LOG_LINES) {
      this.#logLines.length = MAX_LOG_LINES;
    }
    this.#logEl.textContent = this.#logLines.join('\n');
  }

  #updateMidiStatus(): void {
    const info = getMidiSupportInfo();
    if (!info.supported) {
      this.#midiStatusEl.textContent = 'MIDI unsupported';
      this.#midiBtn.disabled = true;
      return;
    }
    this.#midiStatusEl.textContent = this.#midiEnabled ? 'MIDI active' : 'MIDI off';
  }

  async #enableMidi(): Promise<void> {
    if (this.#midiEnabled) return;
    const ok = await inputController.init();
    if (!ok) {
      this.#midiStatusEl.textContent = 'MIDI init failed';
      return;
    }
    this.#midiEnabled = true;
    this.#midiBtn.disabled = true;
    this.#updateMidiStatus();
    inputController.onNoteOn((event) => {
      void this.#triggerNoteOn(event.note, event.velocity);
    });
    inputController.onNoteOff((event) => {
      this.#triggerNoteOff(event.note);
    });
    this.#appendLog('MIDI enabled');
  }

  #bindUi(): void {
    this.#processorSelect.addEventListener('change', () => {
      const next = PROCESSORS.find((p) => p.id === this.#processorSelect.value);
      if (!next || next.id === this.#spec.id) return;
      this.#spec = next;
      this.#resetDefaultsForSpec();
      this.#renderControls();
      void this.#bootProcessor(`Switched to ${next.label}`);
    });

    this.#sampleSelect.addEventListener('change', () => {
      void this.#loadBuiltinSample(this.#sampleSelect.value);
    });

    this.#fileInput.addEventListener('change', () => {
      const file = this.#fileInput.files?.[0];
      if (file) void this.#loadFile(file);
      this.#fileInput.value = '';
    });

    this.#reloadBtn.addEventListener('click', () => {
      void this.#bootProcessor('Manual reload');
    });

    this.#autoReloadInput.checked = this.#autoReload;
    this.#autoReloadInput.addEventListener('change', () => {
      this.#autoReload = this.#autoReloadInput.checked;
    });

    this.#resetBtn.addEventListener('click', () => {
      this.#resetDefaultsForSpec();
      this.#renderControls();
      this.#applyAllControls();
    });

    this.#midiBtn.addEventListener('click', () => {
      void this.#enableMidi();
    });

    this.#keymapSelect.addEventListener('change', () => {
      this.#keymapKey = this.#keymapSelect.value as KeymapKey;
      this.#keymapSelect.blur();
    });

    this.#octaveDownBtn.addEventListener('click', () => {
      this.#octaveShift = Math.max(-3, this.#octaveShift - 1);
      this.#octaveEl.textContent = `${this.#octaveShift >= 0 ? '+' : ''}${this.#octaveShift} oct`;
    });

    this.#octaveUpBtn.addEventListener('click', () => {
      this.#octaveShift = Math.min(3, this.#octaveShift + 1);
      this.#octaveEl.textContent = `${this.#octaveShift >= 0 ? '+' : ''}${this.#octaveShift} oct`;
    });

    this.#holdBtn.addEventListener('click', () => {
      if (this.#holdNote !== null) {
        const note = this.#holdNote;
        this.#holdNote = null;
        this.#holdBtn.classList.remove('active');
        this.#triggerNoteOff(note);
      } else {
        const note = 60 + this.#octaveShift * 12;
        this.#holdNote = note;
        this.#holdBtn.classList.add('active');
        void this.#triggerNoteOn(note, DEFAULT_VELOCITY);
      }
    });

    this.#panicBtn.addEventListener('click', () => {
      this.#panic();
    });
  }

  #bindKeyboard(): void {
    const isTypingTarget = (target: EventTarget | null): boolean => {
      if (!(target instanceof HTMLElement)) return false;
      const tag = target.tagName;
      return tag === 'INPUT'
        ? !['range', 'checkbox', 'button'].includes((target as HTMLInputElement).type)
        : tag === 'TEXTAREA' || tag === 'SELECT';
    };

    window.addEventListener('keydown', (e) => {
      if (e.repeat || e.metaKey || e.ctrlKey || e.altKey) return;
      if (isTypingTarget(e.target)) return;

      const baseNote = keymaps[this.#keymapKey][e.code];
      if (baseNote === undefined) return;

      e.preventDefault();
      const midiNote = Math.max(0, Math.min(127, baseNote + this.#octaveShift * 12));
      this.#heldKeys.set(e.code, midiNote);
      void this.#triggerNoteOn(midiNote, DEFAULT_VELOCITY);
    });

    window.addEventListener('keyup', (e) => {
      const midiNote = this.#heldKeys.get(e.code);
      if (midiNote === undefined) return;
      this.#heldKeys.delete(e.code);
      this.#triggerNoteOff(midiNote);
    });

    window.addEventListener('blur', () => {
      for (const midiNote of this.#heldKeys.values()) {
        this.#triggerNoteOff(midiNote);
      }
      this.#heldKeys.clear();
    });
  }

  #bindDragAndDrop(): void {
    window.addEventListener('dragover', (e) => {
      e.preventDefault();
      document.body.classList.add('drag-over');
    });
    window.addEventListener('dragleave', (e) => {
      if (e.relatedTarget === null) {
        document.body.classList.remove('drag-over');
      }
    });
    window.addEventListener('drop', (e) => {
      e.preventDefault();
      document.body.classList.remove('drag-over');
      const file = e.dataTransfer?.files?.[0];
      if (file) void this.#loadFile(file);
    });
  }

  #bindHotReload(): void {
    if (!import.meta.hot) return;
    import.meta.hot.on('playground:worklet-changed', (payload: { file?: string }) => {
      const changed = payload?.file ?? 'worklet';
      if (!this.#ctx) {
        this.#appendLog(`changed: ${changed} (audio not started)`);
        return;
      }
      if (!this.#autoReload) {
        this.#appendLog(`changed: ${changed} (click Reload worklet)`);
        return;
      }
      void this.#bootProcessor(`Hot-reloaded (${changed})`);
    });
  }
}

new PlaygroundApp().init();
