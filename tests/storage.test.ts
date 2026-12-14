import { expect, test, vi } from "vitest";
import { compressGridFile, readGridFile } from "../src/grid-file";
import { deserializeGrid, serializeGrid, type SavedGrid } from "../src/storage";
import { newPattern } from "../src/song";

function buffer(channels: Float32Array[], sampleRate = 48000): AudioBuffer {
  return {
    length: channels[0].length,
    numberOfChannels: channels.length,
    sampleRate,
    duration: channels[0].length / sampleRate,
    getChannelData: (index: number) => channels[index],
    copyToChannel: (values: Float32Array, index: number) => channels[index].set(values),
  } as AudioBuffer;
}

const createBuffer = (channels: number, length: number, sampleRate: number) =>
  buffer(Array.from({ length: channels }, () => new Float32Array(length)), sampleRate);

test("grid files restore original audio, sample notes, priority, tempo, and all cells", () => {
  const cells = [Array<boolean>(64).fill(false), Array<boolean>(64).fill(false)];
  cells[0][0] = cells[0][63] = cells[1][0] = true;
  const grid: SavedGrid = {
    name: 'Café "Jam" 🎵',
    tempo: 163,
    cells,
    stops: Array.from({ length: 64 }, (_, i) => i === 1 || i === 63),
    samples: [
      { id: "one", name: "bass 🎵", period: 428, source: buffer([Float32Array.of(0.25, -0.75), Float32Array.of(0.5, 1)]) },
      { id: "two", name: "cymbal", period: 113, source: buffer([Float32Array.of(-0.2, 0.3)]) },
    ],
  };
  const contents = serializeGrid(grid);
  expect(JSON.parse(contents).version).toBe(3);
  const restored = deserializeGrid(contents, createBuffer);
  expect(restored.name).toBe(grid.name);
  expect(restored.tempo).toBe(163);
  expect(restored.cells).toEqual(cells);
  expect(restored.stops).toEqual(grid.stops);
  expect(restored.samples.map(({ id, name, period }) => ({ id, name, period }))).toEqual([
    { id: "one", name: "bass 🎵", period: 428 },
    { id: "two", name: "cymbal", period: 113 },
  ]);
  expect(restored.samples[0].source.numberOfChannels).toBe(2);
  expect(restored.samples[0].source.getChannelData(1)).toEqual(grid.samples[0].source.getChannelData(1));
  expect(restored.samples[1].source.getChannelData(0)).toEqual(grid.samples[1].source.getChannelData(0));
});

test("does not serialize invalid grids", () => {
  const grid: SavedGrid = { name: "ModStep", tempo: 125, cells: [], stops: Array(64).fill(false), samples: [] };
  expect(() => serializeGrid({ ...grid, tempo: 0 })).toThrow("Tempo");
  expect(() => serializeGrid({ ...grid, cells: [Array(64).fill(false)] })).toThrow("64 positions");
});

test("persists offsets in single-pattern grids and rejects invalid values", () => {
  const grid: SavedGrid = { name: "Grid", tempo: 125, cells: [Array(64).fill(false)], stops: Array(64).fill(false),
    samples: [{ id: "x", name: "x", period: 214, playbackOffset: 7, source: buffer([Float32Array.of(0.25)]) }] };
  const raw = serializeGrid(grid);
  expect(JSON.parse(raw).version).toBe(7);
  expect(deserializeGrid(raw, createBuffer).samples[0].playbackOffset).toBe(7);
  grid.samples[0].playbackOffset = -13;
  expect(() => serializeGrid(grid)).toThrow("Playback offsets");
});

test("rejects malformed or incomplete grid files", () => {
  const raw = JSON.stringify({ version: 1, tempo: 125, cells: [Array(64).fill(false)],
    samples: [{ id: "x", name: "x", period: 214, length: 10, sampleRate: 44100, channels: [btoa("short")] }] });
  expect(() => deserializeGrid(raw, createBuffer)).toThrow("incomplete");
  expect(() => deserializeGrid('{"version":4}', createBuffer)).toThrow("unsupported");
});

