import { describe, expect, it } from "vitest";
import { DEFAULT_PERIOD, MAX_SAMPLE_BYTES, playbackRate, quantizeAudio, quantizeForAudition, quantizedLength } from "../src/audio";

function fakeAudio(channels: number[][], sampleRate: number): AudioBuffer {
  const arrays = channels.map((channel) => Float32Array.from(channel));
  const length = arrays[0]?.length ?? 0;
  return {
    duration: length / sampleRate,
    sampleRate,
    length,
    numberOfChannels: arrays.length,
    getChannelData: (index: number) => arrays[index],
  } as AudioBuffer;
}

describe("audio conversion", () => {
  it("uses C-3 for higher-fidelity output while retaining the original duration", () => {
    const audio = fakeAudio([Array.from({ length: 4800 }, (_, i) => Math.sin(2 * Math.PI * 1000 * i / 48000))], 48000);
    const high = quantizeAudio(audio);
    const low = quantizeAudio(audio, 428);
    expect(DEFAULT_PERIOD).toBe(214);
    expect(high.length).toBe(Math.round(0.1 * 3546895 / 214));
    expect(low.length).toBe(Math.round(0.1 * 3546895 / 428));
    expect(high.length).toBeGreaterThan(low.length);
  });

  it("downmixes and quantizes to signed 8-bit PCM", () => {
    const audio = fakeAudio([[1, -1, 0.5], [0, -1, 0.5]], playbackRate(214));
    expect([...quantizeAudio(audio)]).toEqual([64, -128, 64]);
  });

  it("filters frequencies above the target Nyquist frequency when downsampling", () => {
    const audio = fakeAudio([Array.from({ length: 4800 }, (_, i) => Math.sin(2 * Math.PI * 12000 * i / 48000))], 48000);
    const pcm = quantizeAudio(audio, 214);
    const interior = pcm.slice(100, -100);
    const rms = Math.sqrt(interior.reduce((sum, value) => sum + value * value, 0) / interior.length);
    expect(rms).toBeLessThan(3);
  });

  it("rejects a sample too long to store", () => {
    const audio = {
      duration: (MAX_SAMPLE_BYTES + 2) / playbackRate(214),
      length: MAX_SAMPLE_BYTES + 2,
      sampleRate: playbackRate(214),
      numberOfChannels: 1,
      getChannelData: () => new Float32Array(MAX_SAMPLE_BYTES + 2),
    } as AudioBuffer;
    expect(() => quantizeAudio(audio)).toThrow(/C-3.*lower note/i);
    expect(quantizeAudio(audio, 428).length).toBeLessThan(MAX_SAMPLE_BYTES);
  });

  it("auditions the same quantized audio at the selected note without the MOD bank limit", async () => {
    const audio = fakeAudio([Array.from({ length: 24000 }, (_, i) => Math.sin(i / 5))], 48000);
    for (const period of [428, 214]) {
      expect(await quantizeForAudition(audio, period, () => false)).toEqual(quantizeAudio(audio, period));
    }
    const long = {
      duration: (MAX_SAMPLE_BYTES + 2) / playbackRate(214),
      length: MAX_SAMPLE_BYTES + 2,
      sampleRate: playbackRate(214),
      numberOfChannels: 1,
      getChannelData: () => new Float32Array(MAX_SAMPLE_BYTES + 2).fill(0.5),
    } as AudioBuffer;
    expect((await quantizeForAudition(long, 214, () => false))?.length).toBe(MAX_SAMPLE_BYTES + 2);
  });

  it("cancels a pending resampled audition between chunks", async () => {
    const audio = fakeAudio([Array.from({ length: 48000 }, (_, i) => Math.sin(i / 5))], 48000);
    let checks = 0;
    expect(await quantizeForAudition(audio, 214, () => ++checks > 1)).toBeNull();
  });

  it("bakes fine pitch into the same PCM used for audition, including duration and bank limits", async () => {
    const audio = fakeAudio([Array.from({ length: 48000 }, (_, i) => Math.sin(2 * Math.PI * 440 * i / 48000))], 48000);
    const zero = quantizeAudio(audio, 214);
    for (const cents of [-1200, 0, 1200]) {
      const pcm = quantizeAudio(audio, 214, Infinity, cents);
      expect(pcm.length).toBe(quantizedLength(audio, 214, cents));
      expect(pcm.length / zero.length).toBeCloseTo(2 ** (-cents / 1200), 3);
      expect(await quantizeForAudition(audio, 214, () => false, cents)).toEqual(pcm);
      const crossings = pcm.reduce((count, value, i) => count + (i > 0 && pcm[i - 1] <= 0 && value > 0 ? 1 : 0), 0);
      expect(crossings).toBeGreaterThan(438);
      expect(crossings).toBeLessThan(442);
    }
    const long = fakeAudio([Array(200000).fill(0.5)], 48000);
    expect(() => quantizeAudio(long, 214, Infinity, -1200)).toThrow(/too long/);
    expect(quantizeAudio(long, 214, 1000, -1200)).toHaveLength(1000);
    expect(() => quantizedLength(audio, 214, 1201)).toThrow("Fine tuning");
  });
});
