import { BUFFER_RATE } from "./audio";
import { pitchRate } from "./pitch";
import { rowStartSeconds } from "./sequence";

type Event = null | { sampleId: string; offset?: number } | { cut: true };
type PreviewSample = { buffer: AudioBuffer; period: number };
type Voice = { source: AudioBufferSourceNode; gain: GainNode };
type Pending = { row: number; time: number; previous: Voice | null; next: Voice | null; changesVoice: boolean };

export class LivePreview {
  readonly startTime: number;
  private readonly treble: BiquadFilterNode;
  private readonly pan: StereoPannerNode;
  private voice: Voice | null = null;
  private pending: Pending | null = null;
  private nextRow = 0;
  private nextTime: number;
  private currentRow: number | null = null;
  private currentAbsolute: number | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(
    private readonly audio: AudioContext,
    private tempo: number,
    private readonly samples: Map<string, PreviewSample>,
    private readonly eventAt: (row: number, absoluteRow: number) => Event,
    private readonly onError: (error: unknown) => void,
  ) {
    this.startTime = audio.currentTime + 0.08;
    this.nextTime = this.startTime;
    this.treble = audio.createBiquadFilter();
    this.treble.type = "highshelf";
    this.treble.frequency.value = 1200;
    this.treble.gain.value = 4;
    this.pan = audio.createStereoPanner();
    this.pan.pan.value = -0.3;
    this.pan.connect(this.treble).connect(audio.destination);
  }

  positionAt(time: number): number | null {
    return this.pending && this.pending.time <= time ? this.pending.row % 64 : this.currentRow;
  }

  absolutePositionAt(time: number): number | null {
    return this.pending && this.pending.time <= time ? this.pending.row : this.currentAbsolute;
  }

  setTempo(tempo: number): void {
    const now = this.audio.currentTime;
    if (this.pending && this.pending.time <= now) this.commit();
    this.tempo = tempo;
    if (this.pending) {
      this.nextTime = this.pending.time + this.rowDuration(this.pending.row);
    }
  }

  setSample(id: string, sample: PreviewSample): void {
    this.samples.set(id, sample);
    this.refresh();
  }

  start(): void {
    this.pump();
    this.timer = setInterval(() => {
      try { this.pump(); } catch (error) { this.onError(error); }
    }, 10);
  }

  refresh(): void {
    try {
      const now = this.audio.currentTime;
      if (this.pending && this.pending.time <= now) this.commit();
      if (this.pending) {
        const { row, time, previous, next, changesVoice } = this.pending;
        if (changesVoice && previous) {
          previous.gain.gain.cancelScheduledValues(now);
          previous.gain.gain.setValueAtTime(0.25, now);
        }
        if (next) this.dispose(next);
        this.pending = null;
        this.schedule(row, time);
      }
    } catch (error) {
      this.onError(error);
    }
  }

  stop(): void {
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
    if (this.pending?.next) this.dispose(this.pending.next);
    if (this.voice) this.dispose(this.voice);
    this.pending = null;
    this.voice = null;
    this.pan.disconnect();
    this.treble.disconnect();
  }

  private dispose(voice: Voice): void {
    try { voice.source.stop(); } catch { /* Already stopped. */ }
    voice.source.disconnect();
    voice.gain.disconnect();
  }

  private schedule(row: number, time: number): void {
    const event = this.eventAt(row % 64, row);
    const previous = this.voice;
    let next: Voice | null = null;
    if (event && "sampleId" in event) {
      const sample = this.samples.get(event.sampleId);
      if (!sample) throw new Error("A sample used by the pattern is unavailable.");
      const source = this.audio.createBufferSource();
      const gain = this.audio.createGain();
      source.buffer = sample.buffer;
      source.playbackRate.value = pitchRate(sample.period, event.offset ?? 0) / BUFFER_RATE;
      gain.gain.value = 0.25;
      source.connect(gain).connect(this.pan);
      next = { source, gain };
      source.onended = () => {
        source.disconnect();
        gain.disconnect();
        if (this.voice?.source === source) this.voice = null;
      };
      try { source.start(time); } catch (error) {
        source.disconnect();
        gain.disconnect();
        throw error;
      }
    }
    if (event && previous) previous.gain.gain.setValueAtTime(0, time);
    this.pending = { row, time, previous, next, changesVoice: event !== null };
  }

  private commit(): void {
    if (!this.pending) return;
    this.currentRow = this.pending.row % 64;
    this.currentAbsolute = this.pending.row;
    if (this.pending.changesVoice) {
      if (this.pending.previous) this.dispose(this.pending.previous);
      this.voice = this.pending.next;
    }
    this.pending = null;
  }

  private rowDuration(row: number): number {
    return row === 0 ? rowStartSeconds(1, this.tempo) : 15 / this.tempo;
  }

  private pump(): void {
    const now = this.audio.currentTime;
    if (this.pending && this.pending.time <= now) this.commit();
    if (this.pending) return;
    const time = this.nextTime;
    if (time + 15 / this.tempo < now) {
      throw new Error("Playback was interrupted by browser timing delays. Press Play to restart.");
    }
    if (time <= now + 0.045) {
      const row = this.nextRow++;
      const scheduledTime = Math.max(time, now);
      this.schedule(row, scheduledTime);
      this.nextTime = scheduledTime + this.rowDuration(row);
      if (time <= now) this.commit();
    }
  }
}
