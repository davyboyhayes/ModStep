import { expect, test } from "vitest";
import { gridFilename, modTitle } from "../src/grid-name";
import { compileSequence } from "../src/sequence";

test("creates portable filenames while retaining Unicode", () => {
  expect(gridFilename(' Café / beat: 🎵 ')).toBe("Café _ beat_ 🎵");
  expect(gridFilename(".. ")).toBe("ModStep");
  expect(gridFilename("CON.txt")).toBe("_CON.txt");
  expect(new TextEncoder().encode(gridFilename(`CON.${"a".repeat(300)}`)).length).toBe(200);
  expect(new TextEncoder().encode(gridFilename("🎵".repeat(100))).length).toBeLessThanOrEqual(200);
});

test("writes a printable 20-byte MOD title without changing the saved name", () => {
  const name = "Café 🎵 long name beyond twenty characters";
  expect(modTitle(name)).toBe("Cafe ? long name bey");
  expect(modTitle("   ")).toBe("ModStep");
  const samples = [{ id: "one", name: "one", period: 214, pcm: Int8Array.of(1, 2) }];
  const cells = [Array<boolean>(64).fill(false)];
  cells[0][0] = true;
  const { bytes } = compileSequence(samples, cells, 125, modTitle(name));
  expect(new TextDecoder().decode(bytes.slice(0, 20))).toBe(modTitle(name));
});
