// @vitest-environment happy-dom
import { afterEach, expect, test, vi } from "vitest";

const harness = vi.hoisted(() => ({
  saved: null as unknown,
  eventAt: null as null | ((row: number, absolute: number) => unknown),
  stop: vi.fn(),
  refresh: vi.fn(),
  absolute: null as number | null,
  frame: null as null | (() => void),
}));

vi.mock("../src/audio", async importOriginal => {
  const original = await importOriginal<typeof import("../src/audio")>();
  return { ...original, quantizeForAudition: async () => Int8Array.of(1), audioBufferFor: () => ({}) };
});
vi.mock("../src/grid-file", () => ({ readGridFile: async () => "", compressGridFile: vi.fn() }));
vi.mock("../src/storage", () => ({
  GRID_STORAGE_KEY: "test-grid", deserializeGrid: () => harness.saved, serializeGrid: vi.fn(),
}));
vi.mock("../src/live-preview", () => ({
  LivePreview: class {
    constructor(_audio: unknown, _tempo: number, _samples: unknown, eventAt: (row: number, absolute: number) => unknown) {
      harness.eventAt = eventAt;
    }
    start() {}
    stop = harness.stop;
    refresh = harness.refresh;
    absolutePositionAt() { return harness.absolute; }
    setTempo() {}
    setSample() {}
  },
}));

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.resetModules();
  document.body.innerHTML = "";
});

test("plays from the selected song position, follows the order and applies live edits", async () => {
  harness.eventAt = null;
  harness.stop.mockClear();
  harness.refresh.mockClear();
  harness.absolute = null;
  document.body.innerHTML = '<div id="app"></div>';
  const a = { id: "p1", name: "Break", cells: [Array(64).fill(false), Array(64).fill(false)], stops: Array(64).fill(false) };
  const b = { id: "p2", name: "Fill", cells: [Array(64).fill(false), Array(64).fill(false)], stops: Array(64).fill(false) };
  a.cells[0][63] = true;
  b.cells[1][0] = true;
  b.stops[3] = true;
  const source = { duration: 0.1 } as AudioBuffer;
  harness.saved = { name: "Song", tempo: 125, samples: [
    { id: "one", name: "one", period: 214, source }, { id: "two", name: "two", period: 214, source },
  ], cells: b.cells, stops: b.stops, patterns: [a, b], order: ["p1", "p2", "p1"], selectedPattern: "p2", songStart: 1 };
  vi.stubGlobal("AudioContext", class { state = "running"; currentTime = 0; async resume() {} });
  vi.stubGlobal("requestAnimationFrame", (callback: () => void) => { harness.frame = callback; return 1; });
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
  await import("../src/main");
  const input = document.querySelector<HTMLInputElement>("#grid-file")!;
  Object.defineProperty(input, "files", { configurable: true, value: [new File([""], "song.modstep")] });
  input.dispatchEvent(new Event("change", { bubbles: true }));
  await vi.waitFor(() => expect(document.querySelectorAll("[data-sample-note]")).toHaveLength(2));
  expect(document.querySelector<HTMLInputElement>('[name="song-start"]:checked')?.value).toBe("1");
  document.querySelector<HTMLButtonElement>("#play-song")!.click();
  await vi.waitFor(() => expect(harness.eventAt).not.toBeNull());
  expect(harness.eventAt!(0, 0)).toEqual({ sampleId: "two", offset: 0 });
  expect(harness.eventAt!(3, 3)).toEqual({ cut: true });
  expect(harness.eventAt!(63, 127)).toEqual({ sampleId: "one", offset: 0 });
  expect(harness.eventAt!(0, 192)).toEqual({ sampleId: "two", offset: 0 });
  harness.absolute = 0;
  harness.frame!();
  expect(document.querySelector('[data-song-position="1"]')?.classList.contains("playing")).toBe(true);
  expect(document.querySelector('[data-row="0"][data-sample="1"]')?.classList.contains("current")).toBe(true);

  document.querySelector<HTMLButtonElement>('[data-row="0"][data-sample="1"]')!.click();
  expect(harness.refresh).toHaveBeenCalled();
  expect(harness.eventAt!(0, 0)).toBeNull();
  const select = document.querySelector<HTMLSelectElement>("#pattern-select")!;
  select.value = "p1";
  select.dispatchEvent(new Event("change", { bubbles: true }));
  expect(harness.stop).not.toHaveBeenCalled();
  harness.absolute = 127;
  harness.frame!();
  expect(document.querySelector('[data-song-position="2"]')?.classList.contains("playing")).toBe(true);
  expect(document.querySelector('[data-row="63"][data-sample="0"]')?.classList.contains("current")).toBe(true);
  document.querySelector<HTMLButtonElement>("#play-song")!.click();
  expect(harness.stop).toHaveBeenCalledOnce();
});

