// @vitest-environment happy-dom
import { expect, test } from "vitest";
import { render, updatePlayhead, type ViewState } from "../src/view";

test("shows each sample's own note and keeps note focus on redraw", () => {
  const root = document.createElement("div");
  document.body.append(root);
  const state: ViewState = {
    name: "ModStep",
    stops: Array(64).fill(false),
    samples: [
      { id: "bass", name: "bass", source: { duration: 1 } as AudioBuffer, period: 428 },
      { id: "cymbal", name: "cymbal", source: { duration: 1 } as AudioBuffer, period: 113 },
    ],
    cells: [Array<boolean>(64).fill(false), Array<boolean>(64).fill(false)],
    tempo: 125,
    playing: false,
    importing: false,
    currentRow: null,
    error: "",
    status: "",
  };
  render(root, state);
  expect(root.querySelector<HTMLOptionElement>('[data-sample-note="bass"] option[selected]')?.value).toBe("428");
  const cymbal = root.querySelector<HTMLSelectElement>('[data-sample-note="cymbal"]')!;
  expect(cymbal.querySelector<HTMLOptionElement>("option[selected]")?.value).toBe("113");
  cymbal.focus();
  state.samples[1].period = 214;
  render(root, state);
  expect(root.querySelector<HTMLOptionElement>('[data-sample-note="bass"] option[selected]')?.value).toBe("428");
  expect(root.querySelector<HTMLOptionElement>('[data-sample-note="cymbal"] option[selected]')?.value).toBe("214");
  expect(document.activeElement).toBe(root.querySelector('[data-sample-note="cymbal"]'));
  root.remove();
});

test("labels the 64 positions from 00 to 63 without changing their indices", () => {
  const root = document.createElement("div");
  const state: ViewState = {
    name: "ModStep",
    stops: Array(64).fill(false),
    samples: [{ id: "one", name: "sample", source: { duration: 0.1 } as AudioBuffer, period: 214 }],
    cells: [Array<boolean>(64).fill(false)],
    tempo: 125,
    playing: false,
    importing: false,
    currentRow: 0,
    error: "",
    status: "",
  };
  render(root, state);
  const labels = root.querySelectorAll(".step-number");
  expect(labels).toHaveLength(64);
  expect(labels[0].textContent).toBe("00");
  expect(labels[63].textContent).toBe("63");
  expect(root.querySelector('[data-sample="0"][data-row="0"]')?.getAttribute("aria-label")).toContain("position 00:");
  expect(root.querySelector("#position")?.textContent).toBe("Position 00 / 63");
  updatePlayhead(root, 0, 63);
  expect(root.querySelector("#position")?.textContent).toBe("Position 63 / 63");
});

test("marks timing columns consistently across sample and stop rows", () => {
  const root = document.createElement("div");
  const state: ViewState = {
    name: "ModStep", samples: [{ id: "one", name: "sample", source: { duration: 1 } as AudioBuffer, period: 214 }],
    cells: [Array(64).fill(false)], stops: Array(64).fill(false), tempo: 125,
    playing: false, importing: false, currentRow: null, error: "", status: "",
  };
  state.cells[0][16] = true;
  state.stops[16] = true;
  render(root, state);
  for (const [accent, positions] of [
    ["bar", [0, 16, 32, 48]],
    ["half-bar", [8, 24, 40, 56]],
    ["beat-cell", [4, 12, 20, 28, 36, 44, 52, 60]],
  ] as const) {
    for (const selector of ['[data-sample="0"]', "[data-stop]"]) {
      const actual = Array.from(root.querySelectorAll<HTMLElement>(`${selector}.${accent}`), cell => Number(cell.dataset.row));
      expect(actual).toEqual(positions);
    }
  }
  expect(root.querySelector('[data-sample="0"][data-row="16"]')?.classList.contains("on")).toBe(true);
  expect(root.querySelector('[data-stop][data-row="16"]')?.classList.contains("overridden")).toBe(true);
});

test("shows the current export size or an actionable reason it is unavailable", () => {
  const root = document.createElement("div");
  const state: ViewState = {
    name: "ModStep",
    stops: Array(64).fill(false),
    samples: [], cells: [], tempo: 125, playing: false, importing: false,
    currentRow: null, error: "", status: "",
  };
  render(root, state, { bytes: 12346, message: "" });
  expect(root.querySelector(".export-controls")?.textContent).toContain("12,346 bytes");
  render(root, state, { bytes: null, message: "Import at least one audio sample first." });
  expect(root.querySelector(".export-size")?.textContent).toBe("Import at least one audio sample first.");
});

