export const DEFAULT_GRID_NAME = "ModStep";

export function gridFilename(name: string): string {
  let safe = name.trim().replace(/[<>:"/\\|?*\x00-\x1f\x7f]/g, "_");
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(safe)) safe = `_${safe}`;
  let cleaned = "";
  const encoder = new TextEncoder();
  for (const char of safe) {
    if (encoder.encode(cleaned + char).length > 200) break;
    cleaned += char;
  }
  cleaned = cleaned.replace(/[. ]+$/g, "");
  if (!cleaned) return DEFAULT_GRID_NAME;
  return cleaned;
}

export function modTitle(name: string): string {
  const ascii = name.trim().normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
    .replace(/[^\x20-\x7e]/gu, "?").slice(0, 20).trim();
  return ascii || DEFAULT_GRID_NAME;
}
