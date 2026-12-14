import { strict as assert } from "node:assert";
import { test } from "vitest";
import { compileMod, PROTRACKER_PERIODS, requiredSliceSpan, type ModCell, type ModSong } from "../src/mod.ts";

function song(slices: Int8Array[] = [new Int8Array(1024), new Int8Array(3)]): ModSong {
  return {
    slices,
    channels: Array.from({ length: 4 }, () => Array<ModCell>(64).fill(null)),
  };
}

function cell(bytes: Uint8Array, row: number, channel: number): number[] {
  const start = 1084 + (row * 4 + channel) * 4;
  return Array.from(bytes.slice(start, start + 4));
}

function word(bytes: Uint8Array, offset: number): number {
  return (bytes[offset] << 8) | bytes[offset + 1];
}

test("writes a genuine four-channel M.K. module and one aligned signed PCM bank", () => {
  const input = song([Int8Array.from([-128, -1, 0, 127]), Int8Array.from([42, -42, 17])]);
  const result = compileMod(input);
  const { bytes } = result;
  assert.equal(bytes.length, 1084 + 1024 + 262);
  assert.equal(Buffer.from(bytes.slice(1080, 1084)).toString("ascii"), "M.K.");
  assert.equal(bytes[950], 1);
  assert.equal(bytes[951], 127);
  assert.equal(word(bytes, 42), 131);
  assert.equal(bytes[44], 0);
  assert.equal(bytes[45], 64);
  assert.equal(word(bytes, 46), 130);
  assert.equal(word(bytes, 48), 1);
  for (let i = 1; i < 31; i++) {
    assert.equal(word(bytes, 20 + i * 30 + 22), 0);
    assert.equal(word(bytes, 20 + i * 30 + 28), 1);
  }
  assert.deepEqual(result.sliceOffsets, [0, 256]);
  assert.deepEqual(Array.from(bytes.slice(2108, 2108 + 4)), [128, 255, 0, 127]);
  assert.ok(bytes.slice(2108 + 4, 2108 + 256).every(byte => byte === 0));
  assert.deepEqual(Array.from(bytes.slice(2108 + 256)), [42, 214, 17, 0, 0, 0]);
  assert.equal(result.rowDurationSeconds, 0.12);
});

test("encodes notes and cuts at their positions without 900 memory reuse", () => {
  const input = song();
  const channels = input.channels as ModCell[][];
  channels[2][4] = { slice: 1, period: 428 };
  channels[2][5] = { slice: 0, period: 856 };
  channels[2][6] = { cut: true };
  const { bytes } = compileMod(input);
  assert.deepEqual(cell(bytes, 4, 2), [0x01, 0xac, 0x19, 0x04]);
  assert.deepEqual(cell(bytes, 5, 2), [0x03, 0x58, 0x10, 0x00]);
  assert.deepEqual(cell(bytes, 6, 2), [0x00, 0x00, 0x0c, 0x00]);
  assert.deepEqual(cell(bytes, 4, 1), [0, 0, 0, 0]);

  // ProTracker remembers a nonzero 9xx per channel, so 900 would incorrectly
  // recall the previous slice instead of selecting the first slice.
  let memory = 0;
  let start = -1;
  for (const row of [4, 5]) {
    const data = cell(bytes, row, 2);
    start = 0;
    if ((data[2] & 15) === 9) {
      if (data[3]) memory = data[3];
      start += memory * 256;
    }
  }
  assert.equal(memory, 4);
  assert.equal(start, 0);
});

test("writes both tempo commands in free row-zero effect slots", () => {
  const input = song();
  input.speed = 3;
  input.bpm = 150;
  (input.channels as ModCell[][])[0][0] = { slice: 0, period: 856 };
  (input.channels as ModCell[][])[0][1] = { cut: true };
  (input.channels as ModCell[][])[1][0] = { slice: 1, period: 428 };
  const result = compileMod(input);
  assert.deepEqual(cell(result.bytes, 0, 0), [3, 88, 0x10, 0]);
  assert.deepEqual(cell(result.bytes, 0, 1), [1, 172, 0x19, 4]);
  assert.deepEqual(cell(result.bytes, 0, 2), [0, 0, 0x0f, 3]);
  assert.deepEqual(cell(result.bytes, 0, 3), [0, 0, 0x0f, 150]);
  assert.equal(result.rowDurationSeconds, 0.05);
});

