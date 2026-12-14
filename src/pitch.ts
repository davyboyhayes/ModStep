import { PROTRACKER_PERIODS } from "./mod";

const NAMES = ["C-", "C#", "D-", "D#", "E-", "F-", "F#", "G-", "G#", "A-", "A#", "B-"];

function baseIndex(period: number): number {
  const index = PROTRACKER_PERIODS.findIndex(value => value === period);
  if (index < 0) throw new Error("Choose a supported ProTracker base note.");
  return index;
}

export function validOffset(offset: number): boolean {
  return Number.isInteger(offset) && offset >= -12 && offset <= 12;
}

function validCombinedOffset(offset: number): boolean {
  return Number.isInteger(offset) && offset >= -24 && offset <= 24;
}

export function pitchPeriod(basePeriod: number, offset: number): number | null {
  if (!validCombinedOffset(offset)) throw new Error("Combined pitch adjustment must be a whole number from -24 to +24.");
  return PROTRACKER_PERIODS[baseIndex(basePeriod) + offset] ?? null;
}

export function pitchName(basePeriod: number, offset: number): string {
  if (!validCombinedOffset(offset)) throw new Error("Combined pitch adjustment must be a whole number from -24 to +24.");
  const index = baseIndex(basePeriod) + offset;
  const semitone = ((index % 12) + 12) % 12;
  return `${NAMES[semitone]}${Math.floor(index / 12) + 1}`;
}

export function pitchRate(basePeriod: number, offset: number): number {
  const period = pitchPeriod(basePeriod, offset);
  return period === null ? 3546895 / basePeriod * 2 ** (offset / 12) : 3546895 / period;
}

export function adjustedBasePeriod(basePeriod: number, offsets: readonly number[]): number {
  const index = baseIndex(basePeriod);
  if (offsets.some(offset => !validCombinedOffset(offset))) throw new Error("Invalid pitch adjustment.");
  const lower = Math.max(0, ...offsets.map(offset => -offset));
  const upper = Math.min(PROTRACKER_PERIODS.length - 1, ...offsets.map(offset => PROTRACKER_PERIODS.length - 1 - offset));
  if (lower > upper) throw new Error("No ProTracker base note can accommodate these pitch adjustments.");
  return PROTRACKER_PERIODS[Math.max(lower, Math.min(upper, index))];
}
