import { expect, test } from "vitest";
import { quantizeAudio } from "../src/audio";
import { compileSequence, measureSequence, prepareSamples } from "../src/sequence";
import type { ImportedSample } from "../src/view";

function source(length: number): AudioBuffer {
  const data = Float32Array.from({ length }, (_, i) => Math.sin(i / 12) * 0.5);
  return {
    length, duration: length / 48000, sampleRate: 48000, numberOfChannels: 1,
    getChannelData: () => data,
  } as AudioBuffer;
}

test("measured bytes match the actual export as notes, positions and tempo change", () => {
  const samples: ImportedSample[] = [
    { id: "a", name: "bass", source: source(4801), period: 428 },
    { id: "b", name: "cymbal", source: source(7207), period: 214 },
  ];
  const cells = samples.map(() => Array<boolean>(64).fill(false));
  cells[0][0] = cells[0][63] = cells[1][3] = true;
  const actual = (tempo: number) => compileSequence(samples.map(sample => ({
    id: sample.id, name: sample.name, period: sample.period,
    pcm: quantizeAudio(sample.source, sample.period),
  })), cells, tempo).bytes.length;
  expect(measureSequence(samples, cells, 125)).toBe(actual(125));
  const before = measureSequence(samples, cells, 125);
  samples[1].period = 113;
  const after = measureSequence(samples, cells, 125);
  expect(after).toBe(actual(125));
  expect(after).toBeGreaterThan(before);
  cells[1][1] = true;
  expect(measureSequence(samples, cells, 60)).toBe(actual(60));
  expect(measureSequence(samples, cells, 255)).toBe(actual(255));
});

test("size calculation does not resample audio and reports non-exportable patterns", () => {
  const data = source(4800);
  data.getChannelData = () => { throw new Error("Audio was read"); };
  const samples: ImportedSample[] = [{ id: "a", name: "sample", source: data, period: 214 }];
  const cells = [Array<boolean>(64).fill(false)];
  expect(() => measureSequence(samples, cells, 125)).toThrow("Place at least one");
  cells[0][0] = true;
  expect(measureSequence(samples, cells, 125)).toBeGreaterThan(2108);
  expect(() => measureSequence(samples, cells, 0)).toThrow("Tempo");
  samples[0].source = { length: 1, duration: 10, numberOfChannels: 1 } as AudioBuffer;
  expect(() => measureSequence(samples, cells, 125)).toThrow("audible sample exceeds");
  const bank = Array.from({ length: 3 }, (_, i) => ({
    id: `${i}`, name: `sample ${i}`, period: 214,
    source: { length: 300000, duration: 6.25, numberOfChannels: 1 } as AudioBuffer,
  }));
  const bankCells = bank.map(() => Array<boolean>(64).fill(false));
  bankCells[0][0] = bankCells[1][18] = bankCells[2][36] = bankCells[0][54] = true;
  expect(() => measureSequence(bank, bankCells, 125)).toThrow("sample bank exceeds");
});

test("trimmed long sources and displayed sizes match the final export", () => {
  const samples: ImportedSample[] = [
    { id: "a", name: "long", source: source(480000), period: 214 },
    { id: "b", name: "next", source: source(4800), period: 214 },
  ];
  const cells = samples.map(() => Array<boolean>(64).fill(false));
  cells[0][0] = cells[1][1] = true;
  const prepared = prepareSamples(samples, cells, 200);
  expect(prepared[0].pcm.length).toBeLessThan(2000);
  const compiled = compileSequence(prepared, cells, 200);
  expect(measureSequence(samples, cells, 200)).toBe(compiled.bytes.length);
  cells[1][1] = false;
  expect(() => prepareSamples(samples, cells, 200)).toThrow("audible sample exceeds");
});

test("stop positions reduce measured and exported sample size", () => {
  const samples: ImportedSample[] = [{ id: "a", name: "long", source: source(48000), period: 214 }];
  const cells = [Array<boolean>(64).fill(false)];
  cells[0][0] = true;
  const stops = Array<boolean>(64).fill(false);
  const full = measureSequence(samples, cells, 125, stops);
  stops[1] = true;
  const prepared = prepareSamples(samples, cells, 125, stops);
  const size = measureSequence(samples, cells, 125, stops);
  expect(size).toBe(compileSequence(prepared, cells, 125, undefined, stops).bytes.length);
  expect(size).toBeLessThan(full);
});
