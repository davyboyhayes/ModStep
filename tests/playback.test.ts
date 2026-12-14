import { expect, test } from "vitest";
import decode, { info } from "@audio/decode-mod";
import { compileSequence, resolveSequence, rowStartSeconds } from "../src/sequence";
import { quantizeAudio } from "../src/audio";
import { compileMod, requiredSliceSpan, type ModCell } from "../src/mod";
import { playbackRate } from "../src/audio";
import type { Sample } from "../src/view";

test("explicit stops shorten samples, emit C00 and play correctly in libopenmpt", async () => {
  const samples: Sample[] = [{ id: "a", name: "long", period: 214, pcm: new Int8Array(30000).fill(64) }];
  const cells = [Array<boolean>(64).fill(false)];
  const stops = Array<boolean>(64).fill(false);
  cells[0][0] = cells[0][4] = true;
  stops[1] = stops[5] = true;
  const without = compileSequence(samples, cells, 125);
  const mod = compileSequence(samples, cells, 125, undefined, stops);
  expect(mod.triggers.map(t => t.gateRows)).toEqual([1, 1]);
  expect(mod.slices[0].length).toBe(requiredSliceSpan(214, 6, 125, 1) + Math.ceil(playbackRate(214) * 0.02));
  expect(mod.bytes.length).toBeLessThan(without.bytes.length);
  expect(Array.from(mod.bytes.slice(1084 + 16, 1084 + 20))).toEqual([0, 0, 12, 0]);
  expect(mod.triggers[0].gateRows).toBe(1);
  const { channelData } = await decode(mod.bytes, { sampleRate: 44100, channels: 1, duration: 0.7, interpolation: 1 });
  expect(channelData[0][Math.floor(0.06 * 44100)]).toBeGreaterThan(0.01);
  expect(Math.abs(channelData[0][Math.floor(0.20 * 44100)])).toBeLessThan(0.005);
  expect(channelData[0][Math.floor(0.54 * 44100)]).toBeGreaterThan(0.01);
});

test("sample triggers override stop cells and stops work across the loop boundary", () => {
  const samples: Sample[] = [{ id: "a", name: "long", period: 214, pcm: new Int8Array(30000).fill(64) }];
  const cells = [Array<boolean>(64).fill(false)];
  const stops = Array<boolean>(64).fill(false);
  cells[0][63] = cells[0][2] = true;
  stops[0] = stops[2] = stops[3] = true;
  const mod = compileSequence(samples, cells, 200, undefined, stops);
  expect(mod.triggers.map(t => [t.row, t.gateRows])).toEqual([[2, 1], [63, 1]]);
  expect(Array.from(mod.bytes.slice(1084, 1088))).toEqual([0, 0, 12, 0]);
  expect(mod.bytes[1084 + 2 * 16 + 2] & 15).toBe(0);
  expect(Array.from(mod.bytes.slice(1084 + 3 * 16, 1084 + 3 * 16 + 4))).toEqual([0, 0, 12, 0]);
  expect(Array.from(mod.bytes.slice(1088, 1092))).toEqual([0, 0, 15, 200]);
});

test("plays a 0.352-second sample across four positions at 163 BPM without slice bleed", async () => {
  const samples: Sample[] = [
    { id: "a", name: "four positions", period: 214, pcm: new Int8Array(Math.round(0.351917 * playbackRate(214))).fill(64) },
    { id: "b", name: "next slice", period: 214, pcm: new Int8Array(100).fill(-64) },
  ];
  const cells = samples.map(() => Array<boolean>(64).fill(false));
  cells[0][0] = true;
  const mod = compileSequence(samples, cells, 163);
  const audio = await decode(mod.bytes, { sampleRate: 44100, channels: 1, duration: 0.55, interpolation: 1 });
  const data = audio.channelData[0];
  const mean = (seconds: number) => {
    const start = Math.floor(seconds * 44100);
    return data.slice(start, start + 441).reduce((a: number, b: number) => a + b, 0) / 441;
  };
  expect(mean(0.30)).toBeGreaterThan(0.01);
  expect(Math.abs(mean(0.42))).toBeLessThan(0.005);
});

