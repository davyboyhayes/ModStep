export async function compressGridFile(contents: string): Promise<Blob> {
  if (typeof CompressionStream === "undefined") {
    throw new Error("This browser cannot compress grid files. Use a current browser and try again.");
  }
  const stream = new Blob([contents]).stream().pipeThrough(new CompressionStream("gzip"));
  return new Response(stream, { headers: { "Content-Type": "application/gzip" } }).blob();
}

export async function readGridFile(file: Blob): Promise<string> {
  const header = new Uint8Array(await file.slice(0, 2).arrayBuffer());
  if (header[0] !== 0x1f || header[1] !== 0x8b) return file.text();
  if (typeof DecompressionStream === "undefined") {
    throw new Error("This browser cannot open compressed grid files. Use a current browser and try again.");
  }
  const stream = file.stream().pipeThrough(new DecompressionStream("gzip"));
  return new Response(stream).text();
}
