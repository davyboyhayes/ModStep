import "./style.css";
import { audioBufferFor, BUFFER_RATE, DEFAULT_PERIOD, quantizeForAudition, validFineTune } from "./audio";
import { PROTRACKER_PERIODS } from "./mod";
import { compileSong, ensurePitches, invalidPitchCount, measureSong, newPattern, pitchAt, prepareSongSamples, samplePitchInvalid, type Pattern } from "./song";
import { adjustedBasePeriod, pitchRate, validOffset } from "./pitch";
import { baseForSampleNotes, cloneForOutOfRangeNotes } from "./pitch-fix";
import { LivePreview } from "./live-preview";
import { compressGridFile, readGridFile } from "./grid-file";
import { DEFAULT_GRID_NAME, gridFilename, modTitle } from "./grid-name";
import { deserializeGrid, GRID_STORAGE_KEY, serializeGrid, type SavedGrid } from "./storage";
import { render, updatePlayhead, updateSongPlayhead, type ImportedSample, type ViewState } from "./view";

const root = document.querySelector<HTMLElement>("#app");
if (!root) throw new Error("Missing application root.");
const app = root;
const firstPattern = newPattern("pattern-1", "Pattern 1", 0);
const state: ViewState & { patterns: Pattern[]; order: string[]; selectedPattern: string; songStart: number } = {
  name: DEFAULT_GRID_NAME,
  samples: [],
  cells: firstPattern.cells,
  stops: firstPattern.stops,
  patterns: [firstPattern],
  order: [firstPattern.id],
  selectedPattern: firstPattern.id,
  songStart: 0,
  tempo: 125,
  playing: false,
  importing: false,
  currentRow: null,
  error: "",
  status: "",
};

let context: AudioContext | null = null;
let generation = 0;
let importGeneration = 0;
let loadGeneration = 0;
let saveGeneration = 0;
let gridRevision = 0;
let animation = 0;
let sources: AudioBufferSourceNode[] = [];
let livePreview: LivePreview | null = null;
let lastValidTempo = state.tempo;
const noteVersions = new Map<string, number>();
const pendingNotes = new Set<string>();

