// Make a short test loop with 8 clear hits for local and browser tests.
// This writes tests/fixtures/test-loop.wav (2 seconds, mono, 16-bit, 44.1 kHz).
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.join(root, 'tests', 'fixtures');
const outFile = path.join(outDir, 'test-loop.wav');

const sampleRate = 44100;
const duration = 2;
const frames = sampleRate * duration;
const samples = new Float32Array(frames);

function addHit(startSec, kind, level) {
  const start = Math.floor(startSec * sampleRate);
  const hitLength = Math.floor(0.18 * sampleRate);
  let seed = 1234567 + Math.floor(startSec * 1000);
  for (let i = 0; i < hitLength && start + i < frames; i += 1) {
    const t = i / sampleRate;
    let value;
    if (kind === 'kick') {
      const freq = 85 * Math.exp(-t * 14) + 48;
      value = Math.sin(2 * Math.PI * freq * t) * Math.exp(-t * 20);
    } else {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      const noise = (seed / 0xffffffff) * 2 - 1;
      value = noise * Math.exp(-t * 34) + Math.sin(2 * Math.PI * 190 * t) * Math.exp(-t * 28) * 0.45;
    }
    samples[start + i] += value * level;
  }
}

for (let i = 0; i < 8; i += 1) {
  addHit(i * 0.25, i % 2 === 0 ? 'kick' : 'snare', i % 2 === 0 ? 0.82 : 0.62);
}

let peak = 0;
for (let i = 0; i < frames; i += 1) peak = Math.max(peak, Math.abs(samples[i]));
const scale = peak > 0 ? 0.86 / peak : 1;

const dataSize = frames * 2;
const buffer = Buffer.alloc(44 + dataSize);
buffer.write('RIFF', 0, 'ascii');
buffer.writeUInt32LE(36 + dataSize, 4);
buffer.write('WAVE', 8, 'ascii');
buffer.write('fmt ', 12, 'ascii');
buffer.writeUInt32LE(16, 16);
buffer.writeUInt16LE(1, 20);
buffer.writeUInt16LE(1, 22);
buffer.writeUInt32LE(sampleRate, 24);
buffer.writeUInt32LE(sampleRate * 2, 28);
buffer.writeUInt16LE(2, 32);
buffer.writeUInt16LE(16, 34);
buffer.write('data', 36, 'ascii');
buffer.writeUInt32LE(dataSize, 40);
for (let i = 0; i < frames; i += 1) {
  const v = Math.max(-1, Math.min(1, samples[i] * scale));
  buffer.writeInt16LE(Math.round(v * 32767), 44 + i * 2);
}

await mkdir(outDir, { recursive: true });
await writeFile(outFile, buffer);
console.log(`Wrote ${path.relative(root, outFile)} (${buffer.length} bytes, ${duration} s).`);
