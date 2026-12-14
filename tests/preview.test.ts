import { afterEach, expect, test, vi } from "vitest";
import { LivePreview } from "../src/live-preview";
import { BUFFER_RATE, playbackRate } from "../src/audio";
import { rowStartSeconds } from "../src/sequence";
import { pitchRate } from "../src/pitch";

afterEach(() => vi.useRealTimers());

function fakeAudio() {
  const sources: { start: ReturnType<typeof vi.fn>; stop: ReturnType<typeof vi.fn>; playbackRate: { value: number }; buffer: unknown }[] = [];
  const gains: { gain: { value: number; setValueAtTime: ReturnType<typeof vi.fn>; cancelScheduledValues: ReturnType<typeof vi.fn> } }[] = [];
  const treble = { type: "", frequency: { value: 0 }, gain: { value: 0 }, connect: vi.fn(), disconnect: vi.fn() };
  const pan = { pan: { value: 0 }, connect: vi.fn(() => treble), disconnect: vi.fn() };
  const audio = {
    currentTime: 0, destination: {},
    createBiquadFilter: () => treble,
    createStereoPanner: () => pan,
    createGain() {
      const gain = { gain: { value: 0, setValueAtTime: vi.fn(), cancelScheduledValues: vi.fn() },
        connect: vi.fn(() => pan), disconnect: vi.fn() };
      gains.push(gain);
      return gain;
    },
    createBufferSource() {
      const source = { start: vi.fn(), stop: vi.fn(), disconnect: vi.fn(), connect: vi.fn((node: unknown) => node),
        playbackRate: { value: 0 }, buffer: null, onended: null };
      sources.push(source);
      return source;
    },
  };
  return { audio, sources, gains, treble, pan };
}

test("plays valid and out-of-range pitch adjustments without stopping playback", () => {
  vi.useFakeTimers();
  const { audio, sources } = fakeAudio();
  let offset = 7;
  const player = new LivePreview(audio as unknown as AudioContext, 125,
    new Map([["a", { buffer: {} as AudioBuffer, period: 214 }]]), () => ({ sampleId: "a", offset }), vi.fn());
  player.start();
  audio.currentTime = player.startTime - 0.01;
  vi.advanceTimersByTime(10);
  expect(sources[0].playbackRate.value).toBe(playbackRate(143) / BUFFER_RATE);
  offset = 12;
  player.refresh();
  expect(sources[1].playbackRate.value).toBe(pitchRate(214, 12) / BUFFER_RATE);
  expect(sources[1].playbackRate.value).toBeCloseTo(playbackRate(214) * 2 / BUFFER_RATE);
  player.stop();
});

test("reschedules upcoming additions, removals and stops without interrupting the current voice", () => {
  vi.useFakeTimers();
  const { audio, sources, gains, treble, pan } = fakeAudio();
  const events: (null | { sampleId: string } | { cut: true })[] = Array(64).fill(null);
  const samples = new Map([["a", { buffer: {} as AudioBuffer, period: 214 }]]);
  const onError = vi.fn();
  const player = new LivePreview(audio as unknown as AudioContext, 125, samples, row => events[row], onError);
  player.start();
  audio.currentTime = 0.06;
  vi.advanceTimersByTime(10);
  events[0] = { sampleId: "a" };
  player.refresh();
  expect(sources[0].start).toHaveBeenCalledWith(player.startTime);
  events[0] = null;
  player.refresh();
  expect(sources[0].stop).toHaveBeenCalledOnce();
  events[0] = { sampleId: "a" };
  player.refresh();
  audio.currentTime = player.startTime + 0.001;
  vi.advanceTimersByTime(10);

  audio.currentTime = player.startTime + 0.101;
  vi.advanceTimersByTime(10);
  events[1] = { cut: true };
  player.refresh();
  expect(gains[1].gain.setValueAtTime).toHaveBeenCalledWith(0, player.startTime + rowStartSeconds(1, 125));
  expect(sources[1].stop).not.toHaveBeenCalled();
  events[1] = null;
  player.refresh();
  expect(gains[1].gain.cancelScheduledValues).toHaveBeenCalledWith(audio.currentTime);
  events[1] = { cut: true };
  player.refresh();
  audio.currentTime = player.startTime + 0.121;
  vi.advanceTimersByTime(10);
  expect(sources[1].stop).toHaveBeenCalledOnce();
  expect(treble.type).toBe("highshelf");
  expect(treble.frequency.value).toBe(1200);
  expect(treble.gain.value).toBe(4);
  expect(pan.pan.value).toBe(-0.3);
  expect(onError).not.toHaveBeenCalled();
  player.stop();
});

test("reads edited events again after wrapping around the pattern", () => {
  vi.useFakeTimers();
  const { audio, sources } = fakeAudio();
  const events: (null | { sampleId: string })[] = Array(64).fill(null);
  const player = new LivePreview(audio as unknown as AudioContext, 125,
    new Map([["a", { buffer: {} as AudioBuffer, period: 214 }]]), row => events[row], vi.fn());
  player.start();
  for (let row = 0; row <= 64; row++) {
    if (row === 64) events[0] = { sampleId: "a" };
    audio.currentTime = player.startTime + rowStartSeconds(row, 125) - 0.01;
    vi.advanceTimersByTime(10);
    audio.currentTime += 0.011;
    vi.advanceTimersByTime(10);
    if (row === 63) expect(player.positionAt(audio.currentTime)).toBe(63);
  }
  expect(sources).toHaveLength(1);
  expect(sources[0].start.mock.calls[0][0]).toBeCloseTo(player.startTime + rowStartSeconds(64, 125), 10);
  expect(player.positionAt(audio.currentTime)).toBe(0);
  player.stop();
});

