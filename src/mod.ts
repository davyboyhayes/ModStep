/** Standard ProTracker C-1 through B-3 periods, with zero finetune. */
export const PROTRACKER_PERIODS = [
  856, 808, 762, 720, 678, 640, 604, 570, 538, 508, 480, 453,
  428, 404, 381, 360, 339, 320, 302, 285, 269, 254, 240, 226,
  214, 202, 190, 180, 170, 160, 151, 143, 135, 127, 120, 113,
] as const;

export type ModCell = null | { slice: number; period: number } | { cut: true };

export interface ModSong {
  title?: string;
  /** Signed 8-bit, mono PCM. Slice starts are aligned to 256 bytes. */
  slices: readonly Int8Array[];
  /** Four channels, each containing exactly 64 row cells. */
  channels: readonly (readonly ModCell[])[];
  /** Ticks per row, 1..31; defaults to 6. */
  speed?: number;
  /** PAL CIA tempo, 32..255; defaults to 125. */
  bpm?: number;
}

export interface MultiPatternModSong extends Omit<ModSong, "channels"> {
  patterns: readonly (readonly (readonly ModCell[])[])[];
  order: readonly number[];
}

export interface CompiledMod {
  bytes: Uint8Array;
  sliceOffsets: number[];
  /** Nominal PAL CIA row duration; actual hardware timer is quantized. */
  rowDurationSeconds: number;
}

const ROWS = 64;
const CHANNELS = 4;
const MAX_SAMPLE_BYTES = 65534;
const MAX_OFFSET = 255 * 256;
const PAL_PAULA_CLOCK = 3546895;
const PAL_CIA_CLOCK = 709379;

