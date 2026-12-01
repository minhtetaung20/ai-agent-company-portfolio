// Synthesizes a small set of original sound effects as 16-bit PCM WAV files.
// Everything here is generated procedurally, so there are no licensing concerns.
//
// Usage: node scripts/generate-sfx.mjs
// Output: public/sfx/*.wav

import {mkdirSync, writeFileSync} from "node:fs";
import {dirname, join} from "node:path";
import {fileURLToPath} from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = join(root, "public", "sfx");
mkdirSync(outDir, {recursive: true});

const SAMPLE_RATE = 44100;

const writeWav = (name, samples) => {
  const buffer = Buffer.alloc(44 + samples.length * 2);
  buffer.write("RIFF", 0);
  buffer.writeUInt32LE(36 + samples.length * 2, 4);
  buffer.write("WAVE", 8);
  buffer.write("fmt ", 12);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(SAMPLE_RATE, 24);
  buffer.writeUInt32LE(SAMPLE_RATE * 2, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write("data", 36);
  buffer.writeUInt32LE(samples.length * 2, 40);
  for (let i = 0; i < samples.length; i++) {
    const clamped = Math.max(-1, Math.min(1, samples[i]));
    buffer.writeInt16LE(Math.round(clamped * 32767), 44 + i * 2);
  }
  writeFileSync(join(outDir, name), buffer);
  console.log(`wrote ${name} (${(samples.length / SAMPLE_RATE).toFixed(2)}s)`);
};

// Deterministic pseudo-random noise so renders are reproducible.
const makeNoise = (seed) => {
  let state = seed;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 0xffffffff * 2 - 1;
  };
};

const seconds = (s) => Math.floor(s * SAMPLE_RATE);
const envelope = (i, total, attack, release) => {
  const a = Math.min(1, i / attack);
  const r = Math.min(1, (total - i) / release);
  return Math.min(a, r);
};

// Paper scroll unrolling: filtered noise with a flutter.
{
  const total = seconds(1.6);
  const noise = makeNoise(7);
  const out = new Float32Array(total);
  let low = 0;
  for (let i = 0; i < total; i++) {
    const t = i / SAMPLE_RATE;
    const flutter = 0.6 + 0.4 * Math.sin(t * 2 * Math.PI * 23);
    const cutoff = 0.08 + 0.1 * (1 - t / 1.6);
    low += cutoff * (noise() - low);
    out[i] = low * flutter * envelope(i, total, seconds(0.08), seconds(0.5)) * 0.9;
  }
  writeWav("paper-unroll.wav", out);
}

// Soft pop: short sine with falling pitch.
{
  const total = seconds(0.18);
  const out = new Float32Array(total);
  for (let i = 0; i < total; i++) {
    const t = i / SAMPLE_RATE;
    const freq = 520 - 260 * (t / 0.18);
    out[i] = Math.sin(2 * Math.PI * freq * t) * envelope(i, total, seconds(0.004), seconds(0.12)) * 0.6;
  }
  writeWav("pop.wav", out);
}

// UI click: two very short ticks.
{
  const total = seconds(0.12);
  const noise = makeNoise(11);
  const out = new Float32Array(total);
  for (let i = 0; i < total; i++) {
    const t = i / SAMPLE_RATE;
    const tick = t < 0.02 || (t > 0.05 && t < 0.065) ? 1 : 0;
    out[i] = (noise() * 0.35 + Math.sin(2 * Math.PI * 1800 * t) * 0.5) * tick * envelope(i, total, 20, seconds(0.03));
  }
  writeWav("click.wav", out);
}

// Whoosh: band-passed noise sweeping upward.
{
  const total = seconds(0.55);
  const noise = makeNoise(3);
  const out = new Float32Array(total);
  let low = 0;
  let band = 0;
  for (let i = 0; i < total; i++) {
    const t = i / SAMPLE_RATE;
    const cutoff = 0.03 + 0.25 * (t / 0.55);
    const n = noise();
    low += cutoff * (n - low);
    band += cutoff * 0.5 * (low - band);
    out[i] = (low - band) * envelope(i, total, seconds(0.15), seconds(0.25)) * 1.4;
  }
  writeWav("whoosh.wav", out);
}

// Success chime: three-note arpeggio with soft bell tone.
{
  const total = seconds(1.3);
  const out = new Float32Array(total);
  const notes = [523.25, 659.25, 783.99];
  notes.forEach((freq, index) => {
    const start = seconds(index * 0.14);
    for (let i = start; i < total; i++) {
      const t = (i - start) / SAMPLE_RATE;
      const decay = Math.exp(-t * 3.2);
      out[i] += (Math.sin(2 * Math.PI * freq * t) + 0.3 * Math.sin(2 * Math.PI * freq * 2 * t)) * decay * 0.28;
    }
  });
  writeWav("chime.wav", out);
}

// Comedic "boing": pitch wobble that settles.
{
  const total = seconds(0.7);
  const out = new Float32Array(total);
  for (let i = 0; i < total; i++) {
    const t = i / SAMPLE_RATE;
    const wobble = 1 + 0.35 * Math.sin(2 * Math.PI * 9 * t) * Math.exp(-t * 4);
    const freq = 240 * wobble;
    out[i] = Math.sin(2 * Math.PI * freq * t) * Math.exp(-t * 3.5) * 0.55;
  }
  writeWav("boing.wav", out);
}

// Question blip: two rising tones.
{
  const total = seconds(0.4);
  const out = new Float32Array(total);
  for (let i = 0; i < total; i++) {
    const t = i / SAMPLE_RATE;
    const freq = t < 0.18 ? 660 : 880;
    const gate = t < 0.15 || (t > 0.2 && t < 0.38) ? 1 : 0;
    out[i] = Math.sin(2 * Math.PI * freq * t) * gate * envelope(i, total, seconds(0.01), seconds(0.05)) * 0.4;
  }
  writeWav("blip.wav", out);
}