test("edits pattern names and song positions without losing other patterns when a sample is removed", async () => {
  document.body.innerHTML = '<div id="app"></div>';
  const cells = [Array(64).fill(false), Array(64).fill(false)];
  cells[0][0] = true;
  const source = { duration: 0.1 } as AudioBuffer;
  harness.saved = { name: "Song", tempo: 125, samples: [
    { id: "one", name: "one", period: 214, source }, { id: "two", name: "two", period: 214, source },
  ], cells, stops: Array(64).fill(false) };
  vi.stubGlobal("requestAnimationFrame", vi.fn(() => 1));
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
  vi.spyOn(window, "confirm").mockReturnValue(true);
  await import("../src/main");
  const input = document.querySelector<HTMLInputElement>("#grid-file")!;
  Object.defineProperty(input, "files", { configurable: true, value: [new File([""], "song.modstep")] });
  input.dispatchEvent(new Event("change", { bubbles: true }));
  await vi.waitFor(() => expect(document.querySelectorAll("[data-sample-note]")).toHaveLength(2));
  document.querySelector<HTMLButtonElement>("#add-pattern")!.click();
  const name = document.querySelector<HTMLInputElement>("#pattern-name")!;
  name.value = "Fill";
  name.dispatchEvent(new Event("input", { bubbles: true }));
  name.dispatchEvent(new Event("change", { bubbles: true }));
  expect(document.querySelector<HTMLSelectElement>('[data-order-index="1"]')?.selectedOptions[0].textContent).toBe("Fill");
  document.querySelector<HTMLButtonElement>('[data-sample="0"][data-row="1"]')!.click();
  document.querySelector<HTMLButtonElement>("#add-song-position")!.click();
  document.querySelector<HTMLButtonElement>('[data-move-song="2"][data-direction="-1"]')!.click();
  expect([...document.querySelectorAll<HTMLSelectElement>("[data-order-index]")].map(select => select.selectedOptions[0].textContent))
    .toEqual(["Pattern 1", "Fill", "Fill"]);
  document.querySelector<HTMLButtonElement>('[data-remove="one"]')!.click();
  expect(document.querySelectorAll("[data-sample-note]")).toHaveLength(1);
  const select = document.querySelector<HTMLSelectElement>("#pattern-select")!;
  select.value = select.options[0].value;
  select.dispatchEvent(new Event("change", { bubbles: true }));
  expect(document.querySelectorAll("[data-sample-note]")).toHaveLength(1);
  expect(document.querySelectorAll('[data-sample="0"].on')).toHaveLength(0);
  expect(document.querySelectorAll("[data-order-index]")).toHaveLength(3);
});