function getContext(): AudioContext {
  if (!context || context.state === "closed") context = new AudioContext();
  return context;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function redraw(): void {
  let size: { bytes: number | null; message: string };
  if (state.importing) size = { bytes: null, message: "Importing samples…" };
  else {
    try {
      size = { bytes: measureSong(state.samples, state.patterns, state.order, state.tempo), message: "" };
    } catch (error) {
      const message = errorText(error);
      size = {
        bytes: null,
        message: /bank exceeds|9xx limit/.test(message)
          ? `${message}. Choose a lower note, shorten or remove samples, or increase tempo.`
          : message,
      };
    }
  }
  render(app, state, size);
}

function stop(): void {
  generation++;
  cancelAnimationFrame(animation);
  livePreview?.stop();
  livePreview = null;
  noteVersions.clear();
  pendingNotes.clear();
  for (const source of sources) {
    try { source.stop(); } catch { /* Already stopped. */ }
    source.disconnect();
  }
  sources = [];
  state.playing = false;
  state.audition = undefined;
  state.currentRow = null;
  state.currentSongPosition = null;
  state.playMode = undefined;
}

function cancelImport(): void {
  importGeneration++;
  state.importing = false;
}

function changed(livePattern = false): void {
  gridRevision++;
  if (!livePattern || !state.playing) stop();
  state.error = "";
  if (!livePattern || !state.playing) state.status = "";
}

function build() {
  const samples = prepareSongSamples(state.samples, state.patterns, state.order, state.tempo);
  try {
    return { ...compileSong(samples, state.patterns, state.order, state.tempo, modTitle(state.name)), samples };
  } catch (error) {
    const message = errorText(error);
    if (/bank exceeds|9xx limit/.test(message)) {
      throw new Error(`${message}. Choose a lower playback note, shorten or remove samples, or increase tempo.`);
    }
    throw error;
  }
}

async function play(mode: "pattern" | "song"): Promise<void> {
  if (state.playing) {
    stop();
    state.status = "Playback stopped.";
    redraw();
    return;
  }
  stop();
  state.status = "";
  if (!Number.isInteger(state.tempo) || state.tempo < 32 || state.tempo > 255) {
    state.error = "Tempo must be a whole number between 32 and 255 BPM.";
    redraw();
    return;
  }
  const ownGeneration = ++generation;
  state.playing = true;
  state.playMode = mode;
  state.error = "";
  state.status = "Preparing loop…";
  redraw();
  try {
    let audio: AudioContext;
    try {
      audio = getContext();
    } catch (error) {
      throw new Error(`Audio is unavailable: ${errorText(error)}`);
    }
    await audio.resume();
    if (ownGeneration !== generation) return;
    if (audio.state !== "running") throw new Error("Audio is not running. Enable audio in your browser and try Play again.");
    if (!state.samples.length) throw new Error("Import at least one audio sample first.");
    const buffers = new Map<string, { buffer: AudioBuffer; period: number; fineTune: number }>();
    for (;;) {
      const sample = state.samples.find(item => buffers.get(item.id)?.period !== item.period ||
        buffers.get(item.id)?.fineTune !== (item.fineTune ?? 0));
      if (!sample) break;
      const period = sample.period;
      const fineTune = sample.fineTune ?? 0;
      const pcm = await quantizeForAudition(sample.source, period,
        () => ownGeneration !== generation || sample.period !== period || (sample.fineTune ?? 0) !== fineTune, fineTune);
      if (ownGeneration !== generation) return;
      if (pcm && sample.period === period && (sample.fineTune ?? 0) === fineTune) {
        buffers.set(sample.id, { buffer: audioBufferFor(audio, pcm), period, fineTune });
      }
    }
    const songOrder = [...state.order];
    const start = state.songStart;
    const patternId = state.selectedPattern;
    const patternAt = (absoluteRow: number) => mode === "song"
      ? songOrder[(start + Math.floor(absoluteRow / 64)) % songOrder.length] : patternId;
    const player = new LivePreview(audio, lastValidTempo, buffers, (row, absoluteRow) => {
      const pattern = state.patterns.find(item => item.id === patternAt(absoluteRow));
      if (!pattern) throw new Error("A pattern used by the song is unavailable.");
      const winner = state.samples.findIndex((_, index) => pattern.cells[index][row]);
      return winner >= 0 ? { sampleId: state.samples[winner].id, offset: (state.samples[winner].playbackOffset ?? 0) + pitchAt(pattern, winner, row) } : pattern.stops[row] ? { cut: true } : null;
    }, error => {
      if (ownGeneration !== generation) return;
      stop();
      state.error = `Playback could not continue: ${errorText(error)}`;
      state.status = "";
      redraw();
    });
    livePreview = player;
    player.start();
    state.status = mode === "song" ? "Looping song order. Press Stop to finish." : "Looping all 64 positions. Press Stop to finish.";
    redraw();
    const tick = () => {
      if (ownGeneration !== generation) return;
      const absolute = player.absolutePositionAt(audio.currentTime);
      const row = absolute !== null && patternAt(absolute) === state.selectedPattern ? absolute % 64 : null;
      if (row !== state.currentRow) {
        updatePlayhead(app, state.currentRow, row);
        state.currentRow = row;
      }
      const songPosition = mode === "song" && absolute !== null ? (start + Math.floor(absolute / 64)) % songOrder.length : null;
      if (songPosition !== (state.currentSongPosition ?? null)) {
        updateSongPlayhead(app, state.currentSongPosition ?? null, songPosition);
        state.currentSongPosition = songPosition;
      }
      animation = requestAnimationFrame(tick);
    };
    animation = requestAnimationFrame(tick);
  } catch (error) {
    if (ownGeneration !== generation) return;
    stop();
    state.error = `Playback could not start: ${errorText(error)}`;
    redraw();
  }
}

async function updateLiveSample(sample: ImportedSample, player: LivePreview): Promise<void> {
  const ownGeneration = generation;
  const version = (noteVersions.get(sample.id) ?? 0) + 1;
  noteVersions.set(sample.id, version);
  pendingNotes.add(sample.id);
  const period = sample.period;
  const fineTune = sample.fineTune ?? 0;
  const cancelled = () => ownGeneration !== generation || livePreview !== player ||
    noteVersions.get(sample.id) !== version;
  state.status = "Updating sample preview…";
  redraw();
  try {
    const audio = getContext();
    const pcm = await quantizeForAudition(sample.source, period, cancelled, fineTune);
    if (!pcm || cancelled()) return;
    player.setSample(sample.id, { buffer: audioBufferFor(audio, pcm), period });
  } catch (error) {
    if (cancelled()) return;
    state.error = `Could not update ${sample.name} in the preview: ${errorText(error)}. The previous sample settings remain until you change them again or restart playback.`;
  } finally {
    if (!cancelled()) {
      pendingNotes.delete(sample.id);
      state.status = pendingNotes.size ? "Updating sample preview…" : state.playMode === "song" ? "Looping song order. Press Stop to finish." : "Looping all 64 positions. Press Stop to finish.";
      redraw();
    }
  }
}

async function audition(sample: ImportedSample, mode: "original" | "resampled"): Promise<void> {
  const same = state.audition?.id === sample.id && state.audition.mode === mode;
  stop();
  if (same) {
    state.status = "Sample playback stopped.";
    redraw();
    return;
  }
  const ownGeneration = ++generation;
  state.audition = { id: sample.id, mode };
  state.error = "";
  state.status = `Preparing ${mode} sample…`;
  redraw();
  try {
    const audio = getContext();
    await audio.resume();
    if (ownGeneration !== generation) return;
    if (audio.state !== "running") throw new Error("Audio is not running. Enable audio in your browser and try again.");
    let buffer = sample.source;
    let rate = 1;
    if (mode === "resampled") {
      const pcm = await quantizeForAudition(sample.source, sample.period, () => ownGeneration !== generation, sample.fineTune ?? 0);
      if (!pcm || ownGeneration !== generation) return;
      buffer = audioBufferFor(audio, pcm);
      rate = pitchRate(sample.period, sample.playbackOffset ?? 0) / BUFFER_RATE;
    }
    const source = audio.createBufferSource();
    const gain = audio.createGain();
    source.buffer = buffer;
    source.playbackRate.value = rate;
    gain.gain.value = 0.25;
    source.connect(gain).connect(audio.destination);
    source.onended = () => {
      source.disconnect();
      gain.disconnect();
      if (ownGeneration !== generation) return;
      sources = [];
      state.audition = undefined;
      state.status = "Sample playback finished.";
      redraw();
    };
    try {
      source.start();
    } catch (error) {
      source.disconnect();
      gain.disconnect();
      throw error;
    }
    sources.push(source);
    state.status = `Playing ${mode}: ${sample.name}.`;
    redraw();
  } catch (error) {
    if (ownGeneration !== generation) return;
    stop();
    state.error = `Could not play ${sample.name}: ${errorText(error)}`;
    state.status = "";
    redraw();
  }
}

async function importFiles(files: File[]): Promise<void> {
  if (!files.length) return;
  changed();
  const token = ++importGeneration;
  state.importing = true;
  redraw();
  const added: ImportedSample[] = [];
  const failures: string[] = [];
  let audio: AudioContext;
  try {
    audio = getContext();
  } catch (error) {
    state.importing = false;
    state.error = `Audio decoding is unavailable: ${errorText(error)}`;
    redraw();
    return;
  }
  for (const file of files) {
    try {
      const data = await file.arrayBuffer();
      const decoded = await audio.decodeAudioData(data);
      if (!decoded.length || !decoded.numberOfChannels) throw new Error("This audio file contains no samples.");
      if (token !== importGeneration) return;
      added.push({ id: crypto.randomUUID(), name: file.name, source: decoded, period: DEFAULT_PERIOD });
    } catch (error) {
      if (token !== importGeneration) return;
      failures.push(`${file.name}: ${errorText(error)}`);
    }
  }
  if (token !== importGeneration) return;
  state.samples.push(...added);
  for (const pattern of state.patterns) {
    const pitches = ensurePitches(pattern);
    pattern.cells.push(...added.map(() => Array<boolean>(64).fill(false)));
    pitches.push(...added.map(() => Array<number>(64).fill(0)));
  }
  state.importing = false;
  state.error = failures.length ? `Could not import ${failures.join("; ")}. Choose valid audio files.` : "";
  state.status = added.length ? `Imported ${added.length} sample${added.length === 1 ? "" : "s"}.` : "";
  redraw();
}

function exportMod(): void {
  try {
    const { bytes } = build();
    const url = URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: "audio/x-mod" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = `${gridFilename(state.name)}.mod`;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    state.error = "";
    state.status = "MOD exported. All samples share instrument 1.";
  } catch (error) {
    state.error = errorText(error);
  }
  redraw();
}

async function saveCurrentGrid(): Promise<void> {
  if (state.saving) return;
  const token = ++saveGeneration;
  const revision = gridRevision;
  try {
    if (state.samples.some((sample, index) => samplePitchInvalid(sample, state.patterns, index))) {
      throw new Error("Change out-of-range sample notes or playback offsets before saving.");
    }
    const data = serializeGrid(state);
    const filename = `${gridFilename(state.name)}.modstep`;
    state.saving = true;
    state.error = "";
    state.status = "Compressing grid file…";
    redraw();
    const file = await compressGridFile(data);
    if (token !== saveGeneration) return;
    const url = URL.createObjectURL(file);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    state.status = revision === gridRevision
      ? "Compressed grid file downloaded with samples and tempo."
      : "Earlier grid snapshot downloaded. Save again to include recent changes.";
  } catch (error) {
    if (token !== saveGeneration) return;
    state.error = `Could not save the grid file: ${errorText(error)}`;
    state.status = "";
  } finally {
    if (token === saveGeneration) {
      state.saving = false;
      redraw();
    }
  }
}

function replaceGrid(saved: SavedGrid, status: string): void {
  if ((state.samples.length > 0 || state.patterns.length > 1 || state.order.length > 1 || state.stops.some(Boolean) || state.tempo !== 125 || state.name !== DEFAULT_GRID_NAME || state.importing) &&
      !window.confirm("Replace the current grid and samples?")) return;
  changed();
  cancelImport();
  state.samples = saved.samples;
  state.name = saved.name;
  state.patterns = saved.patterns ?? [{ id: "pattern-1", name: "Pattern 1", cells: saved.cells, stops: saved.stops }];
  state.order = saved.order ?? [state.patterns[0].id];
  state.selectedPattern = saved.selectedPattern ?? state.patterns[0].id;
  state.songStart = saved.songStart ?? 0;
  selectPattern(state.selectedPattern);
  state.tempo = saved.tempo;
  lastValidTempo = saved.tempo;
  state.status = status;
  redraw();
}

function selectPattern(id: string): void {
  const pattern = state.patterns.find(item => item.id === id);
  if (!pattern) throw new Error("The selected pattern is unavailable.");
  state.selectedPattern = id;
  state.cells = pattern.cells;
  state.stops = pattern.stops;
  state.currentRow = null;
  state.cloneName = null;
  state.pitchEditor = null;
}

function addPattern(pattern: Pattern): void {
  changed();
  state.patterns.push(pattern);
  if (state.order.length < 128) state.order.push(pattern.id);
  else state.status = "Pattern created. The song order is full; remove a position to add it.";
  selectPattern(pattern.id);
  redraw();
}

function cancelClone(): void {
  state.cloneName = null;
  redraw();
  app.querySelector<HTMLButtonElement>("#clone-pattern")?.focus({ preventScroll: true });
}

function closePitchEditor(): void {
  const editor = state.pitchEditor;
  state.pitchEditor = null;
  redraw();
  const index = editor ? state.samples.findIndex(sample => sample.id === editor.sampleId) : -1;
  if (editor && index >= 0) app.querySelector<HTMLButtonElement>(`.step[data-sample="${index}"][data-row="${editor.row}"]`)?.focus({ preventScroll: true });
}

function openPitchEditor(button: HTMLButtonElement): void {
  const index = Number(button.dataset.sample);
  const row = Number(button.dataset.row);
  const sample = state.samples[index];
  if (!sample || !Number.isInteger(row) || row < 0 || row >= 64) return;
  const rect = button.getBoundingClientRect();
  state.pitchEditor = { sampleId: sample.id, row, x: Math.max(8, Math.min(rect.left, window.innerWidth - 288)),
    y: Math.max(8, Math.min(rect.bottom + 8, window.innerHeight - 260)), fixing: false };
  redraw();
  app.querySelector<HTMLSelectElement>("#pitch-offset")?.focus({ preventScroll: true });
}

function setPitch(offset: number): void {
  const editor = state.pitchEditor;
  if (!editor || !validOffset(offset)) return;
  const index = state.samples.findIndex(sample => sample.id === editor.sampleId);
  const pattern = state.patterns.find(item => item.id === state.selectedPattern);
  if (index < 0 || !pattern) return;
  changed(true);
  pattern.cells[index][editor.row] = true;
  ensurePitches(pattern)[index][editor.row] = offset;
  editor.fixing = false;
  livePreview?.refresh();
  redraw();
  app.querySelector<HTMLSelectElement>("#pitch-offset")?.focus({ preventScroll: true });
}

app.addEventListener("contextmenu", event => {
  const button = (event.target as HTMLElement).closest<HTMLButtonElement>(".step[data-sample][data-row]");
  if (!button) return;
  event.preventDefault();
  openPitchEditor(button);
});

async function loadGridFile(file: File): Promise<void> {
  const token = ++loadGeneration;
  try {
    const contents = await readGridFile(file);
    if (token !== loadGeneration) return;
    replaceGrid(deserializeGrid(contents), `Loaded grid from ${file.name}.`);
  } catch (error) {
    if (token !== loadGeneration) return;
    state.error = `Could not load the grid file: ${errorText(error)}. Choose a valid ModStep grid file.`;
    redraw();
  }
}

function recoverBrowserGrid(): void {
  loadGeneration++;
  try {
    const raw = localStorage.getItem(GRID_STORAGE_KEY);
    if (raw === null) throw new Error("No previous browser save was found.");
    const saved = deserializeGrid(raw);
    replaceGrid(saved, "Browser save recovered. Save the grid to a file to keep it.");
  } catch (error) {
    state.error = `Could not recover the browser save: ${errorText(error)}`;
    redraw();
  }
}

app.addEventListener("click", (event) => {
  const target = event.target as HTMLElement;
  const button = target.closest<HTMLButtonElement>("button");
  if (!button) return;
  if (button.id === "close-pitch") closePitchEditor();
  else if (button.id === "set-pitch") setPitch(Number(app.querySelector<HTMLSelectElement>("#pitch-offset")?.value));
  else if (button.id === "fix-pitch" && state.pitchEditor) {
    state.pitchEditor.fixing = true;
    redraw();
    app.querySelector<HTMLButtonElement>("#fix-base")?.focus({ preventScroll: true });
  } else if (button.id === "cancel-pitch-fix" && state.pitchEditor) {
    state.pitchEditor.fixing = false;
    redraw();
    app.querySelector<HTMLButtonElement>("#fix-pitch")?.focus({ preventScroll: true });
  } else if ((button.id === "fix-base" || button.id === "fix-clone" || button.id === "fix-clone-all") && state.pitchEditor) {
    const editor = state.pitchEditor;
    const index = state.samples.findIndex(sample => sample.id === editor.sampleId);
    const pattern = state.patterns.find(item => item.id === state.selectedPattern);
    if (index < 0 || !pattern) return;
    const sample = state.samples[index];
    try {
      if (button.id === "fix-base") {
        const period = baseForSampleNotes(sample, state.patterns, index);
        changed(true);
        sample.period = period;
        if (livePreview) void updateLiveSample(sample, livePreview);
        state.status = `Updated the base note for ${sample.name}.`;
      } else {
        const period = button.id === "fix-clone-all"
          ? baseForSampleNotes(sample, state.patterns, index)
          : adjustedBasePeriod(sample.period, [sample.playbackOffset ?? 0, (sample.playbackOffset ?? 0) + pitchAt(pattern, index, editor.row)]);
        changed();
        const result = cloneForOutOfRangeNotes(state.samples, state.patterns, index, crypto.randomUUID(), period);
        const remaining = invalidPitchCount(state.samples, state.patterns);
        const invalidSamples = state.samples.some((item, sampleIndex) => samplePitchInvalid(item, state.patterns, sampleIndex));
        state.status = `Cloned ${sample.name} and moved ${result.moved} note${result.moved === 1 ? "" : "s"}.${remaining ? ` ${remaining} out-of-range note${remaining === 1 ? "" : "s"} remain.` : invalidSamples ? " Change the out-of-range sample note before saving." : ""}`;
      }
      state.pitchEditor = null;
    } catch (error) {
      state.error = `Could not fix the pitch: ${errorText(error)}`;
    }
    redraw();
  } else if (button.id === "import") app.querySelector<HTMLInputElement>("#files")?.click();
  else if (button.id === "play") void play("pattern");
  else if (button.id === "play-song") void play("song");
  else if (button.id === "save-grid") void saveCurrentGrid();
  else if (button.id === "load-grid") app.querySelector<HTMLInputElement>("#grid-file")?.click();
  else if (button.id === "recover-grid") recoverBrowserGrid();
  else if (button.id === "export") exportMod();
  else if (button.id === "add-pattern") {
    if (state.patterns.length >= 100) return;
    addPattern(newPattern(crypto.randomUUID(), `Pattern ${state.patterns.length + 1}`, state.samples.length));
  } else if (button.id === "clone-pattern") {
    if (state.patterns.length >= 100) return;
    state.cloneName = state.patterns.find(pattern => pattern.id === state.selectedPattern)!.name;
    redraw();
    const input = app.querySelector<HTMLInputElement>("#clone-name");
    input?.focus({ preventScroll: true });
    input?.select();
  } else if (button.id === "cancel-clone") {
    cancelClone();
  } else if (button.id === "remove-pattern") {
    if (state.patterns.length <= 1) return;
    const pattern = state.patterns.find(item => item.id === state.selectedPattern)!;
    if (!window.confirm(`Delete "${pattern.name || "Untitled pattern"}" and remove it from the song order?`)) return;
    changed();
    state.patterns = state.patterns.filter(item => item.id !== pattern.id);
    state.order = state.order.filter(id => id !== pattern.id);
    if (!state.order.length) state.order.push(state.patterns[0].id);
    state.songStart = Math.min(state.songStart, state.order.length - 1);
    selectPattern(state.patterns[0].id);
    redraw();
  } else if (button.id === "add-song-position") {
    if (state.order.length >= 128) return;
    changed();
    state.order.push(state.selectedPattern);
    redraw();
  } else if (button.dataset.moveSong !== undefined) {
    const index = Number(button.dataset.moveSong);
    const next = index + Number(button.dataset.direction);
    if (next < 0 || next >= state.order.length) return;
    changed();
    [state.order[index], state.order[next]] = [state.order[next], state.order[index]];
    if (state.songStart === index) state.songStart = next;
    else if (state.songStart === next) state.songStart = index;
    redraw();
  } else if (button.dataset.removeSong !== undefined) {
    if (state.order.length <= 1) return;
    const index = Number(button.dataset.removeSong);
    changed();
    state.order.splice(index, 1);
    if (state.songStart > index) state.songStart--;
    state.songStart = Math.min(state.songStart, state.order.length - 1);
    redraw();
  }
  else if (button.dataset.audition && button.dataset.sampleId) {
    const sample = state.samples.find(item => item.id === button.dataset.sampleId);
    const mode = button.dataset.audition;
    if (sample && (mode === "original" || mode === "resampled")) void audition(sample, mode);
  }
  else if (button.id === "clear") {
    if ((!state.stops.some(Boolean) && !state.cells.some((channel) => channel.some(Boolean))) || !window.confirm("Clear all 64 positions? Imported samples will remain.")) return;
    changed(true);
    state.cells.forEach((sample) => sample.fill(false));
    const pattern = state.patterns.find(item => item.id === state.selectedPattern);
    if (pattern) ensurePitches(pattern).forEach(pitches => pitches.fill(0));
    state.pitchEditor = null;
    state.stops.fill(false);
    livePreview?.refresh();
    state.status = "Pattern cleared.";
    redraw();
  } else if (button.dataset.remove) {
    const id = button.dataset.remove;
    const sample = state.samples.find((item) => item.id === id);
    if (!sample) return;
    const index = state.samples.findIndex((item) => item.id === id);
    const used = state.patterns.some(pattern => pattern.cells[index].some(Boolean));
    if (used && !window.confirm(`Remove "${sample.name}" and its triggers from all patterns?`)) return;
    changed();
    const wasImporting = state.importing;
    cancelImport();
    state.samples = state.samples.filter((item) => item.id !== id);
    for (const pattern of state.patterns) {
      const pitches = ensurePitches(pattern);
      pattern.cells.splice(index, 1);
      pitches.splice(index, 1);
    }
    state.pitchEditor = null;
    state.status = `Removed ${sample.name}.${wasImporting ? " Import canceled." : ""}`;
    redraw();
  } else if (button.hasAttribute("data-stop") && button.dataset.row !== undefined) {
    const row = Number(button.dataset.row);
    changed(true);
    state.stops[row] = !state.stops[row];
    livePreview?.refresh();
    redraw();
  } else if (button.dataset.row !== undefined && button.dataset.sample !== undefined) {
    const row = Number(button.dataset.row);
    const sample = Number(button.dataset.sample);
    changed(true);
    state.cells[sample][row] = !state.cells[sample][row];
    const pattern = state.patterns.find(item => item.id === state.selectedPattern);
    if (pattern) ensurePitches(pattern)[sample][row] = 0;
    state.pitchEditor = null;
    livePreview?.refresh();
    redraw();
  }
});

app.addEventListener("submit", (event) => {
  if (!(event.target instanceof HTMLFormElement) || event.target.id !== "clone-form") return;
  event.preventDefault();
  if (state.cloneName == null || state.patterns.length >= 100) return;
  const original = state.patterns.find(pattern => pattern.id === state.selectedPattern);
  if (!original) {
    state.error = "The pattern to clone is unavailable.";
    cancelClone();
    return;
  }
  addPattern({ id: crypto.randomUUID(), name: state.cloneName,
    cells: original.cells.map(row => [...row]), pitches: ensurePitches(original).map(row => [...row]), stops: [...original.stops] });
  app.querySelector<HTMLButtonElement>("#clone-pattern")?.focus({ preventScroll: true });
});

app.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && state.pitchEditor) {
    event.preventDefault();
    closePitchEditor();
  } else if ((event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) &&
      event.target instanceof HTMLButtonElement && event.target.matches(".step[data-sample][data-row]")) {
    event.preventDefault();
    openPitchEditor(event.target);
  } else if (event.key === "Escape" && state.cloneName != null &&
      event.target instanceof HTMLElement && event.target.closest("#clone-form")) {
    event.preventDefault();
    cancelClone();
  }
});

