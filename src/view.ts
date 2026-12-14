import { DEFAULT_PERIOD, fineTuneRatio, noteName, playbackRate } from "./audio";
import { PROTRACKER_PERIODS } from "./mod";
import { pitchAt, samplePitchInvalid, samplePitchOffsets, type Pattern } from "./song";
import { adjustedBasePeriod, pitchName, pitchPeriod, pitchRate } from "./pitch";
import { baseForSampleNotes } from "./pitch-fix";

export interface Sample {
  id: string;
  name: string;
  pcm: Int8Array;
  period: number;
  playbackOffset?: number;
}

export interface ImportedSample {
  id: string;
  name: string;
  source: AudioBuffer;
  period: number;
  playbackOffset?: number;
  fineTune?: number;
}

export interface ViewState {
  name: string;
  samples: ImportedSample[];
  cells: boolean[][];
  stops: boolean[];
  tempo: number;
  playing: boolean;
  audition?: { id: string; mode: "original" | "resampled" };
  importing: boolean;
  saving?: boolean;
  currentRow: number | null;
  legacyAvailable?: boolean;
  error: string;
  status: string;
  patterns?: Pattern[];
  order?: string[];
  selectedPattern?: string;
  songStart?: number;
  currentSongPosition?: number | null;
  playMode?: "pattern" | "song";
  cloneName?: string | null;
  pitchEditor?: { sampleId: string; row: number; x: number; y: number; fixing: boolean } | null;
}

const escape = (value: string) => value.replace(/[&<>"']/g, (char) => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
})[char]!);
const positionLabel = (row: number) => String(row).padStart(2, "0");
const timingClass = (row: number) => row % 16 === 0 ? "bar" : row % 8 === 0 ? "half-bar" : row % 4 === 0 ? "beat-cell" : "";

