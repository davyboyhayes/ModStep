import { expect, test } from "vitest";
import decode, { info } from "@audio/decode-mod";
import { playbackRate } from "../src/audio";
import { requiredSliceSpan } from "../src/mod";
import { compileSong, measureSong, newPattern, prepareSongSamples } from "../src/song";
import type { ImportedSample, Sample } from "../src/view";

const samples: Sample[] = [
  { id: "a", name: "positive", period: 214, pcm: new Int8Array(18000).fill(64) },
  { id: "b", name: "negative", period: 214, pcm: new Int8Array(2000).fill(-64) },
];
const effect = (bytes: Uint8Array, pattern: number, row: number) =>
  Array.from(bytes.slice(1084 + pattern * 1024 + row * 16, 1088 + pattern * 1024 + row * 16));

test("exports every pattern and the repeated song order, retaining the longest cross-pattern trigger", async () => {
  const a = newPattern("a", "Break", 2);
  const b = newPattern("b", "Fill", 2);
  const c = newPattern("c", "Ending", 2);
  a.cells[0][63] = true;
  b.cells[1][3] = true;
  c.cells[1][10] = true;
  const result = compileSong(samples, [a, b, c], ["a", "b", "a", "c"], 255);
  expect(Array.from(result.bytes.slice(950, 951))).toEqual([4]);
  expect(Array.from(result.bytes.slice(952, 956))).toEqual([0, 1, 0, 2]);
  expect((await info(result.bytes)).patterns).toBe(3);
  expect(effect(result.bytes, 0, 63)[2] & 15).toBe(0);
  expect(effect(result.bytes, 1, 3)[2] & 15).toBe(9);
  expect(effect(result.bytes, 2, 10)[2] & 15).toBe(9);
  expect(effect(result.bytes, 2, 3)).toEqual([0, 0, 0, 0]);
  expect(result.slices[0].length).toBe(requiredSliceSpan(214, 6, 255, 11) + Math.ceil(playbackRate(214) * 0.02));
  expect(result.sliceOffsets[1] % 256).toBe(0);
  const { channelData } = await decode(result.bytes, { sampleRate: 44100, channels: 1, duration: 4.2, interpolation: 1 });
  const average = (seconds: number) => {
    const data = channelData[0].slice(Math.floor(seconds * 44100), Math.floor((seconds + 0.01) * 44100));
    return data.reduce((sum: number, value: number) => sum + value, 0) / data.length;
  };
  const boundary = 64 * 15 / 255 + 0.02 - 2.5 / 255;
  expect(average(boundary + 0.10)).toBeGreaterThan(0.01);
  expect(average(boundary + 0.22)).toBeLessThan(-0.01);
});

test("accounts for song wraparound and stops in the following pattern", () => {
  const a = newPattern("a", "A", 2);
  const b = newPattern("b", "B", 2);
  a.cells[0][63] = true;
  b.stops[3] = true;
  const result = compileSong(samples, [a, b], ["b", "a"], 255);
  expect(effect(result.bytes, 1, 3)).toEqual([0, 0, 12, 0]);
  expect(result.slices[0].length).toBe(requiredSliceSpan(214, 6, 255, 4) + Math.ceil(playbackRate(214) * 0.02));
});

test("never inserts a cut that would silence a longer note entering a shared pattern", () => {
  const a = newPattern("a", "short", 2);
  const b = newPattern("b", "long", 2);
  const c = newPattern("c", "shared", 2);
  a.cells[0][63] = true;
  b.cells[1][63] = true;
  const voices = [
    { ...samples[0], pcm: new Int8Array(1000).fill(64) },
    { ...samples[1], pcm: new Int8Array(5000).fill(-64) },
  ];
  const result = compileSong(voices, [a, b, c], ["a", "c", "b", "c"], 255);
  expect(effect(result.bytes, 2, 1)).toEqual([0, 0, 0, 0]);
  expect(effect(result.bytes, 2, 5)).toEqual([0, 0, 12, 0]);
  expect(result.sliceOffsets[1]).toBeGreaterThanOrEqual(requiredSliceSpan(214, 6, 255, 6));
});

test("size estimation and preparation cover all patterns and reject invalid orders", () => {
  const source = { length: 18000, sampleRate: playbackRate(214), duration: 18000 / playbackRate(214),
    numberOfChannels: 1, getChannelData: () => new Float32Array(18000).fill(0.5) } as AudioBuffer;
  const imported: ImportedSample[] = [{ id: "a", name: "a", period: 214, source }];
  const a = newPattern("a", "A", 1);
  const b = newPattern("b", "B", 1);
  a.cells[0][63] = true;
  b.stops[3] = true;
  const patterns = [a, b];
  const prepared = prepareSongSamples(imported, patterns, ["a", "b"], 255);
  expect(measureSong(imported, patterns, ["a", "b"], 255)).toBe(compileSong(prepared, patterns, ["a", "b"], 255).bytes.length);
  expect(() => compileSong(prepared, patterns, ["a", "missing"], 255)).toThrow("valid pattern");
});