test("provides an absolute row to resolve song positions while the playhead wraps", () => {
  vi.useFakeTimers();
  const { audio } = fakeAudio();
  const events: [number, number][] = [];
  const player = new LivePreview(audio as unknown as AudioContext, 125, new Map(), (row, absolute) => {
    events.push([row, absolute]);
    return null;
  }, vi.fn());
  player.start();
  for (let row = 0; row <= 65; row++) {
    audio.currentTime = player.startTime + rowStartSeconds(row, 125) - 0.01;
    vi.advanceTimersByTime(10);
    audio.currentTime += 0.011;
    vi.advanceTimersByTime(10);
  }
  expect(events.slice(-3)).toEqual([[63, 63], [0, 64], [1, 65]]);
  expect(player.positionAt(audio.currentTime)).toBe(1);
  expect(player.absolutePositionAt(audio.currentTime)).toBe(65);
  player.stop();
});

test("changes tempo without interrupting the current row or playhead", () => {
  vi.useFakeTimers();
  const { audio, sources } = fakeAudio();
  const player = new LivePreview(audio as unknown as AudioContext, 125,
    new Map([["a", { buffer: {} as AudioBuffer, period: 214 }]]), () => ({ sampleId: "a" }), vi.fn());
  player.start();
  audio.currentTime = player.startTime - 0.01;
  vi.advanceTimersByTime(10);
  audio.currentTime = player.startTime + 0.001;
  vi.advanceTimersByTime(10);
  expect(player.positionAt(audio.currentTime)).toBe(0);
  audio.currentTime = player.startTime + 0.10;
  vi.advanceTimersByTime(10);
  const nextRowTime = player.startTime + rowStartSeconds(1, 125);
  expect(sources[1].start.mock.calls[0][0]).toBeCloseTo(nextRowTime, 10);
  player.setTempo(200);
  expect(sources[0].stop).not.toHaveBeenCalled();
  expect(player.positionAt(audio.currentTime)).toBe(0);
  audio.currentTime = nextRowTime + 0.001;
  vi.advanceTimersByTime(10);
  expect(player.positionAt(audio.currentTime)).toBe(1);
  audio.currentTime = nextRowTime + 0.04;
  vi.advanceTimersByTime(10);
  expect(sources[2].start.mock.calls[0][0]).toBeCloseTo(nextRowTime + 15 / 200, 10);
  player.stop();
});

test("applies tempo changes during startup to the first row's tracker timing", () => {
  vi.useFakeTimers();
  const { audio, sources } = fakeAudio();
  const player = new LivePreview(audio as unknown as AudioContext, 125,
    new Map([["a", { buffer: {} as AudioBuffer, period: 214 }]]), () => ({ sampleId: "a" }), vi.fn());
  player.start();
  audio.currentTime = player.startTime - 0.01;
  vi.advanceTimersByTime(10);
  player.setTempo(200);
  audio.currentTime = player.startTime + 0.001;
  vi.advanceTimersByTime(10);
  audio.currentTime = player.startTime + rowStartSeconds(1, 200) - 0.02;
  vi.advanceTimersByTime(10);
  expect(sources[1].start.mock.calls[0][0]).toBeCloseTo(player.startTime + rowStartSeconds(1, 200), 10);
  player.stop();
});

test("applies an updated sample to a scheduled trigger but not the sounding voice", () => {
  vi.useFakeTimers();
  const { audio, sources } = fakeAudio();
  const original = {} as AudioBuffer;
  const updated = {} as AudioBuffer;
  const player = new LivePreview(audio as unknown as AudioContext, 125,
    new Map([["a", { buffer: original, period: 214 }]]), () => ({ sampleId: "a" }), vi.fn());
  player.start();
  audio.currentTime = player.startTime - 0.01;
  vi.advanceTimersByTime(10);
  audio.currentTime = player.startTime + 0.001;
  vi.advanceTimersByTime(10);
  audio.currentTime = player.startTime + 0.10;
  vi.advanceTimersByTime(10);
  player.setSample("a", { buffer: updated, period: 428 });
  expect(sources[0].stop).not.toHaveBeenCalled();
  expect(sources[1].stop).toHaveBeenCalledOnce();
  expect(sources[2].buffer).toBe(updated);
  expect(sources[2].playbackRate.value).toBe(playbackRate(428) / BUFFER_RATE);
  expect(sources[2].start.mock.calls[0][0]).toBeCloseTo(player.startTime + rowStartSeconds(1, 125), 10);
  player.stop();
});

test("reports a missed scheduling deadline instead of silently playing out of time", () => {
  vi.useFakeTimers();
  const { audio } = fakeAudio();
  const onError = vi.fn();
  const player = new LivePreview(audio as unknown as AudioContext, 125, new Map(), () => null, onError);
  player.start();
  audio.currentTime = player.startTime + 0.25;
  vi.advanceTimersByTime(10);
  expect(onError.mock.calls[0][0].message).toContain("timing delays");
  player.stop();
});
