import { expect, test } from "vitest";
import { adjustedBasePeriod, pitchName, pitchPeriod, pitchRate } from "../src/pitch";
import { baseForSampleNotes, cloneForOutOfRangeNotes } from "../src/pitch-fix";
import { invalidPitchCount, newPattern } from "../src/song";
import type { ImportedSample } from "../src/view";

test("supports both ends of the MOD range and extrapolates only in preview", () => {
  expect(pitchPeriod(856, -1)).toBeNull();
  expect(pitchName(856, -1)).toBe("B-0");
  expect(pitchPeriod(214, 11)).toBe(113);
  expect(pitchPeriod(214, 12)).toBeNull();
  expect(pitchName(214, 12)).toBe("C-4");
  expect(pitchRate(214, 12)).toBeCloseTo(pitchRate(214, 0) * 2);
  expect(pitchPeriod(856, 24)).toBe(214);
  expect(pitchPeriod(113, -24)).toBe(453);
  expect(() => pitchPeriod(214, 25)).toThrow("whole number");
});

test("base fix accommodates all offsets and cloning only moves compatible invalid notes", () => {
  const samples: ImportedSample[] = [
    { id: "a", name: "sample", period: 856, source: {} as AudioBuffer },
    { id: "b", name: "later", period: 214, source: {} as AudioBuffer },
  ];
  const a = newPattern("a", "A", 2);
  const b = newPattern("b", "B", 2);
  a.cells[0][1] = a.cells[1][1] = true;
  b.cells[0][2] = true;
  a.pitches![0][1] = -12;
  b.pitches![0][2] = -6;
  expect(invalidPitchCount(samples, [a, b])).toBe(2);
  const period = adjustedBasePeriod(856, [-12]);
  expect(period).toBe(428);
  expect(baseForSampleNotes(samples[0], [a, b], 0)).toBe(428);
  const result = cloneForOutOfRangeNotes(samples, [a, b], 0, "clone", period);
  expect(result.moved).toBe(2);
  expect(samples.map(sample => sample.id)).toEqual(["a", "clone", "b"]);
  expect(a.cells[1][1]).toBe(true);
  expect(a.cells[2][1]).toBe(true);
  expect(a.pitches![1][1]).toBe(-12);
  expect(b.pitches![1][2]).toBe(-6);
  expect(invalidPitchCount(samples, [a, b])).toBe(0);
});

test.each([
  { base: 143, current: 6, extreme: 12, currentBase: 160, allBase: 226 },
  { base: 856, current: -6, extreme: -12, currentBase: 604, allBase: 428 },
])("the extreme-note clone fits all invalid notes across patterns in either direction", ({ base, current, extreme, currentBase, allBase }) => {
  const samples: ImportedSample[] = [{ id: "a", name: "sample", period: base, source: {} as AudioBuffer }];
  const first = newPattern("first", "First", 1);
  const second = newPattern("second", "Second", 1);
  first.cells[0][1] = second.cells[0][2] = true;
  first.pitches![0][1] = current;
  second.pitches![0][2] = extreme;
  expect(adjustedBasePeriod(base, [current])).toBe(currentBase);
  expect(baseForSampleNotes(samples[0], [first, second], 0)).toBe(allBase);
  const result = cloneForOutOfRangeNotes(samples, [first, second], 0, "clone", allBase);
  expect(result.moved).toBe(2);
  expect(first.pitches![1][1]).toBe(current);
  expect(second.pitches![1][2]).toBe(extreme);
  expect(invalidPitchCount(samples, [first, second])).toBe(0);
});

test("sample-wide offsets are included when choosing a base and moving invalid notes", () => {
  const samples: ImportedSample[] = [{ id: "a", name: "sample", period: 214, playbackOffset: 4, fineTune: -37, source: {} as AudioBuffer }];
  const a = newPattern("a", "A", 1);
  const b = newPattern("b", "B", 1);
  a.cells[0][1] = b.cells[0][2] = true;
  a.pitches![0][1] = 8;
  b.pitches![0][2] = 12;
  expect(baseForSampleNotes(samples[0], [a, b], 0)).toBe(285);
  const result = cloneForOutOfRangeNotes(samples, [a, b], 0, "clone", 285);
  expect(result.moved).toBe(2);
  expect(result.sample.playbackOffset).toBe(4);
  expect(result.sample.fineTune).toBe(-37);
  expect(invalidPitchCount(samples, [a, b])).toBe(0);
});