test("fine-tuned samples produce matching size estimates and render at the adjusted pitch", async () => {
  const rate = 48000;
  const data = Float32Array.from({ length: rate }, (_, i) => 0.6 * Math.sin(2 * Math.PI * 440 * i / rate));
  const source = { length: data.length, sampleRate: rate, duration: 1,
    numberOfChannels: 1, getChannelData: () => data } as AudioBuffer;
  const pattern = newPattern("a", "A", 1);
  pattern.cells[0][0] = true;
  pattern.stops[32] = true;
  const run = async (fineTune: number) => {
    const imported = [{ id: "a", name: "tone", period: 214, fineTune, source }];
    const prepared = prepareSongSamples(imported, [pattern], ["a"], 125);
    const mod = compileSong(prepared, [pattern], ["a"], 125);
    expect(measureSong(imported, [pattern], ["a"], 125)).toBe(mod.bytes.length);
    const { channelData } = await decode(mod.bytes, { sampleRate: 44100, channels: 1, duration: 0.45, interpolation: 1 });
    const pcm = channelData[0];
    let crossings = 0;
    for (let i = 4410; i < 13230; i++) if (pcm[i] <= 0 && pcm[i + 1] > 0) crossings++;
    return { length: prepared[0].pcm.length, crossings };
  };
  const normal = await run(0);
  const high = await run(1200);
  const low = await run(-1200);
  expect(high.length / normal.length).toBeCloseTo(0.5, 3);
  expect(low.length / normal.length).toBeCloseTo(2, 3);
  expect(high.crossings / normal.crossings).toBeCloseTo(2, 1);
  expect(low.crossings / normal.crossings).toBeCloseTo(0.5, 1);
});

test("fine-tuned sample lengths respect stops and the packed bank limit", () => {
  const rate = 48000;
  const data = new Float32Array(rate * 4).fill(0.5);
  const source = { length: data.length, sampleRate: rate, duration: 4,
    numberOfChannels: 1, getChannelData: () => data } as AudioBuffer;
  const imported = [{ id: "a", name: "long", period: 214, fineTune: -1200, source }];
  const pattern = newPattern("a", "A", 1);
  pattern.cells[0][0] = true;
  expect(() => measureSong(imported, [pattern], ["a"], 125)).toThrow("bank limit");
  pattern.stops[2] = true;
  const prepared = prepareSongSamples(imported, [pattern], ["a"], 125);
  expect(prepared[0].pcm.length).toBeLessThan(5000);
  expect(measureSong(imported, [pattern], ["a"], 125)).toBe(compileSong(prepared, [pattern], ["a"], 125).bytes.length);
});

test("exports unreferenced patterns and prepares their samples without changing song order", async () => {
  const a = newPattern("a", "in song", 2);
  const b = newPattern("b", "not in song", 2);
  a.cells[0][0] = true;
  b.cells[1][10] = true;
  const result = compileSong(samples, [a, b], ["a"], 255);
  const metadata = await info(result.bytes);
  expect(metadata.patterns).toBe(2);
  expect(metadata.orders).toBe(1);
  expect(result.bytes[950]).toBe(1);
  expect(result.bytes[952]).toBe(1);
  expect(effect(result.bytes, 0, 10)[2] & 15).toBe(9);
  expect(effect(result.bytes, 1, 0)[2] & 15).toBe(0);
  expect(result.slices[1].length).toBeGreaterThanOrEqual(samples[1].pcm.length);
  const fullOrder = compileSong(samples, [a, b], Array(128).fill("a"), 255);
  expect(fullOrder.bytes[950]).toBe(128);
  expect((await info(fullOrder.bytes)).patterns).toBe(2);
});

test("supports the ProTracker 2 limit of 100 patterns and rejects a 101st", async () => {
  const patterns = Array.from({ length: 100 }, (_, index) => newPattern(String(index), `Pattern ${index}`, 1));
  patterns[0].cells[0][0] = true;
  const voice = [{ ...samples[0], pcm: new Int8Array(8).fill(64) }];
  const mod = compileSong(voice, patterns, ["0"], 125);
  expect((await info(mod.bytes)).patterns).toBe(100);
  expect(() => compileSong(voice, [...patterns, newPattern("100", "extra", 1)], ["0"], 125)).toThrow("100 distinct patterns");
});

test("encodes each cell's pitch and retains enough sample for the fastest cross-pattern trigger", async () => {
  const a = newPattern("a", "A", 2);
  const b = newPattern("b", "B", 2);
  a.cells[0][63] = true;
  a.pitches![0][63] = 7;
  b.stops[3] = true;
  b.cells[1][10] = true;
  b.pitches![1][10] = -12;
  const result = compileSong(samples, [a, b], ["a", "b"], 255);
  const decodePeriod = (bytes: number[]) => ((bytes[0] & 15) << 8) | bytes[1];
  expect(decodePeriod(effect(result.bytes, 0, 63))).toBe(143);
  expect(decodePeriod(effect(result.bytes, 1, 10))).toBe(428);
  expect(result.slices[0].length).toBe(requiredSliceSpan(143, 6, 255, 4) + Math.ceil(playbackRate(143) * 0.02));
  expect((await info(result.bytes)).patterns).toBe(2);
});