test("the next trigger replaces a longer sample on the single channel", async () => {
  const samples: Sample[] = [
    { id: "a", name: "long", period: 214, pcm: new Int8Array(6000).fill(64) },
    { id: "b", name: "next", period: 214, pcm: new Int8Array(6000).fill(-64) },
  ];
  const cells = samples.map(() => Array<boolean>(64).fill(false));
  cells[0][0] = true;
  cells[1][1] = true;
  const mod = compileSequence(samples, cells, 163);
  expect(mod.triggers[0].gateRows).toBe(1);
  const { channelData } = await decode(mod.bytes, { sampleRate: 44100, channels: 1, duration: 0.4, interpolation: 1 });
  expect(channelData[0][Math.floor(0.05 * 44100)]).toBeGreaterThan(0.01);
  expect(channelData[0][Math.floor(0.18 * 44100)]).toBeLessThan(-0.01);
});

test("trims only beyond each sample's longest trigger, including across the loop", () => {
  const samples: Sample[] = [
    { id: "a", name: "long", period: 214, pcm: new Int8Array(30000).fill(64) },
    { id: "b", name: "other", period: 428, pcm: new Int8Array(30000).fill(-64) },
    { id: "c", name: "unselected", period: 214, pcm: new Int8Array(30000).fill(20) },
  ];
  const cells = samples.map(() => Array<boolean>(64).fill(false));
  cells[0][0] = cells[0][10] = cells[0][63] = true;
  cells[1][1] = cells[1][14] = true;
  cells[2][0] = true;
  const fast = compileSequence(samples, cells, 200);
  expect(fast.triggers.filter(t => t.slice === 0).map(t => t.gateRows)).toEqual([1, 4, 1]);
  expect(fast.slices[0].length).toBe(requiredSliceSpan(214, 6, 200, 4) + Math.ceil(playbackRate(214) * 0.02));
  expect(fast.slices[2].length).toBe(1);
  expect(fast.slices[0].length).toBeLessThan(samples[0].pcm.length);
  expect(fast.slices[0].every(value => value === 64)).toBe(true);
  expect(fast.bytes.length).toBeLessThan(compileSequence(samples, cells, 100).bytes.length);
  expect(samples[0].pcm.length).toBe(30000);
});

test.each([60, 125, 200, 255])("trimmed MOD matches independent playback of untrimmed audio at %i BPM", async tempo => {
  const samples: Sample[] = [
    { id: "a", name: "long", period: 214, pcm: Int8Array.from({ length: 12000 }, (_, i) => Math.round(80 * Math.sin(i / 11))) },
    { id: "b", name: "other", period: 428, pcm: Int8Array.from({ length: 3000 }, (_, i) => Math.round(50 * Math.cos(i / 9))) },
  ];
  const cells = samples.map(() => Array<boolean>(64).fill(false));
  cells[0][0] = cells[0][4] = true;
  cells[1][1] = cells[1][7] = true;
  const trimmed = compileSequence(samples, cells, tempo);
  const channel: ModCell[] = Array(64).fill(null);
  for (const { row, slice, gateRows } of trimmed.triggers) {
    channel[row] = { slice, period: samples[slice].period };
    const next = (row + gateRows) % 64;
    if (!trimmed.resolved[next]) channel[next] = { cut: true };
  }
  const reference = compileMod({
    slices: samples.map((sample, i) => {
      const length = Math.max(sample.pcm.length, ...trimmed.triggers.filter(t => t.slice === i)
        .map(t => requiredSliceSpan(sample.period, 6, tempo, t.gateRows)));
      const pcm = new Int8Array(length);
      pcm.set(sample.pcm);
      return pcm;
    }),
    channels: [channel, ...Array.from({ length: 3 }, () => Array<ModCell>(64).fill(null))],
    bpm: tempo,
  });
  const opts = { sampleRate: 44100, channels: 1 as const, duration: rowStartSeconds(8, tempo), interpolation: 1 as const };
  const [a, b] = await Promise.all([decode(trimmed.bytes, opts), decode(reference.bytes, opts)]);
  const delta = a.channelData[0].map((sample, index) => Math.abs(sample - b.channelData[0][index]));
  expect(Math.max(...delta)).toBe(0);
  if (tempo === 200) expect(trimmed.bytes.length).toBeLessThan(reference.bytes.length);
});

test("a sample can continue across the pattern boundary before its cut", () => {
  const samples: Sample[] = [{ id: "a", name: "long", period: 214, pcm: new Int8Array(5833).fill(64) }];
  const cells = [Array<boolean>(64).fill(false)];
  cells[0][63] = true;
  const mod = compileSequence(samples, cells, 163);
  expect(mod.triggers[0].gateRows).toBe(4);
  expect(mod.bytes[1084 + 3 * 16 + 2]).toBe(12);
  expect(Array.from(mod.bytes.slice(1084, 1088))).toEqual([0, 0, 15, 163]);
});

