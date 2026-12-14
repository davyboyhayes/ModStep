import { compileMod, requiredSliceSpan, type ModCell } from "./mod";
import { MAX_SAMPLE_BYTES, playbackRate, quantizeAudio, quantizedLength } from "./audio";
import type { ImportedSample, Sample } from "./view";

export function rowStartSeconds(row: number, tempo: number): number {
  if (row === 0) return 0;
  // The initial tick is already running at ProTracker's default 125 BPM when
  // the row-zero Fxx command changes the tempo for the remaining ticks.
  return row * 15 / tempo + 0.02 - 2.5 / tempo;
}

export function resolveSequence(samples: readonly Pick<Sample, "id">[], cells: boolean[][]): (string | null)[] {
  if (cells.length !== samples.length || cells.some((row) => row.length !== 64)) {
    throw new Error("The sample grid must contain 64 positions for each imported sample.");
  }
  return Array.from({ length: 64 }, (_, position) =>
    samples.find((_, sample) => cells[sample][position])?.id ?? null);
}

type SequenceSample = Pick<Sample, "id" | "period"> & { length: number };

function retainedLength(sample: SequenceSample, span: number): number {
  if (!span) return 1;
  // Some tracker mixers crossfade the old voice briefly after a retrigger.
  return Math.min(sample.length, span + Math.ceil(playbackRate(sample.period) * 0.02));
}

function planSequence(samples: readonly SequenceSample[], cells: boolean[][], tempo: number, stops: readonly boolean[]) {
  if (!samples.length) throw new Error("Import at least one audio sample first.");
  if (!Number.isInteger(tempo) || tempo < 32 || tempo > 255) {
    throw new Error("Tempo must be a whole number between 32 and 255 BPM.");
  }
  const resolved = resolveSequence(samples, cells);
  if (stops.length !== 64 || stops.some(stop => typeof stop !== "boolean")) {
    throw new Error("The stop row must contain 64 positions.");
  }
  if (!resolved.some(Boolean)) {
    throw new Error("Place at least one sample on the grid first.");
  }

  const minimumRowDuration = Math.min(rowStartSeconds(1, tempo), 15 / tempo);
  const channel = Array<ModCell>(64).fill(null);
  for (let row = 0; row < 64; row++) {
    if (stops[row] && !resolved[row]) channel[row] = { cut: true };
  }
  const spans = samples.map(() => 0);
  const triggers: { row: number; slice: number; gateRows: number }[] = [];
  for (let row = 0; row < 64; row++) {
    const id = resolved[row];
    if (!id) continue;
    const slice = samples.findIndex((sample) => sample.id === id);
    if (slice < 0) throw new Error(`Position ${row + 1} references a removed sample.`);
    const period = samples[slice].period;
    const rate = playbackRate(period);
    let nextRows = 1;
    while (nextRows < 64 && channel[(row + nextRows) % 64] === null &&
      !resolved[(row + nextRows) % 64]) nextRows++;
    const sampleRows = Math.max(1, Math.ceil((samples[slice].length + 1) / rate / minimumRowDuration));
    const gateRows = Math.min(sampleRows, nextRows);
    triggers.push({ row, slice, gateRows });
    spans[slice] = Math.max(spans[slice], requiredSliceSpan(period, 6, tempo, gateRows));
    channel[row] = { slice, period };
    if (gateRows < nextRows) channel[(row + gateRows) % 64] = { cut: true };
  }
  return { resolved, triggers, channel, spans };
}

function importedPlan(samples: ImportedSample[], cells: boolean[][], tempo: number, stops: readonly boolean[]) {
  const lengths = samples.map(({ id, name, period, fineTune, source }) => {
    try {
      return { id, period, length: quantizedLength(source, period, fineTune) };
    } catch (error) {
      throw new Error(`${name}: ${error instanceof Error ? error.message : String(error)}`);
    }
  });
  return { lengths, plan: planSequence(lengths, cells, tempo, stops) };
}

export function prepareSamples(samples: ImportedSample[], cells: boolean[][], tempo: number, stops: readonly boolean[] = Array(64).fill(false)): Sample[] {
  const { lengths, plan } = importedPlan(samples, cells, tempo, stops);
  return samples.map(({ id, name, period, fineTune, source }, index) => {
    const length = retainedLength(lengths[index], plan.spans[index]);
    if (length > MAX_SAMPLE_BYTES) {
      throw new Error(`${name}: audible sample exceeds the ProTracker bank limit. Choose a lower note or add an earlier trigger.`);
    }
    return { id, name, period, pcm: quantizeAudio(source, period, length, fineTune) };
  });
}

export function compileSequence(samples: Sample[], cells: boolean[][], tempo: number, title?: string, stops: readonly boolean[] = Array(64).fill(false)) {
  const { channel, spans, resolved, triggers } = planSequence(
    samples.map(sample => ({ id: sample.id, period: sample.period, length: sample.pcm.length })),
    cells, tempo, stops,
  );
  // Keep the longest audible prefix and enough space to reach every gate.
  const slices = samples.map((sample, index) => {
    const length = Math.max(1, spans[index], retainedLength(
      { id: sample.id, period: sample.period, length: sample.pcm.length }, spans[index],
    ));
    const pcm = new Int8Array(length);
    pcm.set(sample.pcm.subarray(0, length));
    return pcm;
  });
  const channels = [channel, ...Array.from({ length: 3 }, () => Array<ModCell>(64).fill(null))];
  return { ...compileMod({ slices, channels, bpm: tempo, title }), slices, resolved, triggers };
}

export function measureSequence(samples: ImportedSample[], cells: boolean[][], tempo: number, stops: readonly boolean[] = Array(64).fill(false)): number {
  const { lengths, plan } = importedPlan(samples, cells, tempo, stops);
  const measured = lengths.map(({ id, period, length }, index) => {
    const trimmed = retainedLength({ id, period, length }, plan.spans[index]);
    if (trimmed > MAX_SAMPLE_BYTES) {
      throw new Error(`${samples[index].name}: audible sample exceeds the ProTracker bank limit. Choose a lower note or add an earlier trigger.`);
    }
    return { id, name: samples[index].name, period, pcm: new Int8Array(trimmed) };
  });
  return compileSequence(measured, cells, tempo, undefined, stops).bytes.length;
}
