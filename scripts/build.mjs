// Build check + local combined outputs.
// The app script and styles are split into public/src parts so every source file stays reviewable.
// The live seed joins the same parts into /app.js and /styles.css inside D1.
import { readFile, writeFile, mkdir, stat, readdir } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(root, 'dist');

const jsParts = (await readdir(path.join(root, 'public', 'src')))
  .filter((name) => /^app-\d+\.js$/.test(name))
  .sort();
const cssParts = (await readdir(path.join(root, 'public', 'src')))
  .filter((name) => /^styles-\d+\.css$/.test(name))
  .sort();

const js = (await Promise.all(jsParts.map((name) => readFile(path.join(root, 'public', 'src', name), 'utf8')))).join('\n');
const css = (await Promise.all(cssParts.map((name) => readFile(path.join(root, 'public', 'src', name), 'utf8')))).join('\n');

await mkdir(dist, { recursive: true });
await writeFile(path.join(dist, 'app.js'), js);
await writeFile(path.join(dist, 'styles.css'), css);
await writeFile(path.join(dist, 'worker.mjs'), await readFile(path.join(root, 'src', 'worker.js'), 'utf8'));

const checks = ['dist/app.js', 'dist/worker.mjs', 'tests/make-fixture.mjs'];
if (process.env.CHOPLINE_E2E !== '1') checks.push('tests/e2e.mjs');
for (const file of checks) {
  const result = spawnSync(process.execPath, ['--check', file], { cwd: root, encoding: 'utf8' });
  if (result.status !== 0) {
    process.stderr.write(result.stderr || `Syntax check failed: ${file}\n`);
    process.exit(result.status || 1);
  }
}

const info = await stat(path.join(dist, 'worker.mjs'));
console.log(
  `Build check passed. ${jsParts.length} JS part(s), ${cssParts.length} CSS part(s). ` +
    `dist/app.js ${(Buffer.byteLength(js) / 1024).toFixed(1)} KiB, ` +
    `dist/styles.css ${(Buffer.byteLength(css) / 1024).toFixed(1)} KiB, ` +
    `dist/worker.mjs ${(info.size / 1024).toFixed(1)} KiB.`
);