test("libopenmpt plays the intended slices, row cuts, and first-slice retrigger", async () => {
  const samples: Sample[] = [
    { id: "a", name: "positive", period: 214, pcm: new Int8Array(1500).fill(64) },
    { id: "b", name: "negative", period: 214, pcm: new Int8Array(1500).fill(-64) },
  ];
  const cells = samples.map(() => Array<boolean>(64).fill(false));
  cells[0][0] = true;
  cells[1][2] = true;
  cells[0][4] = true;
  const mod = compileSequence(samples, cells, 125);
  const metadata = await info(mod.bytes);
  expect(metadata.channels).toBe(4);
  expect(metadata.patterns).toBe(1);
  const audio = await decode(mod.bytes, { sampleRate: 44100, channels: 1, duration: 1, interpolation: 1 });
  const data = audio.channelData[0];
  const average = (seconds: number) => {
    const start = Math.floor(seconds * 44100);
    return data.slice(start, start + 441).reduce((a: number, b: number) => a + b, 0) / 441;
  };
  expect(average(0.06)).toBeGreaterThan(0.01);
  expect(Math.abs(average(0.18))).toBeLessThan(0.005);
  expect(average(0.30)).toBeLessThan(-0.01);
  expect(Math.abs(average(0.42))).toBeLessThan(0.005);
  expect(average(0.54)).toBeGreaterThan(0.01);
  expect(Math.abs(average(0.66))).toBeLessThan(0.005);
});

test.each([60, 200])("libopenmpt respects position timing at %i BPM", async (bpm) => {
  const samples: Sample[] = [{ id: "a", name: "test", period: 214, pcm: new Int8Array(5000).fill(64) }];
  const cells = samples.map(() => Array<boolean>(64).fill(false));
  cells[0][10] = true;
  const mod = compileSequence(samples, cells, bpm);
  const expected = rowStartSeconds(10, bpm);
  const { channelData } = await decode(mod.bytes, { sampleRate: 44100, channels: 1, duration: expected + 0.2, interpolation: 1 });
  const data = channelData[0];
  const onset = data.findIndex((value: number) => Math.abs(value) > 0.001) / 44100;
  expect(Math.abs(onset - expected)).toBeLessThan(0.003);
  const average = (seconds: number) => {
    const start = Math.floor(seconds * 44100);
    return data.slice(start, start + 441).reduce((a: number, b: number) => a + b, 0) / 441;
  };
  expect(Math.abs(average(expected - 0.04))).toBeLessThan(0.005);
  expect(average(expected + 0.04)).toBeGreaterThan(0.01);
});

test("inserts a wraparound cut and uses another channel for tempo", () => {
  const samples: Sample[] = [{ id: "a", name: "test", period: 214, pcm: new Int8Array(8).fill(10) }];
  const cells = samples.map(() => Array<boolean>(64).fill(false));
  cells[0][63] = true;
  let bytes = compileSequence(samples, cells, 125).bytes;
  expect(Array.from(bytes.slice(1084, 1088))).toEqual([0, 0, 12, 0]);
  cells[0][0] = true;
  bytes = compileSequence(samples, cells, 125).bytes;
  expect(bytes[1086] & 15).toBe(0);
  bytes = compileSequence(samples, cells, 150).bytes;
  expect(Array.from(bytes.slice(1088, 1092))).toEqual([0, 0, 15, 150]);
});

test("earliest imported selected sample wins for preview and the only note channel", async () => {
  const samples: Sample[] = [
    { id: "a", name: "first", period: 214, pcm: new Int8Array(1200).fill(64) },
    { id: "b", name: "second", period: 214, pcm: new Int8Array(1200).fill(-64) },
  ];
  const cells = samples.map(() => Array<boolean>(64).fill(false));
  cells[1][0] = true;
  cells[0][0] = true;
  cells[1][2] = true;
  expect(resolveSequence(samples, cells).slice(0, 3)).toEqual(["a", null, "b"]);
  const compiled = compileSequence(samples, cells, 125);
  expect(compiled.resolved.slice(0, 3)).toEqual(["a", null, "b"]);
  for (let row = 0; row < 64; row++) {
    expect(Array.from(compiled.bytes.slice(1084 + row * 16 + 4, 1084 + row * 16 + 16))).toEqual(Array(12).fill(0));
  }
  const audio = await decode(compiled.bytes, { sampleRate: 44100, channels: 1, duration: 0.4, interpolation: 1 });
  expect(audio.channelData[0][Math.floor(0.06 * 44100)]).toBeGreaterThan(0.01);
  expect(audio.channelData[0][Math.floor(0.30 * 44100)]).toBeLessThan(-0.01);
  cells[0][0] = false;
  expect(resolveSequence(samples, cells)[0]).toBe("b");
});

