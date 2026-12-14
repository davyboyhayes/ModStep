import { MAX_SAMPLE_BYTES, playbackRate, quantizeAudio, quantizedLength } from "./audio";
import { compileSongMod, requiredSliceSpan, type ModCell } from "./mod";
import { resolveSequence, rowStartSeconds } from "./sequence";
import type { ImportedSample, Sample } from "./view";
import { pitchPeriod, validOffset } from "./pitch";

export interface Pattern {
  id: string;
  name: string;
  cells: boolean[][];
  pitches?: number[][];
  stops: boolean[];
}

export function newPattern(id: string, name: string, sampleCount: number): Pattern {
  return { id, name, cells: Array.from({ length: sampleCount }, () => Array<boolean>(64).fill(false)),
    pitches: Array.from({ length: sampleCount }, () => Array<number>(64).fill(0)),
    stops: Array<boolean>(64).fill(false) };
}

export function pitchAt(pattern: Pattern, sample: number, row: number): number {
  return pattern.pitches?.[sample]?.[row] ?? 0;
}

export function ensurePitches(pattern: Pattern): number[][] {
  if (!pattern.pitches) pattern.pitches = pattern.cells.map(() => Array<number>(64).fill(0));
  return pattern.pitches;
}

type PitchSample = Pick<Sample, "period" | "playbackOffset">;

export function samplePitchOffsets(sample: PitchSample, patterns: readonly Pattern[], index: number): number[] {
  const global = sample.playbackOffset ?? 0;
  const offsets = [global];
  for (const pattern of patterns) {
    pattern.cells[index].forEach((selected, row) => {
      if (selected) offsets.push(global + pitchAt(pattern, index, row));
    });
  }
  return offsets;
}

export function samplePitchInvalid(sample: PitchSample, patterns: readonly Pattern[], index: number, period = sample.period): boolean {
  return samplePitchOffsets(sample, patterns, index).some(offset => pitchPeriod(period, offset) === null);
}

export function invalidPitchCount(samples: readonly PitchSample[], patterns: readonly Pattern[]): number {
  let count = 0;
  for (const pattern of patterns) {
    for (let sample = 0; sample < samples.length; sample++) {
      for (let row = 0; row < 64; row++) {
        if (pattern.cells[sample][row] && pitchPeriod(samples[sample].period, (samples[sample].playbackOffset ?? 0) + pitchAt(pattern, sample, row)) === null) count++;
      }
    }
  }
  return count;
}

type LengthSample = Pick<Sample, "id" | "period" | "playbackOffset"> & { length: number };

function planSong(samples: readonly LengthSample[], patterns: readonly Pattern[], order: readonly string[], tempo: number) {
  if (!samples.length) throw new Error("Import at least one audio sample first.");
  if (!Number.isInteger(tempo) || tempo < 32 || tempo > 255) throw new Error("Tempo must be a whole number between 32 and 255 BPM.");
  if (!patterns.length || patterns.length > 100 || new Set(patterns.map(p => p.id)).size !== patterns.length) {
    throw new Error("A song must contain 1 to 100 distinct patterns.");
  }
  const indexes = order.map(id => patterns.findIndex(pattern => pattern.id === id));
  if (!indexes.length || indexes.length > 128 || indexes.some(index => index < 0)) {
    throw new Error("The song order must contain 1 to 128 valid pattern positions.");
  }
  for (const pattern of patterns) {
    if (pattern.stops.length !== 64 || pattern.stops.some(stop => typeof stop !== "boolean")) {
      throw new Error("The stop row must contain 64 positions.");
    }
    resolveSequence(samples, pattern.cells);
    if (pattern.pitches && (pattern.pitches.length !== samples.length ||
        pattern.pitches.some(row => row.length !== 64 || row.some(offset => !validOffset(offset))))) {
      throw new Error("Pitch adjustments must be whole numbers from -12 to +12 for every position.");
    }
  }
  if (samples.some(sample => !validOffset(sample.playbackOffset ?? 0))) {
    throw new Error("Playback offsets must be whole numbers from -12 to +12.");
  }
  if (samples.some((sample, index) => samplePitchInvalid(sample, patterns, index))) {
    throw new Error("Some notes are outside the ProTracker range. Change the sample note or right-click a red cell and choose Fix before exporting.");
  }
  const channels = patterns.map(pattern => {
    const resolved = resolveSequence(samples, pattern.cells);
    return resolved.map((id, row): ModCell => {
      if (id !== null) {
        const slice = samples.findIndex(sample => sample.id === id);
        const period = pitchPeriod(samples[slice].period, (samples[slice].playbackOffset ?? 0) + pitchAt(pattern, slice, row));
        if (period === null) throw new Error("A selected cell is outside the ProTracker note range.");
        return { slice, period };
      }
      return pattern.stops[row] ? { cut: true } : null;
    });
  });
  const routes = [indexes, ...patterns.flatMap((_, index) => indexes.includes(index) ? [] : [[index]])]
    .map(route => route.flatMap(index => Array.from({ length: 64 }, (_, row) => ({ index, row }))));
  const originals = routes.map(route => route.map(({ index, row }) => channels[index][row]));
  if (!originals.some(route => route.some(cell => cell !== null && "slice" in cell))) {
    throw new Error("Place at least one sample on a pattern first.");
  }

  // A cut is safe only when every occurrence of that pattern row has no
  // still-audible incoming voice, including the song's wraparound.
  const safe = patterns.map(() => Array<boolean>(64).fill(true));
  const candidates: { route: number; position: number }[] = [];
  const minRow = Math.min(rowStartSeconds(1, tempo), 15 / tempo);
  for (const [routeIndex, route] of routes.entries()) {
    const original = originals[routeIndex];
    let active: { slice: number; period: number; elapsed: number } | null = null;
    let last = original.length - 1;
    while (last >= 0 && original[last] === null) last--;
    if (last >= 0) {
      const cell = original[last];
      if (cell && "slice" in cell) active = { slice: cell.slice, period: cell.period, elapsed: original.length - last };
    }
    for (let i = 0; i < original.length; i++) {
      const cell = original[i];
      if (cell) {
        active = "slice" in cell ? { slice: cell.slice, period: cell.period, elapsed: 0 } : null;
      } else if (active) {
        const sample = samples[active.slice];
        const durationRows = Math.max(1, Math.ceil((sample.length + 1) / playbackRate(active.period) / minRow));
        const { index, row } = route[i];
        if (active.elapsed < durationRows) safe[index][row] = false;
        else if (active.elapsed === durationRows) candidates.push({ route: routeIndex, position: i });
      }
      if (active) active.elapsed++;
    }
  }
  for (const candidate of candidates) {
    const route = routes[candidate.route];
    const original = originals[candidate.route];
    for (let delta = 0; delta < route.length; delta++) {
      const position = (candidate.position + delta) % route.length;
      if (original[position] !== null) break;
      const { index, row } = route[position];
      if (safe[index][row]) {
        channels[index][row] = { cut: true };
        break;
      }
    }
  }
  const spans = samples.map(() => 0);
  const fadeBytes = samples.map(() => 0);
  for (const route of routes) {
    const finalCells = route.map(({ index, row }) => channels[index][row]);
    for (let i = 0; i < finalCells.length; i++) {
      const cell = finalCells[i];
      if (!cell || !("slice" in cell)) continue;
      let rows = 1;
      while (rows < finalCells.length && finalCells[(i + rows) % finalCells.length] === null) rows++;
      spans[cell.slice] = Math.max(spans[cell.slice], requiredSliceSpan(cell.period, 6, tempo, rows));
      fadeBytes[cell.slice] = Math.max(fadeBytes[cell.slice], Math.ceil(playbackRate(cell.period) * 0.02));
    }
  }
  return { channels, indexes, spans, fadeBytes };
}

