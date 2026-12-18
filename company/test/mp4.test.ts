import assert from "node:assert/strict";
import { test } from "node:test";

import { faststart, mp4Info, videoFields } from "../src/mp4.ts";

// D-089: the office's videos get their header first and tell Telegram their size.

const box = (type: string, ...parts: Buffer[]): Buffer => {
  const body = Buffer.concat(parts);
  const head = Buffer.alloc(8);
  head.writeUInt32BE(8 + body.length);
  head.write(type, 4, "latin1");
  return Buffer.concat([head, body]);
};
function mvhd(scale: number, duration: number): Buffer {
  const b = Buffer.alloc(100);
  b.writeUInt32BE(scale, 12);
  b.writeUInt32BE(duration, 16);
  return box("mvhd", b);
}
function tkhd(w: number, h: number): Buffer {
  const b = Buffer.alloc(84);
  b.writeUInt32BE(w * 65536, 76);
  b.writeUInt32BE(h * 65536, 80);
  return box("tkhd", b);
}
function stco(offsets: number[]): Buffer {
  const b = Buffer.alloc(8 + offsets.length * 4);
  b.writeUInt32BE(offsets.length, 4);
  offsets.forEach((o, i) => b.writeUInt32BE(o, 8 + i * 4));
  return box("stco", b);
}

test("moov moves to the front and every chunk offset follows it", () => {
  const ftyp = box("ftyp", Buffer.from("isom\0\0\0\0isomavc1", "latin1"));
  const payload = Buffer.from("AAAABBBBCCCC");
  const mdat = box("mdat", payload);
  const chunk = ftyp.length + 8; // where the data starts in the original
  const moov = box("moov", mvhd(1000, 49_024), box("trak", tkhd(1080, 1920), box("mdia", box("minf", box("stbl", stco([chunk, chunk + 4, chunk + 8]))))));
  const original = Buffer.concat([ftyp, mdat, moov]);
  const fast = faststart(original);
  assert.equal(fast.length, original.length);
  assert.ok(fast.indexOf("moov") < fast.indexOf("mdat"));
  const stcoAt = fast.indexOf("stco");
  const first = fast.readUInt32BE(stcoAt + 12);
  assert.equal(fast.toString("latin1", first, first + 4), "AAAA", "the offset still points at the same data");
  assert.equal(fast.toString("latin1", fast.readUInt32BE(stcoAt + 20), fast.readUInt32BE(stcoAt + 20) + 4), "CCCC");
  assert.deepEqual(mp4Info(fast), { width: 1080, height: 1920, seconds: 49.024 });
  assert.equal(faststart(fast), fast, "already fast: unchanged");
  assert.equal(faststart(Buffer.from("not an mp4")).toString(), "not an mp4");
  const form = new FormData();
  videoFields(form, fast);
  assert.deepEqual([form.get("width"), form.get("height"), form.get("duration")], ["1080", "1920", "49"]);
});