test("different sample notes retain pitch and use their own aligned 9xx offsets", async () => {
  const waveform = Float32Array.from({ length: 4800 }, (_, i) => 0.6 * Math.sin(2 * Math.PI * 1000 * i / 48000));
  const source = {
    duration: 0.1, sampleRate: 48000, length: waveform.length, numberOfChannels: 1,
    getChannelData: () => waveform,
  } as AudioBuffer;
  const samples = [428, 113].map((period, i) => ({
    id: String(i), name: `sample ${i}`, period, pcm: quantizeAudio(source, period),
  }));
  const cells = samples.map(() => Array<boolean>(64).fill(false));
  cells[0][0] = true;
  cells[1][2] = true;
  cells[0][4] = true;
  const mod = compileSequence(samples, cells, 125);
  expect(samples[1].pcm.length).toBeGreaterThan(samples[0].pcm.length * 3);
  for (const [row, slice] of [[0, 0], [2, 1], [4, 0]]) {
    const pos = 1084 + row * 16;
    expect(((mod.bytes[pos] & 15) << 8) | mod.bytes[pos + 1]).toBe(samples[slice].period);
    expect(mod.bytes[pos + 2] & 15).toBe(slice === 0 ? 0 : 9);
    expect(mod.bytes[pos + 3] * 256).toBe(mod.sliceOffsets[slice]);
  }
  const { channelData } = await decode(mod.bytes, { sampleRate: 44100, channels: 1, duration: 0.55, interpolation: 2 });
  for (const start of [0.01, 0.25, 0.49]) {
    const segment = channelData[0].slice(Math.floor(start * 44100), Math.floor((start + 0.06) * 44100));
    let crossings = 0;
    for (let i = 1; i < segment.length; i++) if (segment[i - 1] <= 0 && segment[i] > 0) crossings++;
    expect(crossings / 0.06).toBeGreaterThan(970);
    expect(crossings / 0.06).toBeLessThan(1030);
  }
  expect(Math.max(...channelData[0].slice(6500, 9500).map(Math.abs))).toBeLessThan(0.005);
});

test.each([428, 214, 113])("note period %i preserves input pitch in the exported MOD", async (period) => {
  const waveform = Float32Array.from({ length: 4800 }, (_, i) => 0.6 * Math.sin(2 * Math.PI * 1000 * i / 48000));
  const source = {
    duration: 0.1, sampleRate: 48000, length: waveform.length, numberOfChannels: 1,
    getChannelData: () => waveform,
  } as AudioBuffer;
  const samples: Sample[] = [{ id: "a", name: "tone", period, pcm: quantizeAudio(source, period) }];
  const cells = [Array<boolean>(64).fill(false)];
  cells[0][0] = true;
  const mod = compileSequence(samples, cells, 125);
  expect(((mod.bytes[1084] & 15) << 8) | mod.bytes[1085]).toBe(period);
  const audio = await decode(mod.bytes, { sampleRate: 44100, channels: 1, duration: 0.15, interpolation: 2 });
  const segment = audio.channelData[0].slice(441, 3969);
  let crossings = 0;
  for (let i = 1; i < segment.length; i++) if (segment[i - 1] <= 0 && segment[i] > 0) crossings++;
  expect(crossings / (segment.length / 44100)).toBeGreaterThan(980);
  expect(crossings / (segment.length / 44100)).toBeLessThan(1020);
});

test.each([428, 214, 113])("period %i keeps the next packed slice beyond a row-boundary cut", async (period) => {
  const samples: Sample[] = [
    { id: "a", name: "short", period, pcm: new Int8Array(8).fill(64) },
    { id: "b", name: "next", period, pcm: new Int8Array(8).fill(-64) },
  ];
  const cells = samples.map(() => Array<boolean>(64).fill(false));
  cells[0][0] = true;
  cells[1][2] = true;
  const mod = compileSequence(samples, cells, 125);
  expect(mod.sliceOffsets[1] % 256).toBe(0);
  expect(mod.sliceOffsets[1] - mod.sliceOffsets[0]).toBeGreaterThanOrEqual(requiredSliceSpan(period, 6, 125));
  const audio = await decode(mod.bytes, { sampleRate: 44100, channels: 1, duration: 0.23 });
  const gap = audio.channelData[0].slice(4410, 9702);
  expect(Math.max(...gap.map(Math.abs))).toBeLessThan(0.005);
});