test("keeps the scrolled position and focused step when the pattern redraws", () => {
  const root = document.createElement("div");
  document.body.append(root);
  const state: ViewState = {
    name: "ModStep",
    stops: Array(64).fill(false),
    samples: [{ id: "one", name: "sample", source: { duration: 0.1 } as AudioBuffer, period: 214 }],
    cells: [Array<boolean>(64).fill(false)],
    tempo: 125,
    playing: false,
    importing: false,
    currentRow: null,
    error: "",
    status: "",
  };
  render(root, state);
  const grid = root.querySelector<HTMLElement>(".grid-scroll")!;
  grid.scrollLeft = 1000;
  root.querySelector<HTMLButtonElement>('[data-sample="0"][data-row="30"]')!.focus();
  state.cells[0][30] = true;
  render(root, state);
  const button = root.querySelector<HTMLButtonElement>('[data-sample="0"][data-row="30"]')!;
  expect(root.querySelector<HTMLElement>(".grid-scroll")!.scrollLeft).toBe(1000);
  expect(document.activeElement).toBe(button);
  expect(button.getAttribute("aria-pressed")).toBe("true");
  root.remove();
});

test("renders escaped grid names and preserves the name selection on redraw", () => {
  const root = document.createElement("div");
  document.body.append(root);
  const state: ViewState = {
    name: 'Café "Jam" <3', samples: [], cells: [], stops: Array(64).fill(false), tempo: 125, playing: false,
    importing: false, currentRow: null, error: "", status: "",
  };
  render(root, state);
  const input = root.querySelector<HTMLInputElement>("#grid-name")!;
  expect(input.value).toBe(state.name);
  input.focus();
  input.setSelectionRange(2, 5);
  render(root, state);
  const replacement = root.querySelector<HTMLInputElement>("#grid-name")!;
  expect(document.activeElement).toBe(replacement);
  expect([replacement.selectionStart, replacement.selectionEnd]).toEqual([2, 5]);
  root.remove();
});

test("shows stops after samples, marks overridden stops and preserves focus", () => {
  const root = document.createElement("div");
  document.body.append(root);
  const state: ViewState = {
    name: "ModStep", samples: [{ id: "a", name: "a", source: { duration: 1 } as AudioBuffer, period: 214 }],
    cells: [Array(64).fill(false)], stops: Array(64).fill(false), tempo: 125,
    playing: false, importing: false, currentRow: null, error: "", status: "",
  };
  state.stops[1] = state.stops[2] = true;
  state.cells[0][2] = true;
  render(root, state);
  const stop = root.querySelector<HTMLButtonElement>('[data-stop][data-row="1"]')!;
  const overridden = root.querySelector<HTMLButtonElement>('[data-stop][data-row="2"]')!;
  expect(root.querySelectorAll("[data-stop]")).toHaveLength(64);
  expect(stop.textContent).toBe("X");
  expect(overridden.textContent).toBe("–");
  expect(overridden.getAttribute("aria-label")).toContain("overridden by sample 1");
  expect(root.querySelector(".sequencer")!.lastElementChild?.hasAttribute("data-stop")).toBe(true);
  stop.focus();
  render(root, state);
  expect(document.activeElement).toBe(root.querySelector('[data-stop][data-row="1"]'));
  updatePlayhead(root, null, 1);
  expect(root.querySelector('[data-stop][data-row="1"]')?.classList.contains("current")).toBe(true);
  root.remove();
});

test("provides per-sample audition buttons and preserves their focus and active state", () => {
  const root = document.createElement("div");
  document.body.append(root);
  const state: ViewState = {
    name: "ModStep", samples: [{ id: "one", name: "piano", source: { duration: 1 } as AudioBuffer, period: 214 }],
    cells: [Array(64).fill(false)], stops: Array(64).fill(false), tempo: 125,
    playing: false, importing: false, currentRow: null, error: "", status: "",
  };
  render(root, state);
  const original = root.querySelector<HTMLButtonElement>('[data-audition="original"]')!;
  expect(original.textContent).toBe("Play Original");
  expect(root.querySelector('[data-audition="resampled"]')?.textContent).toBe("Play Resampled");
  original.focus();
  state.audition = { id: "one", mode: "original" };
  render(root, state);
  expect(document.activeElement).toBe(root.querySelector('[data-audition="original"]'));
  expect(document.activeElement?.textContent).toBe("Stop Original");
  expect(document.activeElement?.getAttribute("aria-label")).toBe("Stop original piano");
  root.remove();
});
