import { noteName } from "./audio";
import { adjustedBasePeriod, pitchPeriod } from "./pitch";
import { ensurePitches, pitchAt, samplePitchOffsets, type Pattern } from "./song";
import type { ImportedSample } from "./view";

export function baseForSampleNotes(sample: ImportedSample, patterns: readonly Pattern[], index: number): number {
  return adjustedBasePeriod(sample.period, samplePitchOffsets(sample, patterns, index));
}

export function cloneForOutOfRangeNotes(
  samples: ImportedSample[], patterns: Pattern[], index: number, newId: string, newPeriod: number,
): { sample: ImportedSample; moved: number } {
  const original = samples[index];
  if (!original || samples.some(sample => sample.id === newId)) throw new Error("Cannot clone this sample.");
  const global = original.playbackOffset ?? 0;
  let moved = 0;
  for (const pattern of patterns) {
    for (let row = 0; row < 64; row++) {
      const offset = pitchAt(pattern, index, row);
      if (pattern.cells[index][row] && pitchPeriod(original.period, global + offset) === null &&
          pitchPeriod(newPeriod, global + offset) !== null) moved++;
    }
  }
  if (!moved) throw new Error("No out-of-range notes can be moved to the new sample.");

  const clone = { ...original, id: newId, name: `${original.name} (${noteName(newPeriod)})`, period: newPeriod };
  samples.splice(index + 1, 0, clone);
  for (const pattern of patterns) {
    const pitches = ensurePitches(pattern);
    const cells = Array<boolean>(64).fill(false);
    const offsets = Array<number>(64).fill(0);
    for (let row = 0; row < 64; row++) {
      const offset = pitches[index][row];
      if (pattern.cells[index][row] && pitchPeriod(original.period, global + offset) === null &&
          pitchPeriod(newPeriod, global + offset) !== null) {
        cells[row] = true;
        offsets[row] = offset;
        pattern.cells[index][row] = false;
        pitches[index][row] = 0;
      }
    }
    pattern.cells.splice(index + 1, 0, cells);
    pitches.splice(index + 1, 0, offsets);
  }
  return { sample: clone, moved };
}