export function render(root: HTMLElement, state: ViewState, size: { bytes: number | null; message: string } = { bytes: null, message: "" }): void {
  const scrollLeft = root.querySelector<HTMLElement>(".grid-scroll")?.scrollLeft ?? 0;
  const active = document.activeElement;
  const focusedStep = active instanceof HTMLElement && root.contains(active) && active.matches(".step")
    ? { sample: active.dataset.sample, row: active.dataset.row, stop: active.hasAttribute("data-stop") }
    : null;
  const focusedNote = active instanceof HTMLSelectElement && root.contains(active) ? active.dataset.sampleNote : undefined;
  const focusedOffset = active instanceof HTMLSelectElement && root.contains(active) ? active.dataset.sampleOffset : undefined;
  const focusedFineTune = active instanceof HTMLInputElement && root.contains(active) ? active.dataset.sampleFineTune : undefined;
  const focusedPitch = active instanceof HTMLSelectElement && root.contains(active) && active.id === "pitch-offset";
  const focusedAudition = active instanceof HTMLButtonElement && root.contains(active) && active.dataset.audition
    ? { id: active.dataset.sampleId, mode: active.dataset.audition } : null;
  const focusedName = active instanceof HTMLInputElement && root.contains(active) && (active.id === "grid-name" || active.id === "pattern-name" || active.id === "clone-name")
    ? { id: active.id, start: active.selectionStart, end: active.selectionEnd, direction: active.selectionDirection } : null;
  const samples = state.samples;
  const patterns = state.patterns ?? [{ id: "pattern-1", name: "Pattern 1", cells: state.cells, stops: state.stops }];
  const order = state.order ?? [patterns[0].id];
  const selectedPattern = state.selectedPattern ?? patterns[0].id;
  const currentPattern = patterns.find(pattern => pattern.id === selectedPattern) ?? patterns[0];
  const invalidSamples = samples.map((sample, index) => samplePitchInvalid(sample, patterns, index));
  const hasInvalidSamples = invalidSamples.some(Boolean);
  const patternName = (pattern: Pattern) => pattern.name.trim() || `Pattern ${patterns.indexOf(pattern) + 1}`;
  const grid: string[] = [];
  grid.push('<div class="corner">Sample / position →</div>');
  for (let row = 0; row < 64; row++) {
    grid.push(`<div class="step-number ${row % 4 === 0 ? "beat" : ""} ${state.currentRow === row ? "current" : ""}" data-row-label="${row}">${positionLabel(row)}</div>`);
  }
  samples.forEach((sample, index) => {
    grid.push(`<div class="sample-label" title="${escape(sample.name)}"><span class="sample-index">${index + 1}</span><span class="sample-label-name">${escape(sample.name)}</span></div>`);
    for (let row = 0; row < 64; row++) {
      const selected = state.cells[index][row];
      const offset = pitchAt(currentPattern, index, row);
      const combined = (sample.playbackOffset ?? 0) + offset;
      const invalid = selected && pitchPeriod(sample.period, combined) === null;
      const winner = samples.findIndex((_, i) => state.cells[i][row]);
      const overridden = selected && winner !== index;
      const pitch = offset > 0 ? `+${offset}` : String(offset);
      const range = invalid ? `; ${pitchName(sample.period, combined)} is beyond the MOD range C-1 to B-3; fix before saving or exporting` : "";
      const description = selected ? `${overridden ? `selected, overridden by sample ${winner + 1}` : "selected, plays on the single channel"}; cell pitch ${pitch} semitones, sample offset ${sample.playbackOffset ?? 0} (${pitchName(sample.period, combined)})${range}` : "not selected";
      const marker = invalid ? pitch : overridden ? "–" : offset ? pitch : ".";
      grid.push(`<button type="button" class="step ${timingClass(row)} ${selected ? "on" : ""} ${overridden ? "overridden" : ""} ${invalid ? "invalid-pitch" : ""} ${state.currentRow === row ? "current" : ""}" data-sample="${index}" data-row="${row}" aria-pressed="${selected}" aria-haspopup="dialog" aria-keyshortcuts="Shift+F10" aria-label="${escape(sample.name)}, position ${positionLabel(row)}: ${description}. Right-click or press Shift+F10 to adjust pitch" title="${description}">${selected ? marker : ""}</button>`);
    }
  });
  grid.push('<div class="sample-label stop-label"><span class="sample-label-name">Stop</span></div>');
  for (let row = 0; row < 64; row++) {
    const selected = state.stops[row];
    const winner = samples.findIndex((_, i) => state.cells[i][row]);
    const overridden = selected && winner !== -1;
    const description = selected ? overridden ? `selected, overridden by sample ${winner + 1}` : "selected, stops playback" : "not selected";
    grid.push(`<button type="button" class="step stop-step ${timingClass(row)} ${selected ? "on" : ""} ${overridden ? "overridden" : ""} ${state.currentRow === row ? "current" : ""}" data-stop data-row="${row}" aria-pressed="${selected}" aria-label="Stop, position ${positionLabel(row)}: ${description}" title="${description}">${selected ? (overridden ? "–" : "X") : ""}</button>`);
  }
  const editor = state.pitchEditor;
  const editorIndex = editor ? samples.findIndex(sample => sample.id === editor.sampleId) : -1;
  const editorSample = editorIndex >= 0 ? samples[editorIndex] : null;
  const editorOffset = editor && editorSample ? pitchAt(currentPattern, editorIndex, editor.row) : 0;
  const editorGlobal = editorSample?.playbackOffset ?? 0;
  const editorCombined = editorGlobal + editorOffset;
  const editorSelected = !!(editor && editorSample && currentPattern.cells[editorIndex][editor.row]);
  const editorInvalid = !!(editor && editorSample && editorSelected && pitchPeriod(editorSample.period, editorCombined) === null);
  const editorHtml = editor && editorSample ? `
    <div id="pitch-editor" class="pitch-editor" role="dialog" aria-label="Pitch adjustment" style="left:${editor.x}px;top:${editor.y}px">
      <div class="section-head"><h3>Pitch · ${positionLabel(editor.row)}</h3><button type="button" class="icon-button" id="close-pitch" aria-label="Close pitch adjustment">×</button></div>
      <p class="pitch-sample">${escape(editorSample.name)}</p>
      <label class="field">Semitone adjustment<select id="pitch-offset">${Array.from({ length: 25 }, (_, i) => i - 12).map(value => `<option value="${value}" ${value === editorOffset ? "selected" : ""}>${value > 0 ? "+" : ""}${value}${value === 0 ? " · base note" : ""}</option>`).join("")}</select></label>
      <p class="${editorInvalid ? "pitch-warning" : "subtle"}">${pitchName(editorSample.period, editorCombined)}${editorInvalid ? " is beyond the MOD range C-1 to B-3. Playback works, but saving and export are blocked." : ""}</p>
      ${!editorSelected ? `<button type="button" class="button" id="set-pitch">Set note</button>` : ""}
      ${editorInvalid && !editor.fixing ? `<button type="button" class="button" id="fix-pitch">Fix</button>` : ""}
      ${editorInvalid && editor.fixing ? `<div class="pitch-fixes"><p class="subtle">Keep the semitone adjustments and choose how to fit them into the MOD range.</p>
        <button type="button" class="button" id="fix-base">Change base note to ${noteName(baseForSampleNotes(editorSample, patterns, editorIndex))}</button>
        <button type="button" class="button" id="fix-clone">Clone at ${noteName(adjustedBasePeriod(editorSample.period, [editorGlobal, editorCombined]))} · this note</button>
        <button type="button" class="button" id="fix-clone-all">Clone at ${noteName(baseForSampleNotes(editorSample, patterns, editorIndex))} · most extreme note</button>
        <p class="subtle">Changing the base resamples this sample. Cloning moves compatible out-of-range notes across all patterns; the most extreme option fits them all. If the original sample note is still out of range, change it too.</p>
        <button type="button" class="button" id="cancel-pitch-fix">Cancel</button></div>` : ""}
    </div>` : "";
  root.innerHTML = `
    <div class="app-shell">
      <header class="topbar">
        <div class="brand"><div class="brand-mark" aria-hidden="true"><i></i><i></i><i></i><i></i></div><div><h1>ModStep</h1><p>Sample sequencer</p></div></div>
        <div class="top-meta">Made for ProTracker<br>Everything stays on this device</div>
      </header>
      <main class="workstation">
        <div class="transport">
          <div class="transport-title"><h2>Make a pattern.</h2><p>Arrange samples, listen, then export a MOD.</p></div>
          <div class="transport-controls">
            <label class="field grid-name-field">Grid name<input id="grid-name" type="text" value="${escape(state.name)}" placeholder="ModStep" /></label>
            <label class="field">Tempo · BPM<input id="tempo" type="number" min="32" max="255" step="1" value="${state.tempo}" /></label>
            <button type="button" class="button ${state.playing ? "" : "primary"}" id="play" ${state.playing && state.playMode === "song" ? "disabled" : ""}>${state.playing && state.playMode !== "song" ? "■ Stop" : "▶ Play pattern"}</button>
            <button type="button" class="button" id="play-song" ${state.playing && state.playMode !== "song" ? "disabled" : ""}>${state.playing && state.playMode === "song" ? "■ Stop" : "▶ Play song"}</button>
            <button type="button" class="button" id="save-grid" ${state.importing || state.saving || hasInvalidSamples ? "disabled" : ""} ${hasInvalidSamples ? 'title="Change out-of-range sample notes before saving."' : ""}>${state.saving ? "Saving…" : "Save grid"}</button>
            <button type="button" class="button" id="load-grid" ${state.importing ? "disabled" : ""}>Load grid</button>
            <input id="grid-file" type="file" accept=".modstep,.json,application/json" hidden />
            <div class="export-controls"><button type="button" class="button dark" id="export" ${hasInvalidSamples ? 'disabled title="Change out-of-range sample notes before exporting."' : ""}>Export MOD ↓</button><div class="export-size" role="status" aria-live="polite">${size.bytes === null ? escape(size.message) : `MOD size<br><strong>${size.bytes.toLocaleString("en-US")} bytes</strong>`}</div></div>
          </div>
        </div>
        ${state.legacyAvailable ? `<div class="legacy-recovery"><span>A previous browser save is available.</span><button type="button" class="button" id="recover-grid" ${state.importing ? "disabled" : ""}>Recover browser save</button><span>Save it to a file to keep it.</span></div>` : ""}
        <div class="alert ${state.error ? "visible" : ""}" role="alert">${escape(state.error)}</div>
        <div class="body-layout">
          <aside class="bank">
            <div class="section-head"><h3>Sample bank</h3><span class="count">${samples.length} imported</span></div>
            <p class="subtle">Imported samples appear as rows in the pattern, in priority order.</p>
            <button type="button" class="button import" id="import" ${state.importing ? "disabled" : ""}>${state.importing ? "Importing…" : "+ Import audio"}</button>
            <input id="files" type="file" accept="audio/*,.wav,.aif,.aiff,.mp3,.ogg,.flac,.m4a" multiple hidden />
            ${samples.length ? `<ol class="sample-list">${samples.map((sample, index) => {
              const offsets = samplePitchOffsets(sample, patterns, index);
              const duration = sample.source.duration * playbackRate(sample.period) / fineTuneRatio(sample.fineTune ?? 0) / pitchRate(sample.period, sample.playbackOffset ?? 0);
              return `<li class="sample"><span class="sample-index">${index + 1}</span><div class="sample-info"><div class="sample-name" title="${escape(sample.name)}">${escape(sample.name)}</div><div class="sample-detail">~${(Math.max(1, Math.round(sample.source.duration * playbackRate(sample.period) / fineTuneRatio(sample.fineTune ?? 0))) / 1024).toFixed(1)} KB · mono 8-bit</div></div><button type="button" class="icon-button" data-remove="${escape(sample.id)}" aria-label="Remove ${escape(sample.name)}" title="Remove sample">×</button><div class="sample-settings">
              <label class="sample-note">Fine tune · cents<input type="number" min="-1200" max="1200" step="1" value="${sample.fineTune ?? 0}" data-sample-fine-tune="${escape(sample.id)}" aria-label="Fine tune ${escape(sample.name)} in cents" aria-describedby="note-help" /></label>
              <p class="sample-detail">Full sample: ~${duration.toFixed(2)} s${Number.isInteger(state.tempo) && state.tempo >= 32 && state.tempo <= 255 ? ` · ~${(duration * state.tempo / 15).toFixed(2)} steps at ${state.tempo} BPM` : ""} (without cell adjustment)</p>
              <label class="sample-note">Playback offset<select data-sample-offset="${escape(sample.id)}" aria-label="Playback offset for ${escape(sample.name)}">${Array.from({ length: 25 }, (_, i) => i - 12).map(value => `<option value="${value}" ${(sample.playbackOffset ?? 0) === value ? "selected" : ""}>${value > 0 ? "+" : ""}${value} semitones</option>`).join("")}</select></label>
              <label class="sample-note">Sample note<select data-sample-note="${escape(sample.id)}" aria-label="Sample note for ${escape(sample.name)}" aria-describedby="note-help" ${invalidSamples[index] ? 'aria-invalid="true"' : ""}>${PROTRACKER_PERIODS.map((period) => `<option value="${period}" ${sample.period === period ? "selected" : ""}>${noteName(period)} · ${Math.round(playbackRate(period)).toLocaleString("en-US")} Hz${offsets.some(offset => pitchPeriod(period, offset) === null) ? " (OUT OF RANGE)" : period === DEFAULT_PERIOD ? " (default)" : ""}</option>`).join("")}</select></label>${invalidSamples[index] ? `<p class="pitch-warning">Change the sample note or pitch offsets to fit C-1 to B-3 before saving.</p>` : ""}</div><div class="audition-controls">${(["original", "resampled"] as const).map(mode => {
              const active = state.audition?.id === sample.id && state.audition.mode === mode;
              const action = active ? "Stop" : "Play";
              const label = mode === "original" ? "Original" : "Resampled";
              return `<button type="button" class="button audition-button" data-audition="${mode}" data-sample-id="${escape(sample.id)}" aria-label="${action} ${label.toLowerCase()} ${escape(sample.name)}">${action} ${label}</button>`;
            }).join("")}</div></li>`;
            }).join("")}</ol>` : `<div class="empty">No samples yet.<br>Import one or more audio files to begin.</div>`}
            <p class="subtle bank-note" id="note-help">Fine tune changes pitch and duration, from -1200 to +1200 cents. The sample note controls storage quality; playback offset and cell adjustments shift pitch in semitones.</p>
          </aside>
          <section class="score" aria-labelledby="score-title">
            <div class="arrangement">
              <div class="pattern-controls">
                <div class="section-head"><h3>Patterns</h3><span class="count">${patterns.length} / 100</span></div>
                <label class="field">Shown pattern<select id="pattern-select">${patterns.map(pattern => `<option value="${escape(pattern.id)}" ${pattern.id === selectedPattern ? "selected" : ""}>${escape(patternName(pattern))}</option>`).join("")}</select></label>
                <label class="field">Pattern name<input id="pattern-name" type="text" value="${escape(currentPattern.name)}" placeholder="Pattern name" /></label>
                <div class="arrangement-actions"><button type="button" class="button" id="add-pattern" ${patterns.length >= 100 ? "disabled" : ""}>+ New pattern</button><button type="button" class="button" id="clone-pattern" ${patterns.length >= 100 ? "disabled" : ""}>Clone pattern</button><button type="button" class="button" id="remove-pattern" ${patterns.length <= 1 ? "disabled" : ""}>Delete pattern</button></div>
                ${state.cloneName != null ? `<form id="clone-form" class="clone-form"><label class="field">Name for cloned pattern<input id="clone-name" type="text" value="${escape(state.cloneName)}" /></label><div class="arrangement-actions"><button type="submit" class="button primary">Create clone</button><button type="button" class="button" id="cancel-clone">Cancel</button></div></form>` : ""}
              </div>
              <div class="song-controls">
                <div class="section-head"><h3>Song order</h3><span class="count">${order.length} / 128</span></div>
                <p class="subtle">Choose where song playback starts. Reuse and reorder patterns as needed.</p>
                <ol class="song-list">${order.map((id, index) => `<li class="song-item ${state.currentSongPosition === index ? "playing" : ""}" data-song-position="${index}"><label class="song-start"><input type="radio" name="song-start" value="${index}" ${index === (state.songStart ?? 0) ? "checked" : ""} aria-label="Start song at position ${index + 1}" /><span>${String(index + 1).padStart(2, "0")}</span></label><select data-order-index="${index}" aria-label="Pattern at song position ${index + 1}">${patterns.map(pattern => `<option value="${escape(pattern.id)}" ${pattern.id === id ? "selected" : ""}>${escape(patternName(pattern))}</option>`).join("")}</select><button type="button" class="icon-button" data-move-song="${index}" data-direction="-1" aria-label="Move position ${index + 1} up" ${index === 0 ? "disabled" : ""}>↑</button><button type="button" class="icon-button" data-move-song="${index}" data-direction="1" aria-label="Move position ${index + 1} down" ${index === order.length - 1 ? "disabled" : ""}>↓</button><button type="button" class="icon-button" data-remove-song="${index}" aria-label="Remove song position ${index + 1}" ${order.length === 1 ? "disabled" : ""}>×</button></li>`).join("")}</ol>
                <button type="button" class="button" id="add-song-position" ${order.length >= 128 ? "disabled" : ""}>+ Add shown pattern</button>
              </div>
            </div>
            <div class="score-header"><div><h2 id="score-title">Pattern</h2><p class="subtle">64 positions · 1 channel · click to select; right-click or Shift+F10 to adjust pitch</p></div><div class="score-actions"><span class="position" id="position">${state.currentRow === null ? "Ready" : `Position ${positionLabel(state.currentRow)} / 63`}</span><button type="button" class="button" id="clear">Clear pattern</button></div></div>
            <div class="grid-scroll"><div class="sequencer">${grid.join("")}</div></div>
            ${samples.length ? "" : '<p class="empty">Import audio to add sample rows to the grid.</p>'}
            <div class="score-footer"><span>Lowest-numbered sample takes priority; the Stop row cuts playback when no sample is selected. Dimmed selections are kept.</span><span>Scroll horizontally for all 64 positions →</span></div>
            <div class="status" role="status">${escape(state.status)}</div>
          </section>
        </div>
      </main>
      <footer class="app-footer">David Hayes (SAUG) - AGPL 3.0</footer>
      ${editorHtml}
    </div>`;
  const gridElement = root.querySelector<HTMLElement>(".grid-scroll");
  if (gridElement) gridElement.scrollLeft = scrollLeft;
  const pitchEditor = root.querySelector<HTMLElement>("#pitch-editor");
  if (pitchEditor) {
    const bounds = pitchEditor.getBoundingClientRect();
    if (bounds.bottom > window.innerHeight - 8) {
      pitchEditor.style.top = `${Math.max(8, window.innerHeight - bounds.height - 8)}px`;
    }
  }
  if (focusedName) {
    const input = root.querySelector<HTMLInputElement>(`#${focusedName.id}`);
    input?.focus({ preventScroll: true });
    if (input && focusedName.start !== null && focusedName.end !== null) {
      input.setSelectionRange(focusedName.start, focusedName.end, focusedName.direction ?? undefined);
    }
  } else if (focusedPitch) {
    root.querySelector<HTMLSelectElement>("#pitch-offset")?.focus({ preventScroll: true });
  } else if (focusedFineTune !== undefined) {
    Array.from(root.querySelectorAll<HTMLInputElement>("[data-sample-fine-tune]"))
      .find(input => input.dataset.sampleFineTune === focusedFineTune)?.focus({ preventScroll: true });
  } else if (focusedOffset !== undefined) {
    Array.from(root.querySelectorAll<HTMLSelectElement>("[data-sample-offset]"))
      .find(select => select.dataset.sampleOffset === focusedOffset)?.focus({ preventScroll: true });
  } else if (focusedStep) {
    const selector = focusedStep.stop ? `[data-stop][data-row="${focusedStep.row}"]` : `.step[data-sample="${focusedStep.sample}"][data-row="${focusedStep.row}"]`;
    root.querySelector<HTMLElement>(selector)?.focus({ preventScroll: true });
  } else if (focusedAudition) {
    Array.from(root.querySelectorAll<HTMLButtonElement>("[data-audition]"))
      .find(button => button.dataset.sampleId === focusedAudition.id && button.dataset.audition === focusedAudition.mode)
      ?.focus({ preventScroll: true });
  } else if (focusedNote !== undefined) {
    Array.from(root.querySelectorAll<HTMLSelectElement>("[data-sample-note]"))
      .find((select) => select.dataset.sampleNote === focusedNote)?.focus({ preventScroll: true });
  }
}

export function updatePlayhead(root: HTMLElement, previous: number | null, current: number | null): void {
  if (previous !== null) root.querySelectorAll(`[data-row="${previous}"], [data-row-label="${previous}"]`).forEach((el) => el.classList.remove("current"));
  if (current !== null) root.querySelectorAll(`[data-row="${current}"], [data-row-label="${current}"]`).forEach((el) => el.classList.add("current"));
  const label = root.querySelector("#position");
  if (label) label.textContent = current === null ? "Ready" : `Position ${positionLabel(current)} / 63`;
}

export function updateSongPlayhead(root: HTMLElement, previous: number | null, current: number | null): void {
  if (previous !== null) root.querySelector(`[data-song-position="${previous}"]`)?.classList.remove("playing");
  if (current !== null) root.querySelector(`[data-song-position="${current}"]`)?.classList.add("playing");
}
