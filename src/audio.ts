import { PROTRACKER_PERIODS } from "./mod";

export const PAL_CLOCK = 3546895;
export const DEFAULT_PERIOD = 214;
export const BUFFER_RATE = 44100;
export const MAX_SAMPLE_BYTES = 65532;

const NOTE_NAMES = ["C-", "C#", "D-", "D#", "E-", "F-", "F#", "G-", "G#", "A-", "A#", "B-"];

export function noteName(period: number): string {
  const index = PROTRACKER_PERIODS.indexOf(period as (typeof PROTRACKER_PERIODS)[number]);
  if (index < 0) throw new Error("Choose a supported ProTracker note.");
  return `${NOTE_NAMES[index % 12]}${Math.floor(index / 12) + 1}`;
}

export function playbackRate(period: number): number {
  noteName(period);
  return PAL_CLOCK / period;
}

export function validFineTune(cents: number): boolean {
  return Number.isInteger(cents) && cents >= -1200 && cents <= 1200;
}

export function fineTuneRatio(cents: number): number {
  if (!validFineTune(cents)) throw new Error("Fine tuning must be a whole number from -1200 to +1200 cents.");
  return 2 ** (cents / 1200);
}

export function quantizedLength(buffer: AudioBuffer, period = DEFAULT_PERIOD, fineTune = 0): number {
  const rate = playbackRate(period) / fineTuneRatio(fineTune);
  const length = Math.max(1, Math.round(buffer.duration * rate));
  if (!buffer.numberOfChannels || !buffer.length) throw new Error("This audio file contains no samples.");
  if (!Number.isSafeInteger(length)) throw new Error("This audio file has an invalid duration.");
  return length;
}

function createQuantizer(buffer: AudioBuffer, period: number, maxLength: number, enforceModLimit: boolean, fineTune: number) {
  const rate = playbackRate(period) / fineTuneRatio(fineTune);
  const length = Math.min(quantizedLength(buffer, period, fineTune), maxLength);
  if (!Number.isSafeInteger(length) || length < 1 || (enforceModLimit && length > MAX_SAMPLE_BYTES)) {
    throw new Error(`This sample is too long at ${noteName(period)}. Trim it to under ${(MAX_SAMPLE_BYTES / rate).toFixed(2)} seconds or choose a lower note.`);
  }
  const channels = Array.from({ length: buffer.numberOfChannels }, (_, i) => buffer.getChannelData(i));
  const mono = new Float32Array(buffer.length);
  for (let i = 0; i < mono.length; i++) {
    for (const channel of channels) mono[i] += channel[i] / channels.length;
  }
  const output = new Int8Array(length);
  const cutoff = Math.min(1, rate / buffer.sampleRate);
  const radius = Math.ceil(12 / cutoff);
  function write(start: number, end: number): void {
    for (let i = start; i < end; i++) {
      const position = i * buffer.sampleRate / rate;
      let value: number;
      if (cutoff >= 1) {
        const left = Math.min(Math.floor(position), buffer.length - 1);
        const right = Math.min(left + 1, buffer.length - 1);
        value = mono[left] * (1 - (position - Math.floor(position))) + mono[right] * (position - Math.floor(position));
      } else {
        let sum = 0;
        let weightSum = 0;
        const first = Math.ceil(position - radius);
        const last = Math.floor(position + radius);
        for (let j = first; j <= last; j++) {
          const distance = position - j;
          const phase = Math.PI * distance * cutoff;
          const sinc = phase === 0 ? 1 : Math.sin(phase) / phase;
          const weight = cutoff * sinc * (0.5 + 0.5 * Math.cos(Math.PI * distance / radius));
          sum += mono[Math.max(0, Math.min(j, mono.length - 1))] * weight;
          weightSum += weight;
        }
        value = sum / weightSum;
      }
      value = Math.max(-1, Math.min(1, value));
      output[i] = Math.max(-128, Math.min(127, Math.round(value * 128)));
    }
  }
  return { output, write };
}

export function quantizeAudio(buffer: AudioBuffer, period = DEFAULT_PERIOD, maxLength = Infinity, fineTune = 0): Int8Array {
  const quantizer = createQuantizer(buffer, period, maxLength, true, fineTune);
  quantizer.write(0, quantizer.output.length);
  return quantizer.output;
}

export async function quantizeForAudition(
  buffer: AudioBuffer, period: number, cancelled: () => boolean, fineTune = 0,
): Promise<Int8Array | null> {
  const quantizer = createQuantizer(buffer, period, Infinity, false, fineTune);
  const chunkSize = 4096;
  for (let start = 0; start < quantizer.output.length; start += chunkSize) {
    if (cancelled()) return null;
    quantizer.write(start, Math.min(start + chunkSize, quantizer.output.length));
    if (start + chunkSize < quantizer.output.length) {
      await new Promise<void>(resolve => setTimeout(resolve, 0));
    }
  }
  return cancelled() ? null : quantizer.output;
}

export function audioBufferFor(context: BaseAudioContext, pcm: Int8Array): AudioBuffer {
  const buffer = context.createBuffer(1, pcm.length, BUFFER_RATE);
  const output = buffer.getChannelData(0);
  for (let i = 0; i < pcm.length; i++) output[i] = pcm[i] / 128;
  return buffer;
}