test("recovers version 1 browser saves without changing their audio", () => {
  const audio = Float32Array.of(0.25, -0.75);
  const bytes = new Uint8Array(audio.buffer);
  const raw = JSON.stringify({ version: 1, tempo: 167, cells: [Array(64).fill(true)],
    samples: [{ id: "a", name: "old", period: 214, length: 2, sampleRate: 48000,
      channels: [btoa(String.fromCharCode(...bytes))] }] });
  const recovered = deserializeGrid(raw, createBuffer);
  expect(recovered.name).toBe("ModStep");
  expect(recovered.stops).toEqual(Array(64).fill(false));
  expect(recovered.tempo).toBe(167);
  expect(recovered.cells[0][63]).toBe(true);
  expect(recovered.samples[0].source.getChannelData(0)).toEqual(audio);
});

test("compresses and restores stereo audio and grid data without loss", async () => {
  const left = Float32Array.from({ length: 4800 }, (_, i) => Math.sin(i / 20) / 2);
  const right = Float32Array.from({ length: 4800 }, (_, i) => Math.cos(i / 20) / 2);
  const cells = [Array<boolean>(64).fill(false)];
  cells[0][0] = cells[0][63] = true;
  const grid: SavedGrid = {
    name: "Stereo grid",
    stops: Array.from({ length: 64 }, (_, i) => i === 3),
    samples: [{ id: "one", name: "stereo 🎵", period: 113, source: buffer([left, right]) }],
    cells, tempo: 167,
  };
  const raw = serializeGrid(grid);
  const file = await compressGridFile(raw);
  expect(file.size).toBeLessThan(new Blob([raw]).size);
  expect(Array.from(new Uint8Array(await file.slice(0, 2).arrayBuffer()))).toEqual([0x1f, 0x8b]);
  const decoded = await readGridFile(file);
  expect(decoded).toBe(raw);
  const restored = deserializeGrid(decoded, createBuffer);
  expect(restored.samples[0].source.getChannelData(0)).toEqual(left);
  expect(restored.samples[0].source.getChannelData(1)).toEqual(right);
  expect(restored.cells).toEqual(cells);
  expect(restored.tempo).toBe(167);
  expect(restored.name).toBe("Stereo grid");
  expect(restored.stops).toEqual(grid.stops);
});

test("opens old uncompressed grid files and rejects damaged compressed files", async () => {
  const raw = serializeGrid({ name: "ModStep", samples: [], cells: [], stops: Array(64).fill(false), tempo: 125 });
  expect(await readGridFile(new Blob([raw]))).toBe(raw);
  await expect(readGridFile(new Blob([new Uint8Array([0x1f, 0x8b, 0x00])]))).rejects.toThrow();
});

test("loads unnamed version 2 grids and rejects explicitly invalid names", () => {
  const grid = { version: 2, tempo: 125, cells: [], samples: [] };
  expect(deserializeGrid(JSON.stringify(grid), createBuffer).name).toBe("ModStep");
  expect(deserializeGrid(JSON.stringify(grid), createBuffer).stops).toEqual(Array(64).fill(false));
  expect(() => deserializeGrid(JSON.stringify({ ...grid, name: null }), createBuffer)).toThrow("invalid");
  expect(() => deserializeGrid(JSON.stringify({ ...grid, version: 3 }), createBuffer)).toThrow("invalid");
  expect(() => deserializeGrid(JSON.stringify({ ...grid, version: 3, stops: Array(64).fill(0) }), createBuffer)).toThrow("invalid");
});

test("reports when browser compression support is unavailable", async () => {
  const file = await compressGridFile("{}");
  try {
    vi.stubGlobal("CompressionStream", undefined);
    await expect(compressGridFile("{}")).rejects.toThrow("cannot compress");
    vi.stubGlobal("DecompressionStream", undefined);
    await expect(readGridFile(file)).rejects.toThrow("cannot open compressed");
    expect(await readGridFile(new Blob(["{}"]))).toBe("{}");
  } finally {
    vi.unstubAllGlobals();
  }
});