app.addEventListener("change", (event) => {
  const target = event.target as HTMLInputElement | HTMLSelectElement;
  if (target.id === "pitch-offset") {
    setPitch(Number(target.value));
  } else if (target.id === "files" && target instanceof HTMLInputElement) {
    void importFiles(Array.from(target.files ?? []));
  } else if (target.id === "grid-file" && target instanceof HTMLInputElement) {
    const file = target.files?.[0];
    target.value = "";
    if (file) void loadGridFile(file);
  } else if (target.id === "pattern-select") {
    if (state.playing && state.playMode === "pattern") {
      stop();
      state.status = "Playback stopped.";
    }
    selectPattern(target.value);
    gridRevision++;
    redraw();
  } else if (target.id === "pattern-name") {
    redraw();
  } else if (target instanceof HTMLInputElement && target.name === "song-start") {
    state.songStart = Number(target.value);
    gridRevision++;
  } else if (target instanceof HTMLSelectElement && target.dataset.orderIndex !== undefined) {
    if (!state.patterns.some(pattern => pattern.id === target.value)) return;
    changed();
    state.order[Number(target.dataset.orderIndex)] = target.value;
    redraw();
  } else if (target.id === "tempo") {
    changed(true);
    state.tempo = Number(target.value);
    if (!Number.isInteger(state.tempo) || state.tempo < 32 || state.tempo > 255) {
      state.error = "Tempo must be a whole number between 32 and 255 BPM.";
    } else {
      lastValidTempo = state.tempo;
      livePreview?.setTempo(state.tempo);
    }
    redraw();
  } else if (target instanceof HTMLInputElement && target.dataset.sampleFineTune !== undefined) {
    const sample = state.samples.find(item => item.id === target.dataset.sampleFineTune);
    const fineTune = target.valueAsNumber;
    if (!sample || !validFineTune(fineTune)) {
      state.error = "Fine tuning must be a whole number from -1200 to +1200 cents.";
    } else {
      changed(true);
      sample.fineTune = fineTune;
      if (livePreview) void updateLiveSample(sample, livePreview);
    }
    redraw();
  } else if (target instanceof HTMLSelectElement && target.dataset.sampleOffset !== undefined) {
    const sample = state.samples.find(item => item.id === target.dataset.sampleOffset);
    const offset = Number(target.value);
    if (!sample || !validOffset(offset)) {
      state.error = "Choose a playback offset from -12 to +12 semitones.";
    } else {
      changed(true);
      sample.playbackOffset = offset;
      livePreview?.refresh();
    }
    redraw();
  } else if (target instanceof HTMLSelectElement && target.dataset.sampleNote !== undefined) {
    const sample = state.samples.find((item) => item.id === target.dataset.sampleNote);
    const period = Number(target.value);
    if (!sample || !PROTRACKER_PERIODS.some((value) => value === period)) {
      state.error = "Choose a supported sample note for an imported sample.";
    } else {
      changed(true);
      sample.period = period;
      if (livePreview) void updateLiveSample(sample, livePreview);
    }
    redraw();
  }
});

app.addEventListener("input", (event) => {
  const target = event.target;
  if (!(target instanceof HTMLInputElement)) return;
  if (target.id === "clone-name") {
    state.cloneName = target.value;
    return;
  }
  if (target.id === "grid-name") state.name = target.value;
  else if (target.id === "pattern-name") {
    const pattern = state.patterns.find(item => item.id === state.selectedPattern);
    if (!pattern) return;
    pattern.name = target.value;
  } else return;
  gridRevision++;
});

window.addEventListener("pagehide", () => { stop(); cancelImport(); loadGeneration++; saveGeneration++; state.saving = false; });
window.addEventListener("pageshow", (event) => { if (event.persisted) redraw(); });
try {
  state.legacyAvailable = localStorage.getItem(GRID_STORAGE_KEY) !== null;
} catch (error) {
  state.error = `Previous browser saves are unavailable: ${errorText(error)}. You can still load grid files.`;
}
redraw();
