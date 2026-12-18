// Small MP4 helpers (D-089).
// The office's own encoder writes the movie header (moov) after the picture data (mdat). Telegram then cannot
// read the size before the end of the upload and showed the 1080x1920 test video squashed and wide
// (2026-12-10). faststart() moves moov to the front (as ffmpeg's +faststart does), and mp4Info() gives the
// width, height and length to tell Telegram outright.

const CONTAINERS = new Set(["moov", "trak", "mdia", "minf", "stbl", "edts", "dinf", "udta"]);

type Box = { type: string; start: number; size: number; header: number };

function boxes(buf: Buffer, start: number, end: number): Box[] {
  const out: Box[] = [];
  let at = start;
  while (at + 8 <= end) {
    let size = buf.readUInt32BE(at);
    const type = buf.toString("latin1", at + 4, at + 8);
    let header = 8;
    if (size === 1) {
      size = Number(buf.readBigUInt64BE(at + 8));
      header = 16;
    } else if (size === 0) size = end - at;
    if (size < header || at + size > end) break;
    out.push({ type, start: at, size, header });
    at += size;
  }
  return out;
}

function walk(buf: Buffer, start: number, end: number, visit: (box: Box) => void): void {
  for (const b of boxes(buf, start, end)) {
    visit(b);
    if (CONTAINERS.has(b.type)) walk(buf, b.start + b.header, b.start + b.size, visit);
  }
}

// moov first, chunk offsets moved by the moov's size; returns the input when it is already so (or unreadable).
export function faststart(input: Buffer): Buffer {
  const top = boxes(input, 0, input.length);
  const moov = top.find((b) => b.type === "moov");
  const mdat = top.find((b) => b.type === "mdat");
  if (moov === undefined || mdat === undefined || moov.start < mdat.start) return input;
  const moovBytes = Buffer.from(input.subarray(moov.start, moov.start + moov.size));
  const shift = moov.size;
  let bad = false;
  walk(moovBytes, 8, moovBytes.length, (b) => {
    if (b.type !== "stco" && b.type !== "co64") return;
    const count = moovBytes.readUInt32BE(b.start + b.header + 4);
    const first = b.start + b.header + 8;
    for (let i = 0; i < count; i += 1) {
      if (b.type === "stco") {
        const v = moovBytes.readUInt32BE(first + i * 4) + shift;
        if (v > 0xffffffff) bad = true;
        else moovBytes.writeUInt32BE(v, first + i * 4);
      } else moovBytes.writeBigUInt64BE(moovBytes.readBigUInt64BE(first + i * 8) + BigInt(shift), first + i * 8);
    }
  });
  if (bad) return input;
  const parts: Buffer[] = [];
  for (const b of top) if (b.start < mdat.start) parts.push(input.subarray(b.start, b.start + b.size));
  parts.push(moovBytes);
  for (const b of top) if (b.start >= mdat.start && b.type !== "moov") parts.push(input.subarray(b.start, b.start + b.size));
  return Buffer.concat(parts);
}

export function mp4Info(input: Buffer): { width: number; height: number; seconds: number } | undefined {
  let width = 0;
  let height = 0;
  let seconds = 0;
  const moov = boxes(input, 0, input.length).find((b) => b.type === "moov");
  if (moov === undefined) return undefined;
  walk(input, moov.start + moov.header, moov.start + moov.size, (b) => {
    const at = b.start + b.header;
    const version = input[at];
    if (b.type === "mvhd" && seconds === 0) {
      const scale = version === 1 ? input.readUInt32BE(at + 20) : input.readUInt32BE(at + 12);
      const duration = version === 1 ? Number(input.readBigUInt64BE(at + 24)) : input.readUInt32BE(at + 16);
      if (scale > 0) seconds = duration / scale;
    }
    if (b.type === "tkhd" && width === 0) {
      const off = at + 4 + (version === 1 ? 32 : 20) + 8 + 8 + 36;
      const w = input.readUInt32BE(off) / 65536;
      const h = input.readUInt32BE(off + 4) / 65536;
      if (w > 0 && h > 0) {
        width = Math.round(w);
        height = Math.round(h);
      }
    }
  });
  return width > 0 ? { width, height, seconds } : undefined;
}

// The fields Telegram's sendVideo takes for size and length (so it never guesses).
export function videoFields(form: FormData, input: Buffer): void {
  const info = mp4Info(input);
  if (info === undefined) return;
  form.set("width", String(info.width));
  form.set("height", String(info.height));
  if (info.seconds > 0) form.set("duration", String(Math.round(info.seconds)));
}