test("round-trips named patterns, repeated order, selected pattern and song start", () => {
  const a = newPattern("a", "Break", 1);
  const b = newPattern("b", "Fill 🎵", 1);
  a.cells[0][63] = true;
  b.cells[0][3] = true;
  a.pitches![0][63] = -12;
  b.pitches![0][3] = 12;
  b.stops[4] = true;
  const grid: SavedGrid = { name: "Song", tempo: 200, samples: [
    { id: "sample", name: "sample", period: 214, playbackOffset: -3, fineTune: -175, source: buffer([Float32Array.of(0.25, -0.5)]) },
  ], cells: b.cells, stops: b.stops, patterns: [a, b], order: ["a", "b", "a"], selectedPattern: "b", songStart: 2 };
  const serialized = serializeGrid(grid);
  expect(JSON.parse(serialized).version).toBe(7);
  const restored = deserializeGrid(serialized, createBuffer);
  expect(restored.patterns).toEqual(grid.patterns);
  expect(restored.order).toEqual(["a", "b", "a"]);
  expect(restored.selectedPattern).toBe("b");
  expect(restored.songStart).toBe(2);
  expect(restored.cells).toBe(restored.patterns![1].cells);
  expect(restored.stops).toBe(restored.patterns![1].stops);
  expect(restored.samples[0].playbackOffset).toBe(-3);
  expect(restored.samples[0].fineTune).toBe(-175);
  const version6 = JSON.parse(serialized);
  version6.version = 6;
  delete version6.samples[0].fineTune;
  expect(deserializeGrid(JSON.stringify(version6), createBuffer).samples[0].fineTune).toBe(0);
  expect(deserializeGrid(JSON.stringify(version6), createBuffer).samples[0].playbackOffset).toBe(-3);
  for (const fineTune of [-1201, 1201, 1.5, null, "2", undefined]) {
    const invalid = JSON.parse(serialized);
    invalid.samples[0].fineTune = fineTune;
    expect(() => deserializeGrid(JSON.stringify(invalid), createBuffer)).toThrow("invalid");
  }
  expect(() => serializeGrid({ ...grid, samples: [{ ...grid.samples[0], fineTune: 1201 }] })).toThrow("Fine tuning");
  const version5 = JSON.parse(serialized);
  version5.version = 5;
  delete version5.samples[0].playbackOffset;
  expect(deserializeGrid(JSON.stringify(version5), createBuffer).samples[0].playbackOffset).toBe(0);
  const legacy = JSON.parse(serialized);
  legacy.version = 4;
  for (const pattern of legacy.patterns) delete pattern.pitches;
  const migrated = deserializeGrid(JSON.stringify(legacy), createBuffer);
  expect(migrated.patterns![0].pitches![0]).toEqual(Array(64).fill(0));
  const malformed = JSON.parse(serialized);
  malformed.patterns[0].pitches[0][63] = 13;
  expect(() => deserializeGrid(JSON.stringify(malformed), createBuffer)).toThrow("invalid");
  malformed.patterns[0].pitches[0][63] = 0.5;
  expect(() => deserializeGrid(JSON.stringify(malformed), createBuffer)).toThrow("invalid");
  const badOffset = JSON.parse(serialized);
  badOffset.samples[0].playbackOffset = 13;
  expect(() => deserializeGrid(JSON.stringify(badOffset), createBuffer)).toThrow("invalid");
  delete badOffset.samples[0].playbackOffset;
  expect(() => deserializeGrid(JSON.stringify(badOffset), createBuffer)).toThrow("invalid");
  const data = JSON.parse(serialized);
  data.order = ["missing"];
  expect(() => deserializeGrid(JSON.stringify(data), createBuffer)).toThrow("invalid");
  expect(() => serializeGrid({ ...grid, songStart: 3 })).toThrow("start position");
});