test("blocks invalid notes even when overridden or in unreferenced patterns", () => {
  const a = newPattern("a", "A", 2);
  const b = newPattern("b", "B", 2);
  a.cells[0][0] = true;
  b.cells[0][4] = b.cells[1][4] = true;
  b.pitches![1][4] = 12;
  expect(() => compileSong(samples, [a, b], ["a"], 125)).toThrow(/right-click a red cell/);
});

test("libopenmpt renders the requested pitch shift and stops the pitched note", async () => {
  const pattern = newPattern("a", "A", 1);
  pattern.cells[0][0] = pattern.cells[0][4] = true;
  pattern.pitches![0][4] = 7;
  pattern.stops[2] = pattern.stops[6] = true;
  const voice: Sample[] = [{ id: "a", name: "tone", period: 214,
    pcm: Int8Array.from({ length: 12000 }, (_, i) => Math.round(80 * Math.sin(i * 2 * Math.PI / 64))) }];
  const result = compileSong(voice, [pattern], ["a"], 125);
  const { channelData } = await decode(result.bytes, { sampleRate: 44100, channels: 1, duration: 0.9, interpolation: 1 });
  const data = channelData[0];
  const crossings = (start: number) => {
    let count = 0;
    for (let i = Math.floor(start * 44100); i < Math.floor((start + 0.08) * 44100); i++) {
      if (data[i] <= 0 && data[i + 1] > 0) count++;
    }
    return count;
  };
  expect(crossings(0.54) / crossings(0.06)).toBeCloseTo(214 / 143, 1);
  expect(Math.abs(data[Math.floor(0.85 * 44100)])).toBeLessThan(0.005);
});

test("combines sample and cell offsets for MOD notes, cross-pattern trimming and range validation", () => {
  const a = newPattern("a", "A", 2);
  const b = newPattern("b", "B", 2);
  a.cells[0][63] = true;
  a.pitches![0][63] = 3;
  b.stops[3] = true;
  b.cells[1][10] = true;
  const voices: Sample[] = [{ ...samples[0], playbackOffset: 4 }, samples[1]];
  const result = compileSong(voices, [a, b], ["a", "b"], 255);
  const note = effect(result.bytes, 0, 63);
  expect(((note[0] & 15) << 8) | note[1]).toBe(143);
  expect(result.slices[0].length).toBe(requiredSliceSpan(143, 6, 255, 4) + Math.ceil(playbackRate(143) * 0.02));
  const source = { length: 18000, sampleRate: playbackRate(214), duration: 18000 / playbackRate(214),
    numberOfChannels: 1, getChannelData: () => new Float32Array(18000).fill(0.5) } as AudioBuffer;
  const imported = [{ id: "a", name: "a", period: 214, playbackOffset: 4, source }];
  const one = newPattern("one", "One", 1);
  one.cells[0][0] = true;
  one.pitches![0][0] = 3;
  one.stops[4] = true;
  const prepared = prepareSongSamples(imported, [one], ["one"], 255);
  expect(prepared[0].playbackOffset).toBe(4);
  const encoded = effect(compileSong(prepared, [one], ["one"], 255).bytes, 0, 0);
  expect(((encoded[0] & 15) << 8) | encoded[1]).toBe(143);
  voices[0].playbackOffset = 12;
  expect(() => compileSong(voices, [a, b], ["a", "b"], 255)).toThrow("outside the ProTracker range");
});

test("rejects an out-of-range sample offset even without triggers for that sample", () => {
  const pattern = newPattern("a", "A", 2);
  pattern.cells[0][0] = true;
  expect(() => compileSong([samples[0], { ...samples[1], playbackOffset: 12 }], [pattern], ["a"], 125))
    .toThrow("outside the ProTracker range");
});

test("libopenmpt renders sample-wide and per-cell offsets together", async () => {
  const pattern = newPattern("a", "A", 1);
  pattern.cells[0][0] = pattern.cells[0][4] = true;
  pattern.pitches![0][4] = 7;
  pattern.stops[2] = pattern.stops[6] = true;
  const pcm = Int8Array.from({ length: 12000 }, (_, i) => Math.round(80 * Math.sin(i * 2 * Math.PI / 64)));
  const result = compileSong([{ id: "a", name: "tone", period: 214, playbackOffset: 4, pcm }], [pattern], ["a"], 125);
  const { channelData } = await decode(result.bytes, { sampleRate: 44100, channels: 1, duration: 0.9, interpolation: 1 });
  const data = channelData[0];
  const crossings = (start: number) => {
    let count = 0;
    for (let i = Math.floor(start * 44100); i < Math.floor((start + 0.08) * 44100); i++) {
      if (data[i] <= 0 && data[i + 1] > 0) count++;
    }
    return count;
  };
  expect(crossings(0.54) / crossings(0.06)).toBeCloseTo(170 / 113, 1);
});