function retainedLength(sample: LengthSample, span: number, fadeBytes: number): number {
  return span ? Math.min(sample.length, span + fadeBytes) : 1;
}

function lengthsFor(samples: readonly ImportedSample[]): LengthSample[] {
  return samples.map(({ id, name, period, playbackOffset, fineTune, source }) => {
    try { return { id, period, playbackOffset, length: quantizedLength(source, period, fineTune) }; }
    catch (error) { throw new Error(`${name}: ${error instanceof Error ? error.message : String(error)}`); }
  });
}

export function prepareSongSamples(samples: ImportedSample[], patterns: Pattern[], order: string[], tempo: number): Sample[] {
  const lengths = lengthsFor(samples);
  const { spans, fadeBytes } = planSong(lengths, patterns, order, tempo);
  return samples.map(({ id, name, period, playbackOffset, fineTune, source }, index) => {
    const length = retainedLength(lengths[index], spans[index], fadeBytes[index]);
    if (length > MAX_SAMPLE_BYTES) throw new Error(`${name}: audible sample exceeds the ProTracker bank limit. Choose a lower note or add an earlier trigger.`);
    return { id, name, period, playbackOffset, pcm: quantizeAudio(source, period, length, fineTune) };
  });
}

export function compileSong(samples: Sample[], patterns: Pattern[], order: string[], tempo: number, title?: string) {
  const lengths = samples.map(sample => ({ id: sample.id, period: sample.period, playbackOffset: sample.playbackOffset, length: sample.pcm.length }));
  const { channels, indexes, spans, fadeBytes } = planSong(lengths, patterns, order, tempo);
  const slices = samples.map((sample, index) => {
    const length = Math.max(1, index === samples.length - 1 ? 0 : spans[index], retainedLength(lengths[index], spans[index], fadeBytes[index]));
    if (length > MAX_SAMPLE_BYTES) throw new Error(`${sample.name}: the required silent padding exceeds the ProTracker bank limit.`);
    const pcm = new Int8Array(length);
    pcm.set(sample.pcm.subarray(0, length));
    return pcm;
  });
  const exportOrder = [...patterns.keys()].filter(index => !indexes.includes(index))
    .concat([...patterns.keys()].filter(index => indexes.includes(index)));
  const modPatterns = exportOrder.map(index => [channels[index], ...Array.from({ length: 3 }, () => Array<ModCell>(64).fill(null))]);
  const songOrder = indexes.map(index => exportOrder.indexOf(index));
  return { ...compileSongMod({ slices, patterns: modPatterns, order: songOrder, bpm: tempo, title }), slices };
}

export function measureSong(samples: ImportedSample[], patterns: Pattern[], order: string[], tempo: number): number {
  const lengths = lengthsFor(samples);
  const { spans, fadeBytes } = planSong(lengths, patterns, order, tempo);
  const measured = lengths.map((sample, index) => {
    const length = retainedLength(sample, spans[index], fadeBytes[index]);
    if (length > MAX_SAMPLE_BYTES) throw new Error(`${samples[index].name}: audible sample exceeds the ProTracker bank limit. Choose a lower note or add an earlier trigger.`);
    return { ...sample, name: samples[index].name, pcm: new Int8Array(length) };
  });
  return compileSong(measured, patterns, order, tempo).bytes.length;
}
