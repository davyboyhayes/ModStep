import { PROTRACKER_PERIODS } from "./mod";
import { DEFAULT_GRID_NAME } from "./grid-name";
import type { ImportedSample } from "./view";
import type { Pattern } from "./song";
import { validOffset } from "./pitch";
import { validFineTune } from "./audio";

export const GRID_STORAGE_KEY = "modstep.grid.v1";

export interface SavedGrid {
  name: string;
  samples: ImportedSample[];
  cells: boolean[][];
  stops: boolean[];
  tempo: number;
  patterns?: Pattern[];
  order?: string[];
  selectedPattern?: string;
  songStart?: number;
}

function encodeAudio(channel: Float32Array): string {
  const bytes = new Uint8Array(channel.length * 4);
  const view = new DataView(bytes.buffer);
  for (let i = 0; i < channel.length; i++) view.setFloat32(i * 4, channel[i], true);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 32768) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 32768));
  }
  return btoa(binary);
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function validArrangement(patterns: unknown, order: unknown, selected: unknown, sampleCount: number, withPitches = false): patterns is Pattern[] {
  if (!Array.isArray(patterns) || patterns.length < 1 || patterns.length > 100 ||
      !Array.isArray(order) || order.length < 1 || order.length > 128 || typeof selected !== "string") return false;
  const ids = new Set<string>();
  for (const pattern of patterns) {
    if (!record(pattern) || typeof pattern.id !== "string" || !pattern.id || ids.has(pattern.id) ||
        typeof pattern.name !== "string" || !Array.isArray(pattern.cells) || pattern.cells.length !== sampleCount ||
        pattern.cells.some(row => !Array.isArray(row) || row.length !== 64 || row.some(cell => typeof cell !== "boolean")) ||
        (withPitches && (!Array.isArray(pattern.pitches) || pattern.pitches.length !== sampleCount ||
          pattern.pitches.some(row => !Array.isArray(row) || row.length !== 64 ||
            row.some(value => typeof value !== "number" || !validOffset(value))))) ||
        !Array.isArray(pattern.stops) || pattern.stops.length !== 64 ||
        pattern.stops.some(stop => typeof stop !== "boolean")) return false;
    ids.add(pattern.id);
  }
  return ids.has(selected) && order.every(id => typeof id === "string" && ids.has(id));
}

export function serializeGrid(grid: SavedGrid): string {
  if (typeof grid.name !== "string") throw new Error("Grid name must be text.");
  if (!Number.isInteger(grid.tempo) || grid.tempo < 32 || grid.tempo > 255) {
    throw new Error("Tempo must be a whole number between 32 and 255 BPM.");
  }
  if (grid.cells.length !== grid.samples.length || grid.cells.some(row =>
    row.length !== 64 || row.some(cell => typeof cell !== "boolean"))) {
    throw new Error("The sample grid must contain 64 positions for each imported sample.");
  }
  if (!Array.isArray(grid.stops) || grid.stops.length !== 64 || grid.stops.some(stop => typeof stop !== "boolean")) {
    throw new Error("The stop row must contain 64 positions.");
  }
  if (grid.patterns === undefined && grid.order === undefined && grid.selectedPattern === undefined &&
      grid.samples.some(sample => (sample.playbackOffset ?? 0) !== 0 || (sample.fineTune ?? 0) !== 0)) {
    const pattern: Pattern = { id: "pattern-1", name: "Pattern 1", cells: grid.cells, stops: grid.stops };
    return serializeGrid({ ...grid, patterns: [pattern], order: [pattern.id], selectedPattern: pattern.id });
  }
  const samples = grid.samples.map(({ id, name, period, playbackOffset, fineTune, source }) => {
    if (!validOffset(playbackOffset ?? 0)) throw new Error("Playback offsets must be whole numbers from -12 to +12.");
    if (!validFineTune(fineTune ?? 0)) throw new Error("Fine tuning must be a whole number from -1200 to +1200 cents.");
    return {
      id, name, period, playbackOffset: playbackOffset ?? 0, fineTune: fineTune ?? 0, sampleRate: source.sampleRate, length: source.length,
      channels: Array.from({ length: source.numberOfChannels }, (_, i) => encodeAudio(source.getChannelData(i))),
    };
  });
  if (grid.patterns !== undefined || grid.order !== undefined || grid.selectedPattern !== undefined) {
    if (!validArrangement(grid.patterns, grid.order, grid.selectedPattern, grid.samples.length)) {
      throw new Error("The pattern arrangement is invalid.");
    }
    const patterns = grid.patterns!.map(pattern => ({ ...pattern,
      pitches: pattern.pitches ?? pattern.cells.map(() => Array<number>(64).fill(0)) }));
    if (!validArrangement(patterns, grid.order, grid.selectedPattern, grid.samples.length, true)) {
      throw new Error("The pattern pitch adjustments are invalid.");
    }
    if (grid.songStart !== undefined && (!Number.isInteger(grid.songStart) || grid.songStart < 0 || grid.songStart >= grid.order!.length)) {
      throw new Error("The song start position is invalid.");
    }
    const selected = patterns.find(pattern => pattern.id === grid.selectedPattern)!;
    return JSON.stringify({ version: 7, name: grid.name, tempo: grid.tempo, cells: selected.cells,
      stops: selected.stops, patterns, order: grid.order, selectedPattern: grid.selectedPattern,
      songStart: grid.songStart ?? 0, samples });
  }
  return JSON.stringify({ version: 3, name: grid.name, tempo: grid.tempo, cells: grid.cells, stops: grid.stops, samples });
}