function assertInteger(value: number, min: number, max: number, name: string): void {
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${name} must be an integer from ${min} to ${max}`);
  }
}

function writeText(bytes: Uint8Array, offset: number, length: number, text: string): void {
  for (let i = 0; i < Math.min(length, text.length); i++) {
    const code = text.charCodeAt(i);
    if (code < 32 || code > 126) throw new Error("title must contain only printable ASCII");
    bytes[offset + i] = code;
  }
  for (let i = length; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 32 || code > 126) throw new Error("title must contain only printable ASCII");
  }
}

function writeWord(bytes: Uint8Array, offset: number, value: number): void {
  bytes[offset] = value >> 8;
  bytes[offset + 1] = value & 255;
}

/**
 * Minimum distance in bytes to the next slice for a note to play safely until
 * a row-boundary cut/retrigger. This conservative PAL bound includes the
 * initial default tempo tick, CIA timer quantization and a two-byte margin.
 */
export function requiredSliceSpan(
  period: number,
  speed = 6,
  bpm = 125,
  rows = 1,
): number {
  if (!PROTRACKER_PERIODS.some(value => value === period)) {
    throw new Error("period must be a standard ProTracker period");
  }
  assertInteger(speed, 1, 31, "speed");
  assertInteger(bpm, 32, 255, "bpm");
  assertInteger(rows, 1, ROWS * 128, "rows");
  const tickSeconds = (Math.floor(1773447 / bpm) + 1) / PAL_CIA_CLOCK;
  const initialTick = (Math.floor(1773447 / 125) + 1) / PAL_CIA_CLOCK;
  const duration = rows * speed * tickSeconds + Math.max(0, initialTick - tickSeconds);
  return Math.ceil(duration * PAL_PAULA_CLOCK / period) + 2;
}

/**
 * Compile a single, looping, 64-row M.K. pattern into a genuine ProTracker MOD.
 *
 * 9xx plays to the end of the entire sample, not the end of a slice. To avoid
 * audible slice bleed, every non-final slice must be retriggered or cut before
 * playback can reach the next slice (including over pattern boundaries).
 * Silence in the alignment padding is safe. The first slice starts at byte
 * zero; the final slice ends in a silent two-byte loop. This is intentionally
 * conservative and assumes PAL playback.
 */
export function compileMod(song: ModSong): CompiledMod {
  return compileSongMod({ ...song, patterns: [song.channels], order: [0] });
}

export function compileSongMod(song: MultiPatternModSong): CompiledMod {
  const speed = song.speed ?? 6;
  const bpm = song.bpm ?? 125;
  assertInteger(speed, 1, 31, "speed");
  assertInteger(bpm, 32, 255, "bpm");
  if (!Array.isArray(song.slices) || song.slices.length === 0) {
    throw new Error("slices must contain at least one signed 8-bit mono sample");
  }
  if (!Array.isArray(song.patterns) || !song.patterns.length || song.patterns.length > 100) {
    throw new Error("A MOD must contain 1 to 100 patterns for ProTracker 2 compatibility.");
  }
  if (song.patterns.some(pattern => !Array.isArray(pattern) || pattern.length !== CHANNELS ||
      pattern.some(channel => !Array.isArray(channel) || channel.length !== ROWS))) {
    throw new Error("channels must contain exactly four arrays of 64 rows");
  }
  if (!Array.isArray(song.order) || !song.order.length || song.order.length > 128 ||
      song.order.some(index => !Number.isInteger(index) || index < 0 || index >= song.patterns.length)) {
    throw new Error("The song order must contain 1 to 128 valid pattern positions.");
  }
  if (Math.max(...song.order) < song.patterns.length - 1 && song.order.length === 128) {
    throw new Error("The highest pattern must be referenced when the song order is full.");
  }

  const offsets: number[] = [];
  let end = 0;
  for (let i = 0; i < song.slices.length; i++) {
    const slice = song.slices[i];
    if (!(slice instanceof Int8Array) || slice.length === 0) {
      throw new Error(`slice ${i} must be a non-empty Int8Array`);
    }
    const offset = Math.ceil(end / 256) * 256;
    if (offset > MAX_OFFSET) {
      throw new Error(`slice ${i} starts beyond the 9xx limit of 65280 bytes; shorten or remove slices`);
    }
    offsets.push(offset);
    end = offset + slice.length;
    if (end + 2 > MAX_SAMPLE_BYTES) {
      throw new Error("sample bank exceeds ProTracker's 65534-byte limit including the silent loop");
    }
  }
  // The repeat starts at the end of the sample and contains only silence.
  const bankLength = Math.ceil(end / 2) * 2 + 2;
  if (bankLength > MAX_SAMPLE_BYTES) {
    throw new Error("sample bank exceeds ProTracker's 65534-byte limit including padding and the silent loop");
  }

  for (const pattern of song.patterns) {
    for (let channel = 0; channel < CHANNELS; channel++) {
      for (let row = 0; row < ROWS; row++) {
        const cell = pattern[channel][row];
        if (cell === null) continue;
        if (typeof cell !== "object" || cell === undefined) {
          throw new Error(`channel ${channel + 1}, row ${row}: invalid cell`);
        }
        if ("cut" in cell) {
          if (cell.cut !== true || "slice" in cell || "period" in cell) {
            throw new Error(`channel ${channel + 1}, row ${row}: invalid cut`);
          }
          continue;
        }
        if (!("slice" in cell) || !("period" in cell) ||
            !Number.isInteger(cell.slice) || cell.slice < 0 || cell.slice >= offsets.length ||
            !PROTRACKER_PERIODS.some(period => period === cell.period)) {
          throw new Error(`channel ${channel + 1}, row ${row}: invalid slice index or ProTracker period`);
        }
      }
    }
  }
  const routes = [song.order, ...song.patterns.flatMap((_, index) => song.order.includes(index) ? [] : [[index]])];
  for (const route of routes) {
    for (let channel = 0; channel < CHANNELS; channel++) {
      const cells = route.flatMap(index => song.patterns[index][channel]);
      for (let row = 0; row < cells.length; row++) {
        const cell = cells[row];
        if (cell === null || "cut" in cell || cell.slice === offsets.length - 1) continue;
        let rowsUntilGate = 1;
        while (rowsUntilGate < cells.length && cells[(row + rowsUntilGate) % cells.length] === null) rowsUntilGate++;
        if (requiredSliceSpan(cell.period, speed, bpm, rowsUntilGate) > offsets[cell.slice + 1] - offsets[cell.slice]) {
          throw new Error(`channel ${channel + 1}, row ${row % ROWS}: slice ${cell.slice} can bleed into the next slice before the next note or cut; add an earlier cut/retrigger, lengthen its silent padding, or reorder slices`);
        }
      }
    }
  }

  const commands: Array<{ pattern: number; channel: number; value: number }> = [];
  for (const [patternIndex, pattern] of song.patterns.entries()) {
    const available = Array.from({ length: CHANNELS }, (_, channel) => channel).filter(channel => {
      const cell = pattern[channel][0];
      return cell === null;
    });
    for (const value of [speed === 6 ? 0 : speed, bpm === 125 ? 0 : bpm]) {
      if (value === 0) continue;
      const channel = available.shift();
      if (channel === undefined) {
        throw new Error("Position 1 has no free effect slot for the requested tempo; leave one channel empty there (including the automatic cut from position 64) or use 125 BPM.");
      }
      commands.push({ pattern: patternIndex, channel, value });
    }
  }

  const bytes = new Uint8Array(1084 + 1024 * song.patterns.length + bankLength);
  writeText(bytes, 0, 20, song.title ?? "ModStep");
  writeText(bytes, 20, 22, "ModStep bank");
  writeWord(bytes, 42, bankLength / 2);
  bytes[45] = 64;
  writeWord(bytes, 46, (bankLength - 2) / 2);
  writeWord(bytes, 48, 1);
  // All unused samples have the conventional one-word repeat length.
  for (let i = 1; i < 31; i++) writeWord(bytes, 20 + i * 30 + 28, 1);
  bytes[950] = song.order.length;
  bytes[951] = 127;
  bytes.set(song.order, 952);
  // ProTracker counts patterns using all 128 order-table entries, even those
  // beyond the playable song length.
  if (Math.max(...song.order) < song.patterns.length - 1) bytes[952 + song.order.length] = song.patterns.length - 1;
  bytes.set([77, 46, 75, 46], 1080);

  for (const [patternIndex, pattern] of song.patterns.entries()) {
    for (let row = 0; row < ROWS; row++) {
      for (let channel = 0; channel < CHANNELS; channel++) {
        const cell = pattern[channel][row];
        const pos = 1084 + patternIndex * 1024 + (row * CHANNELS + channel) * 4;
        if (cell !== null && "cut" in cell) {
          bytes[pos + 2] = 0x0c;
        } else if (cell !== null) {
          bytes[pos] = (cell.period >> 8) & 0x0f;
          bytes[pos + 1] = cell.period & 255;
          bytes[pos + 2] = 0x10;
          const offset = offsets[cell.slice];
          // A plain note starts at zero; 900 would reuse the last 9xx offset.
          if (offset !== 0) {
            bytes[pos + 2] |= 0x09;
            bytes[pos + 3] = offset / 256;
          }
        }
      }
    }
  }
  for (const command of commands) {
    const pos = 1084 + command.pattern * 1024 + command.channel * 4;
    bytes[pos + 2] |= 0x0f;
    bytes[pos + 3] = command.value;
  }
  for (let i = 0; i < song.slices.length; i++) {
    bytes.set(new Uint8Array(song.slices[i].buffer, song.slices[i].byteOffset, song.slices[i].byteLength),
      1084 + 1024 * song.patterns.length + offsets[i]);
  }
  return { bytes, sliceOffsets: offsets, rowDurationSeconds: speed * 2.5 / bpm };
}
