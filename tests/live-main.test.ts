// @vitest-environment happy-dom
import { afterEach, expect, test, vi } from "vitest";

const harness = vi.hoisted(() => ({
  jobs: [] as { period: number; fineTune: number; resolve: (value: Int8Array | null) => void }[],
  saved: null as unknown,
  players: [] as { tempo: number; samples: Map<string, { period: number }>; setTempo: ReturnType<typeof vi.fn>;
    setSample: ReturnType<typeof vi.fn>; stop: ReturnType<typeof vi.fn> }[],
}));

vi.mock("../src/audio", async importOriginal => {
  const original = await importOriginal<typeof import("../src/audio")>();
  return {
    ...original,
    quantizeForAudition: (_source: AudioBuffer, period: number, _cancelled: () => boolean, fineTune = 0) => new Promise<Int8Array | null>(resolve => {
      harness.jobs.push({ period, fineTune, resolve });
    }),
    audioBufferFor: (_context: AudioContext, pcm: Int8Array) => ({ length: pcm.length }),
  };
});

vi.mock("../src/sequence", () => ({
  measureSequence: () => 1234,
  prepareSamples: vi.fn(),
  compileSequence: vi.fn(),
}));

vi.mock("../src/grid-file", () => ({ readGridFile: async () => "", compressGridFile: vi.fn() }));
vi.mock("../src/storage", () => ({
  GRID_STORAGE_KEY: "test-grid",
  deserializeGrid: () => harness.saved,
  serializeGrid: vi.fn(),
}));
vi.mock("../src/live-preview", () => ({
  LivePreview: class {
    setTempo = vi.fn();
    setSample = vi.fn();
    stop = vi.fn();
    constructor(_audio: AudioContext, public tempo: number, public samples: Map<string, { period: number }>) {
      harness.players.push(this);
    }
    start() {}
    positionAt() { return null; }
    refresh() {}
  },
}));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
  document.body.innerHTML = "";
});

test("keeps playback running and rejects stale note conversions during preparation and playback", async () => {
  harness.jobs.length = 0;
  harness.players.length = 0;
  document.body.innerHTML = '<div id="app"></div>';
  const source = { duration: 1 } as AudioBuffer;
  harness.saved = {
    name: "test", tempo: 125, stops: Array(64).fill(false), cells: [Array(64).fill(false), Array(64).fill(false)],
    samples: [{ id: "a", name: "a", period: 214, source }, { id: "b", name: "b", period: 214, source }],
  };
  class AudioContextMock {
    state = "running";
    currentTime = 0;
    async resume() {}
  }
  vi.stubGlobal("AudioContext", AudioContextMock);
  vi.stubGlobal("requestAnimationFrame", vi.fn(() => 1));
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
  await import("../src/main");
  const fileInput = document.querySelector<HTMLInputElement>("#grid-file")!;
  Object.defineProperty(fileInput, "files", { configurable: true, value: [new File([""], "grid.modstep")] });
  fileInput.dispatchEvent(new Event("change", { bubbles: true }));
  await vi.waitFor(() => expect(document.querySelectorAll("[data-sample-note]")).toHaveLength(2));
  document.querySelector<HTMLButtonElement>("#play")!.click();
  await vi.waitFor(() => expect(harness.jobs).toHaveLength(1));
  harness.jobs[0].resolve(Int8Array.of(1));
  await vi.waitFor(() => expect(harness.jobs).toHaveLength(2));

  const changeNote = (period: string) => {
    const select = document.querySelector<HTMLSelectElement>('[data-sample-note="a"]')!;
    select.value = period;
    select.dispatchEvent(new Event("change", { bubbles: true }));
  };
  const changeFineTune = (value: string) => {
    const input = document.querySelector<HTMLInputElement>('[data-sample-fine-tune="a"]')!;
    input.value = value;
    input.dispatchEvent(new Event("change", { bubbles: true }));
  };
  changeNote("428");
  changeFineTune("-175");
  const tempo = document.querySelector<HTMLInputElement>("#tempo")!;
  tempo.value = "180";
  tempo.dispatchEvent(new Event("change", { bubbles: true }));
  expect(document.querySelector("#play")?.textContent).toContain("Stop");
  harness.jobs[1].resolve(Int8Array.of(2));
  await vi.waitFor(() => expect(harness.jobs).toHaveLength(3));
  expect(harness.jobs[2].period).toBe(428);
  expect(harness.jobs[2].fineTune).toBe(-175);
  harness.jobs[2].resolve(Int8Array.of(3));
  await vi.waitFor(() => expect(harness.players).toHaveLength(1));
  const player = harness.players[0];
  expect(player.tempo).toBe(180);
  expect(player.samples.get("a")?.period).toBe(428);
  expect(player.stop).not.toHaveBeenCalled();

  changeNote("113");
  changeNote("214");
  expect(harness.jobs).toHaveLength(5);
  harness.jobs[4].resolve(Int8Array.of(4));
  await vi.waitFor(() => expect(player.setSample).toHaveBeenCalledTimes(1));
  harness.jobs[3].resolve(Int8Array.of(5));
  await Promise.resolve();
  expect(player.setSample).toHaveBeenCalledTimes(1);
  expect(player.setSample.mock.calls[0][1].period).toBe(214);
  changeFineTune("100");
  changeFineTune("-100");
  expect(harness.jobs.slice(5).map(job => job.fineTune)).toEqual([100, -100]);
  harness.jobs[6].resolve(Int8Array.of(6));
  await vi.waitFor(() => expect(player.setSample).toHaveBeenCalledTimes(2));
  harness.jobs[5].resolve(Int8Array.of(7));
  await Promise.resolve();
  expect(player.setSample).toHaveBeenCalledTimes(2);
  changeFineTune("1201");
  expect(document.querySelector(".alert")?.textContent).toContain("-1200 to +1200");
  expect(harness.jobs).toHaveLength(7);
  const invalidTempo = document.querySelector<HTMLInputElement>("#tempo")!;
  invalidTempo.value = "0";
  invalidTempo.dispatchEvent(new Event("change", { bubbles: true }));
  expect(document.querySelector(".alert")?.textContent).toContain("between 32 and 255");
  expect(player.setTempo).not.toHaveBeenCalled();
  expect(player.stop).not.toHaveBeenCalled();
  const updatedTempo = document.querySelector<HTMLInputElement>("#tempo")!;
  updatedTempo.value = "240";
  updatedTempo.dispatchEvent(new Event("change", { bubbles: true }));
  expect(player.setTempo).toHaveBeenCalledWith(240);
  expect(player.stop).not.toHaveBeenCalled();
  document.querySelector<HTMLButtonElement>("#play")!.click();
});