export function deserializeGrid(
  raw: string,
  createBuffer: (channels: number, length: number, sampleRate: number) => AudioBuffer =
    (channels, length, sampleRate) => new AudioBuffer({ numberOfChannels: channels, length, sampleRate }),
): SavedGrid {
  const data: unknown = JSON.parse(raw);
  if (!record(data) || (data.version !== 1 && data.version !== 2 && data.version !== 3 && data.version !== 4 && data.version !== 5 && data.version !== 6 && data.version !== 7) ||
      (data.name !== undefined && typeof data.name !== "string") || typeof data.tempo !== "number" ||
      !Number.isInteger(data.tempo) || data.tempo < 32 || data.tempo > 255 ||
      !Array.isArray(data.samples) || !Array.isArray(data.cells) ||
      data.cells.length !== data.samples.length ||
      data.cells.some(row => !Array.isArray(row) || row.length !== 64 ||
        row.some(cell => typeof cell !== "boolean")) ||
      ((data.version === 3 || data.version === 4 || data.version === 5 || data.version === 6 || data.version === 7) && (!Array.isArray(data.stops) || data.stops.length !== 64 ||
        data.stops.some(stop => typeof stop !== "boolean"))) ||
      ((data.version === 4 || data.version === 5 || data.version === 6 || data.version === 7) && (!validArrangement(data.patterns, data.order, data.selectedPattern, data.samples.length, data.version === 5 || data.version === 6 || data.version === 7) ||
        (data.songStart !== undefined && (typeof data.songStart !== "number" || !Number.isInteger(data.songStart) ||
          data.songStart < 0 || data.songStart >= (data.order as unknown[]).length))))) {
    throw new Error("The saved grid is invalid or from an unsupported version.");
  }
  const ids = new Set<string>();
  const samples = data.samples.map((item: unknown): ImportedSample => {
    if (!record(item) || typeof item.id !== "string" || !item.id || ids.has(item.id) ||
        typeof item.name !== "string" || typeof item.period !== "number" ||
        !PROTRACKER_PERIODS.some(period => period === item.period) ||
        ((data.version === 6 || data.version === 7) && (typeof item.playbackOffset !== "number" || !validOffset(item.playbackOffset))) ||
        (data.version === 7 && (typeof item.fineTune !== "number" || !validFineTune(item.fineTune))) ||
        typeof item.sampleRate !== "number" || !Number.isFinite(item.sampleRate) || item.sampleRate <= 0 ||
        typeof item.length !== "number" || !Number.isSafeInteger(item.length) || item.length <= 0 ||
        !Array.isArray(item.channels) || item.channels.length === 0 ||
        item.channels.some(channel => typeof channel !== "string")) {
      throw new Error("A sample in the saved grid is invalid.");
    }
    ids.add(item.id);
    const length = item.length;
    const channels = item.channels.map((channel: string) => {
      const binary = atob(channel);
      if (binary.length !== length * 4) throw new Error("Saved sample audio is incomplete.");
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
      const values = new Float32Array(length);
      if (data.version === 1) {
        values.set(new Float32Array(bytes.buffer));
      } else {
        const view = new DataView(bytes.buffer);
        for (let i = 0; i < length; i++) values[i] = view.getFloat32(i * 4, true);
      }
      if (values.some(value => !Number.isFinite(value))) throw new Error("Saved sample audio is invalid.");
      return values;
    });
    const source = createBuffer(channels.length, length, item.sampleRate);
    channels.forEach((values, i) => source.copyToChannel(values, i));
    return { id: item.id, name: item.name, period: item.period,
      playbackOffset: data.version === 6 || data.version === 7 ? item.playbackOffset as number : 0,
      fineTune: data.version === 7 ? item.fineTune as number : 0, source };
  });
  if (data.version === 4 || data.version === 5 || data.version === 6 || data.version === 7) {
    const patterns = (data.patterns as Pattern[]).map(pattern => ({ ...pattern,
      pitches: data.version === 5 || data.version === 6 || data.version === 7 ? pattern.pitches : pattern.cells.map(() => Array<number>(64).fill(0)) }));
    const selected = patterns.find(pattern => pattern.id === data.selectedPattern)!;
    return { name: data.name ?? DEFAULT_GRID_NAME, samples, cells: selected.cells, stops: selected.stops,
      tempo: data.tempo, patterns, order: data.order as string[], selectedPattern: data.selectedPattern as string,
      songStart: (data.songStart as number | undefined) ?? 0 };
  }
  return { name: data.name ?? DEFAULT_GRID_NAME, samples, cells: data.cells,
    stops: data.version === 3 ? data.stops as boolean[] : Array<boolean>(64).fill(false), tempo: data.tempo };
}