test("clones the shown pattern independently and cancels without changing the song", async () => {
  document.body.innerHTML = '<div id="app"></div>';
  const cells = [Array(64).fill(false), Array(64).fill(false)];
  const stops = Array(64).fill(false);
  cells[0][0] = cells[1][0] = cells[1][10] = true;
  stops[0] = stops[5] = true;
  const source = { duration: 0.1 } as AudioBuffer;
  harness.saved = { name: "Song", tempo: 125, samples: [
    { id: "one", name: "one", period: 214, source }, { id: "two", name: "two", period: 214, source },
  ], cells, stops, patterns: [{ id: "p1", name: "Break", cells, stops }], order: ["p1"], selectedPattern: "p1" };
  vi.stubGlobal("requestAnimationFrame", vi.fn(() => 1));
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
  await import("../src/main");
  const file = document.querySelector<HTMLInputElement>("#grid-file")!;
  Object.defineProperty(file, "files", { configurable: true, value: [new File([""], "song.modstep")] });
  file.dispatchEvent(new Event("change", { bubbles: true }));
  await vi.waitFor(() => expect(document.querySelectorAll("[data-sample-note]")).toHaveLength(2));

  document.querySelector<HTMLButtonElement>("#clone-pattern")!.click();
  const cloneName = document.querySelector<HTMLInputElement>("#clone-name")!;
  expect(cloneName.value).toBe("Break");
  expect(document.activeElement).toBe(cloneName);
  cloneName.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  expect(document.querySelector("#clone-form")).toBeNull();
  expect(document.querySelectorAll("#pattern-select option")).toHaveLength(1);
  expect(document.querySelectorAll("[data-order-index]")).toHaveLength(1);

  document.querySelector<HTMLButtonElement>("#clone-pattern")!.click();
  const input = document.querySelector<HTMLInputElement>("#clone-name")!;
  input.value = "Break variation";
  input.dispatchEvent(new Event("input", { bubbles: true }));
  document.querySelector<HTMLFormElement>("#clone-form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  expect(document.querySelector<HTMLInputElement>("#pattern-name")!.value).toBe("Break variation");
  expect(document.querySelectorAll("#pattern-select option")).toHaveLength(2);
  expect(document.querySelectorAll("[data-order-index]")).toHaveLength(2);
  expect(document.querySelector('[data-sample="1"][data-row="0"]')?.classList.contains("overridden")).toBe(true);
  expect(document.querySelector('[data-stop][data-row="0"]')?.classList.contains("overridden")).toBe(true);
  expect(document.querySelector('[data-sample="1"][data-row="10"]')?.getAttribute("aria-pressed")).toBe("true");
  document.querySelector<HTMLButtonElement>('[data-sample="1"][data-row="10"]')!.click();
  document.querySelector<HTMLButtonElement>('[data-stop][data-row="5"]')!.click();

  const select = document.querySelector<HTMLSelectElement>("#pattern-select")!;
  select.value = "p1";
  select.dispatchEvent(new Event("change", { bubbles: true }));
  expect(document.querySelector('[data-sample="1"][data-row="10"]')?.getAttribute("aria-pressed")).toBe("true");
  expect(document.querySelector('[data-stop][data-row="5"]')?.getAttribute("aria-pressed")).toBe("true");
  document.querySelector<HTMLButtonElement>('[data-sample="0"][data-row="1"]')!.click();
  const cloned = document.querySelector<HTMLSelectElement>("#pattern-select")!;
  cloned.value = cloned.options[1].value;
  cloned.dispatchEvent(new Event("change", { bubbles: true }));
  expect(document.querySelector('[data-sample="0"][data-row="1"]')?.getAttribute("aria-pressed")).toBe("false");
  expect(document.querySelector('[data-sample="1"][data-row="10"]')?.getAttribute("aria-pressed")).toBe("false");
  expect(document.querySelector('[data-stop][data-row="5"]')?.getAttribute("aria-pressed")).toBe("false");
});

test("edits pitch live, blocks invalid export, and clones matching invalid notes across patterns", async () => {
  harness.eventAt = null;
  harness.stop.mockClear();
  harness.refresh.mockClear();
  document.body.innerHTML = '<div id="app"></div>';
  const cellsA = [Array(64).fill(false), Array(64).fill(false)];
  const cellsB = [Array(64).fill(false), Array(64).fill(false)];
  const pitchesA = [Array(64).fill(0), Array(64).fill(0)];
  const pitchesB = [Array(64).fill(0), Array(64).fill(0)];
  cellsA[0][1] = cellsB[0][2] = cellsB[1][2] = true;
  pitchesB[0][2] = 12;
  const a = { id: "a", name: "A", cells: cellsA, pitches: pitchesA, stops: Array(64).fill(false) };
  const b = { id: "b", name: "B", cells: cellsB, pitches: pitchesB, stops: Array(64).fill(false) };
  const source = { duration: 0.1 } as AudioBuffer;
  harness.saved = { name: "Song", tempo: 125, samples: [
    { id: "one", name: "one", period: 214, source }, { id: "two", name: "two", period: 214, source },
  ], cells: cellsA, stops: a.stops, patterns: [a, b], order: ["a", "b"], selectedPattern: "a", songStart: 0 };
  vi.stubGlobal("AudioContext", class { state = "running"; currentTime = 0; async resume() {} });
  vi.stubGlobal("requestAnimationFrame", vi.fn(() => 1));
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
  await import("../src/main");
  const input = document.querySelector<HTMLInputElement>("#grid-file")!;
  Object.defineProperty(input, "files", { configurable: true, value: [new File([""], "song.modstep")] });
  input.dispatchEvent(new Event("change", { bubbles: true }));
  await vi.waitFor(() => expect(document.querySelectorAll("[data-sample-note]")).toHaveLength(2));
  expect(document.querySelector<HTMLButtonElement>("#export")!.disabled).toBe(true);
  document.querySelector<HTMLButtonElement>("#play-song")!.click();
  await vi.waitFor(() => expect(harness.eventAt).not.toBeNull());
  const cell = document.querySelector<HTMLButtonElement>('[data-sample="0"][data-row="1"]')!;
  cell.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
  const select = document.querySelector<HTMLSelectElement>("#pitch-offset")!;
  select.value = "12";
  select.dispatchEvent(new Event("change", { bubbles: true }));
  expect(harness.eventAt!(1, 1)).toEqual({ sampleId: "one", offset: 12 });
  expect(harness.refresh).toHaveBeenCalled();
  expect(harness.stop).not.toHaveBeenCalled();
  const red = document.querySelector<HTMLButtonElement>('[data-sample="0"][data-row="1"]')!;
  expect(red.classList.contains("invalid-pitch")).toBe(true);
  expect(red.title).toContain("beyond the MOD range");
  expect(red.textContent).toBe("+12");
  document.querySelector<HTMLButtonElement>("#fix-pitch")!.click();
  expect(document.querySelector("#fix-clone")?.textContent).toContain("B-2");
  document.querySelector<HTMLButtonElement>("#cancel-pitch-fix")!.click();
  expect(document.querySelector("#fix-pitch")).not.toBeNull();
  document.querySelector<HTMLButtonElement>("#fix-pitch")!.click();
  document.querySelector<HTMLButtonElement>("#fix-clone")!.click();
  expect(harness.stop).toHaveBeenCalled();
  expect(document.querySelectorAll("[data-sample-note]")).toHaveLength(3);
  expect(document.querySelector<HTMLButtonElement>("#export")!.disabled).toBe(false);
  expect(a.cells[1][1]).toBe(true);
  expect(b.cells[1][2]).toBe(true);
  expect(b.cells[0][2]).toBe(false);
  expect(b.cells[2][2]).toBe(true);
  expect(b.pitches[1][2]).toBe(12);
  expect(document.querySelector('[data-sample="1"][data-row="1"]')?.textContent).toBe("+12");
});

test("fixes the base note for all selected pitches and preserves cloned-pattern offsets", async () => {
  document.body.innerHTML = '<div id="app"></div>';
  const cells = [Array(64).fill(false)];
  const pitches = [Array(64).fill(0)];
  cells[0][0] = true;
  pitches[0][0] = 12;
  const pattern = { id: "a", name: "A", cells, pitches, stops: Array(64).fill(false) };
  harness.saved = { name: "Song", tempo: 125, samples: [
    { id: "one", name: "one", period: 214, source: { duration: 0.1 } as AudioBuffer },
  ], cells, stops: pattern.stops, patterns: [pattern], order: ["a"], selectedPattern: "a" };
  vi.stubGlobal("requestAnimationFrame", vi.fn(() => 1));
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
  await import("../src/main");
  const file = document.querySelector<HTMLInputElement>("#grid-file")!;
  Object.defineProperty(file, "files", { configurable: true, value: [new File([""], "song.modstep")] });
  file.dispatchEvent(new Event("change", { bubbles: true }));
  await vi.waitFor(() => expect(document.querySelectorAll("[data-sample-note]")).toHaveLength(1));
  document.querySelector<HTMLButtonElement>('[data-sample="0"][data-row="0"]')!
    .dispatchEvent(new KeyboardEvent("keydown", { key: "F10", shiftKey: true, bubbles: true, cancelable: true }));
  document.querySelector<HTMLButtonElement>("#fix-pitch")!.click();
  expect(document.querySelector("#fix-base")?.textContent).toContain("B-2");
  document.querySelector<HTMLButtonElement>("#fix-base")!.click();
  expect(document.querySelector<HTMLOptionElement>('[data-sample-note="one"] option[selected]')!.value).toBe("226");
  expect(document.querySelector<HTMLButtonElement>("#export")!.disabled).toBe(false);
  document.querySelector<HTMLButtonElement>("#clone-pattern")!.click();
  document.querySelector<HTMLFormElement>("#clone-form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  expect(document.querySelector('[data-sample="0"][data-row="0"]')?.textContent).toBe("+12");
  document.querySelector<HTMLButtonElement>('[data-sample="0"][data-row="0"]')!.click();
  const select = document.querySelector<HTMLSelectElement>("#pattern-select")!;
  select.value = "a";
  select.dispatchEvent(new Event("change", { bubbles: true }));
  expect(document.querySelector('[data-sample="0"][data-row="0"]')?.textContent).toBe("+12");
});

test("offers an extreme-note clone that fixes notes from other patterns", async () => {
  document.body.innerHTML = '<div id="app"></div>';
  const a = { id: "a", name: "A", cells: [Array(64).fill(false)], pitches: [Array(64).fill(0)], stops: Array(64).fill(false) };
  const b = { id: "b", name: "B", cells: [Array(64).fill(false)], pitches: [Array(64).fill(0)], stops: Array(64).fill(false) };
  a.cells[0][1] = b.cells[0][2] = true;
  a.pitches[0][1] = 6;
  b.pitches[0][2] = 12;
  harness.saved = { name: "Song", tempo: 125, samples: [
    { id: "one", name: "one", period: 143, source: { duration: 0.1 } as AudioBuffer },
  ], cells: a.cells, stops: a.stops, patterns: [a, b], order: ["a"], selectedPattern: "a" };
  vi.stubGlobal("requestAnimationFrame", vi.fn(() => 1));
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
  await import("../src/main");
  const file = document.querySelector<HTMLInputElement>("#grid-file")!;
  Object.defineProperty(file, "files", { configurable: true, value: [new File([""], "song.modstep")] });
  file.dispatchEvent(new Event("change", { bubbles: true }));
  await vi.waitFor(() => expect(document.querySelectorAll("[data-sample-note]")).toHaveLength(1));
  document.querySelector<HTMLButtonElement>('[data-sample="0"][data-row="1"]')!
    .dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
  document.querySelector<HTMLButtonElement>("#fix-pitch")!.click();
  expect(document.querySelector("#fix-clone")?.textContent).toContain("F-3");
  expect(document.querySelector("#fix-clone-all")?.textContent).toContain("B-2");
  document.querySelector<HTMLButtonElement>("#fix-clone-all")!.click();
  expect(document.querySelectorAll("[data-sample-note]")).toHaveLength(2);
  expect(document.querySelector<HTMLButtonElement>("#export")!.disabled).toBe(false);
  expect(a.cells[1][1]).toBe(true);
  expect(b.cells[1][2]).toBe(true);
  expect(a.pitches[1][1]).toBe(6);
  expect(b.pitches[1][2]).toBe(12);
});

test("updates the sample-wide offset live, flags unsupported sample notes and requires a fix before saving", async () => {
  harness.eventAt = null;
  harness.stop.mockClear();
  harness.refresh.mockClear();
  document.body.innerHTML = '<div id="app"></div>';
  const cells = [Array(64).fill(false)];
  const pitches = [Array(64).fill(0)];
  cells[0][1] = true;
  pitches[0][1] = -2;
  const pattern = { id: "a", name: "A", cells, pitches, stops: Array(64).fill(false) };
  harness.saved = { name: "Song", tempo: 125, samples: [
    { id: "one", name: "one", period: 180, source: { duration: 0.1 } as AudioBuffer },
  ], cells, stops: pattern.stops, patterns: [pattern], order: ["a"], selectedPattern: "a" };
  vi.stubGlobal("AudioContext", class { state = "running"; currentTime = 0; async resume() {} });
  vi.stubGlobal("requestAnimationFrame", vi.fn(() => 1));
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
  await import("../src/main");
  const file = document.querySelector<HTMLInputElement>("#grid-file")!;
  Object.defineProperty(file, "files", { configurable: true, value: [new File([""], "song.modstep")] });
  file.dispatchEvent(new Event("change", { bubbles: true }));
  await vi.waitFor(() => expect(document.querySelectorAll("[data-sample-offset]")).toHaveLength(1));
  document.querySelector<HTMLButtonElement>("#play")!.click();
  await vi.waitFor(() => expect(harness.eventAt).not.toBeNull());
  const offset = document.querySelector<HTMLSelectElement>('[data-sample-offset="one"]')!;
  offset.value = "12";
  offset.dispatchEvent(new Event("change", { bubbles: true }));
  expect(harness.eventAt!(1, 1)).toEqual({ sampleId: "one", offset: 10 });
  expect(harness.refresh).toHaveBeenCalled();
  expect(harness.stop).not.toHaveBeenCalled();
  expect(document.querySelector('[data-sample="0"][data-row="1"]')?.classList.contains("invalid-pitch")).toBe(true);
  expect(document.querySelector('[data-sample-note="one"] option[selected]')?.textContent).toContain("D#3 · 19,705 Hz (OUT OF RANGE)");
  expect(document.querySelector<HTMLButtonElement>("#save-grid")!.disabled).toBe(true);
  expect(document.querySelector<HTMLButtonElement>("#export")!.disabled).toBe(true);
  const note = document.querySelector<HTMLSelectElement>('[data-sample-note="one"]')!;
  note.value = "226";
  note.dispatchEvent(new Event("change", { bubbles: true }));
  expect(document.querySelector<HTMLButtonElement>("#save-grid")!.disabled).toBe(false);
  expect(document.querySelector<HTMLButtonElement>("#export")!.disabled).toBe(false);
  expect(harness.stop).not.toHaveBeenCalled();
});