test("rejects tempo settings that cannot fit alongside row-zero offsets", () => {
  const input = song();
  input.speed = 3;
  input.bpm = 150;
  for (const channel of input.channels as ModCell[][]) channel[0] = { slice: 1, period: 428 };
  assert.throws(() => compileMod(input), /Position 1.*free effect slot/);
});

test("rejects slice bleed, permits an early cut, and checks the pattern boundary", () => {
  const input = song([new Int8Array(1), new Int8Array(1)]);
  const channels = input.channels as ModCell[][];
  channels[0][0] = { slice: 0, period: 856 };
  assert.throws(() => compileMod(input), /channel 1, row 0.*bleed.*cut/);
  input.speed = 1;
  channels[0][2] = { cut: true };
  assert.doesNotThrow(() => compileMod(input));
  channels[0][2] = null;
  channels[0][63] = { slice: 0, period: 856 };
  channels[0][1] = { cut: true };
  assert.doesNotThrow(() => compileMod(input));
  channels[0][1] = null;
  assert.throws(() => compileMod(input), /bleed/);
});

test("the final slice can play to its silent loop without a cut", () => {
  const input = song([Int8Array.from([5, 6, 7])]);
  (input.channels as ModCell[][])[3][63] = { slice: 0, period: 113 };
  assert.doesNotThrow(() => compileMod(input));
});

test("enforces ProTracker bank size and 9xx offset limits", () => {
  assert.equal(compileMod(song([new Int8Array(65532)])).bytes.length, 2108 + 65534);
  assert.throws(() => compileMod(song([new Int8Array(65533)])), /65534-byte limit/);
  const atLimit = song([new Int8Array(65280), new Int8Array(2)]);
  (atLimit.channels as ModCell[][])[0][0] = { slice: 1, period: 428 };
  const result = compileMod(atLimit);
  assert.deepEqual(result.sliceOffsets, [0, 65280]);
  assert.deepEqual(cell(result.bytes, 0, 0), [1, 172, 0x19, 255]);
  assert.throws(() => compileMod(song([new Int8Array(65281), new Int8Array(1)])), /9xx limit/);
});

test("exposes the conservative one-row padding bound used by the compiler", () => {
  const required = requiredSliceSpan(113, 6, 125);
  const input = song([new Int8Array(required), new Int8Array(1)]);
  const channels = input.channels as ModCell[][];
  channels[0][0] = { slice: 0, period: 113 };
  channels[0][1] = { cut: true };
  assert.doesNotThrow(() => compileMod(input));
  assert.ok(requiredSliceSpan(113, 6, 255) < requiredSliceSpan(113, 6, 125));
  assert.ok(requiredSliceSpan(113, 6, 255) >= Math.ceil((5 * 2.5 / 255 + 0.02) * 3546895 / 113));
  assert.throws(() => requiredSliceSpan(100), /period/);
});

test("validates the grid, cells, tempo, slices and supported pitches", () => {
  assert.equal(PROTRACKER_PERIODS.length, 36);
  assert.throws(() => compileMod({ ...song(), channels: [] }), /four arrays of 64/);
  assert.throws(() => compileMod({ ...song(), slices: [] }), /at least one/);
  assert.throws(() => compileMod(song([new Int8Array()])), /non-empty/);
  assert.throws(() => compileMod({ ...song(), speed: 32 }), /speed/);
  assert.throws(() => compileMod({ ...song(), bpm: 31 }), /bpm/);
  const input = song();
  (input.channels as ModCell[][])[0][12] = { slice: 3, period: 428 };
  assert.throws(() => compileMod(input), /channel 1, row 12/);
  (input.channels as ModCell[][])[0][12] = { slice: 0, period: 429 };
  assert.throws(() => compileMod(input), /ProTracker period/);
});
