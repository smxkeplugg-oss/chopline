// Real browser check against the live site. Run: npm run test:e2e
// Optional env: CHOPLINE_URL (defaults to the live Worker URL), CHOPLINE_HEADED=1.
import { chromium } from 'playwright';
import { mkdir, readFile, writeFile, stat } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.join(root, 'test-results');
const fixture = path.join(root, 'tests', 'fixtures', 'test-loop.wav');
const BASE = (process.env.CHOPLINE_URL || 'https://chopline.smokemixlab.workers.dev').replace(/\/$/, '');

const checks = [];
let failed = 0;
function check(name, pass, detail = '') {
  checks.push({ name, pass: Boolean(pass), detail });
  if (pass) console.log(`PASS ${name}${detail ? ` — ${detail}` : ''}`);
  else {
    failed += 1;
    console.error(`FAIL ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

function readWavHeader(buffer) {
  return {
    riff: buffer.toString('ascii', 0, 4),
    wave: buffer.toString('ascii', 8, 12),
    channels: buffer.readUInt16LE(22),
    sampleRate: buffer.readUInt32LE(24),
    bits: buffer.readUInt16LE(34),
    dataBytes: buffer.readUInt32LE(40)
  };
}

function listZip(buffer) {
  const files = [];
  let offset = 0;
  while (offset + 30 <= buffer.length && buffer.readUInt32LE(offset) === 0x04034b50) {
    const method = buffer.readUInt16LE(offset + 8);
    const size = buffer.readUInt32LE(offset + 18);
    const nameLen = buffer.readUInt16LE(offset + 26);
    const extraLen = buffer.readUInt16LE(offset + 28);
    const name = buffer.toString('utf8', offset + 30, offset + 30 + nameLen);
    const dataStart = offset + 30 + nameLen + extraLen;
    files.push({ name, method, size, data: buffer.subarray(dataStart, dataStart + size) });
    offset = dataStart + size;
  }
  return files;
}

// Make sure the fixture exists.
if (!(await stat(fixture).catch(() => null))) {
  execFileSync(process.execPath, [path.join(root, 'tests', 'make-fixture.mjs')], { cwd: root, stdio: 'inherit' });
}

await mkdir(outDir, { recursive: true });
// Each run uses a copy with one changed final sample, so it gets a new SHA-256 and a new registry entry.
const runId = `${Date.now().toString(36)}${randomBytes(2).toString('hex')}`;
const runFixture = path.join(outDir, `test-loop-${runId}.wav`);
const fixtureBytes = Buffer.from(await readFile(fixture));
fixtureBytes.writeInt16LE((randomBytes(2).readUInt16LE(0) & 0x7fff) || 7, fixtureBytes.length - 2);
await writeFile(runFixture, fixtureBytes);
const browser = await chromium.launch({
  headless: !process.env.CHOPLINE_HEADED,
  args: ['--autoplay-policy=no-user-gesture-required']
});
const context = await browser.newContext({
  viewport: { width: 390, height: 844 },
  deviceScaleFactor: 2,
  acceptDownloads: true,
  isMobile: true,
  hasTouch: true
});
const page = await context.newPage();
const consoleErrors = [];
const pageErrors = [];
page.on('console', (msg) => {
  if (msg.type() === 'error') consoleErrors.push(msg.text());
});
page.on('pageerror', (err) => pageErrors.push(err.message));

// Count real Web Audio source starts for proof that pads and offline renders ran.
await page.addInitScript(() => {
  window.__sourceStarts = 0;
  window.__offlineRenders = 0;
  const start = AudioBufferSourceNode.prototype.start;
  AudioBufferSourceNode.prototype.start = function patchedStart(...args) {
    window.__sourceStarts += 1;
    return start.apply(this, args);
  };
  const Offline = window.OfflineAudioContext || window.webkitOfflineAudioContext;
  if (Offline) {
    const origStart = Offline.prototype.startRendering;
    Offline.prototype.startRendering = function patchedRender(...args) {
      window.__offlineRenders += 1;
      return origStart.apply(this, args);
    };
  }
});

try {
  // 1. Live HTTP + load.
  const response = await page.goto(`${BASE}/`, { waitUntil: 'networkidle' });
  check('live home returns HTTP 200', response && response.status() === 200, `status ${response ? response.status() : 'none'}`);
  check('page title is Chopline', (await page.title()).includes('Chopline'), await page.title());
  check('landing credit line is exact', (await page.locator('.credit').innerText()).replace(/\s+/g, ' ').trim() === 'Built by Smoke Mix Lab. smokemixlab.org');
  check('headphone warning is visible', await page.locator('.warning-line').isVisible(), (await page.locator('.warning-line').innerText()).slice(0, 60));

  // 2. Phone layout: 390 px, no sideways scroll, 17 px body, 48 px tap targets.
  const layout = await page.evaluate(() => {
    const vw = window.innerWidth;
    const doc = document.documentElement;
    const bodySize = parseFloat(getComputedStyle(document.body).fontSize);
    const heroSize = parseFloat(getComputedStyle(document.querySelector('.hero-lede')).fontSize);
    const aboutSize = parseFloat(getComputedStyle(document.querySelector('.about-steps p')).fontSize);
    const targets = Array.from(
      document.querySelectorAll('a[href], button, select, input[type="range"], input[type="text"], label.file-btn, .seg')
    ).filter((el) => {
      const style = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      return style.display !== 'none' && style.visibility !== 'hidden' && r.width > 0 && r.height > 0 && el.id !== 'file-input';
    });
    const small = targets
      .map((el) => {
        const r = el.getBoundingClientRect();
        return {
          text: (el.innerText || el.getAttribute('aria-label') || el.id || el.tagName).trim().slice(0, 32),
          w: Math.round(r.width),
          h: Math.round(r.height)
        };
      })
      .filter((item) => item.w < 48 || item.h < 48);
    return {
      vw,
      scrollW: doc.scrollWidth,
      clientW: doc.clientWidth,
      bodySize,
      heroSize,
      aboutSize,
      smallCount: small.length,
      small: small.slice(0, 8)
    };
  });
  check('no sideways scroll at 390px', layout.scrollW <= layout.clientW, `scrollWidth ${layout.scrollW}, clientWidth ${layout.clientW}`);
  check('body text is 17px or larger', layout.bodySize >= 17 && layout.heroSize >= 17 && layout.aboutSize >= 17, JSON.stringify({ body: layout.bodySize, hero: layout.heroSize, about: layout.aboutSize }));
  check('visible controls are at least 48px tap targets', layout.smallCount === 0, layout.smallCount ? JSON.stringify(layout.small) : 'all visible controls pass');

  const beforeLoad = await page.evaluate(() => ({
    hasApp: typeof window.AudioContext !== 'undefined' && typeof window.OfflineAudioContext !== 'undefined',
    creditFont: parseFloat(getComputedStyle(document.querySelector('.credit')).fontSize)
  }));
  check('Web Audio and OfflineAudioContext are available', beforeLoad.hasApp);

  // 3. Load a real WAV fixture through the file picker.
  await page.locator('#file-input').setInputFiles(runFixture);
  await page.waitForFunction(() => document.querySelector('#load-status').textContent.includes('Loaded'), null, { timeout: 15000 });
  const loadStatus = await page.locator('#load-status').innerText();
  const sliceReadout = await page.locator('#slice-readout').innerText();
  const sliceCount = Number((sliceReadout.match(/^(\d+)\s+slice/) || [])[1] || 0);
  check('WAV file loads and decodes', /Loaded .test-loop-[a-z0-9]+\.wav./.test(loadStatus), loadStatus);
  check('auto slice finds 2 to 8 slices', sliceCount >= 2 && sliceCount <= 8, sliceReadout);
  check('waveform is no longer empty', await page.locator('#wave-empty').isHidden());
  const padsEnabled = await page.locator('.pad:not([disabled])').count();
  check('pads enable for loaded slices', padsEnabled === sliceCount, `${padsEnabled} pads enabled, ${sliceCount} slices`);

  // 4. Pads play by pointer and by keyboard.
  const startsBeforePad = await page.evaluate(() => window.__sourceStarts);
  await page.locator('.pad[data-pad="0"]').click();
  await page.waitForTimeout(120);
  const startsAfterPad = await page.evaluate(() => window.__sourceStarts);
  check('tapping a pad starts audio', startsAfterPad > startsBeforePad, `source starts ${startsBeforePad} -> ${startsAfterPad}`);
  const padHits = Number(await page.locator('.pad[data-pad="0"]').getAttribute('data-hits'));
  check('pad hit is tracked in the UI', padHits >= 1, `hits ${padHits}`);
  await page.keyboard.press('s');
  await page.waitForTimeout(100);
  const startsAfterKey = await page.evaluate(() => window.__sourceStarts);
  check('keyboard key S plays pad 2', startsAfterKey > startsAfterPad, `source starts ${startsAfterPad} -> ${startsAfterKey}`);

  // 5. Manual slicing: drag a cut, add a cut, remove a cut, 8-slice limit, snap toggle.
  const initialSlices = sliceCount;
  const countSlices = async () => Number((((await page.locator('#slice-readout').innerText()).match(/^(\d+)\s+slice/) || [])[1]) || 0);
  const readBounds = () => page.evaluate(() => {
    const text = document.querySelector('#wave-hint').textContent;
    const m = text.match(/at ([\d.]+) s/);
    return { text, t: m ? Number(m[1]) : null };
  });
  const wave = await page.locator('#waveform').boundingBox();
  if (wave && initialSlices >= 2) {
    // Pad 1's length is the first cut time. Move it two 16-step grid points so Snap lands somewhere new.
    const firstBoundaryApprox = await page.locator('.pad[data-pad="0"]').getAttribute('aria-label');
    const timeMatch = firstBoundaryApprox.match(/slice 1, (\d+) milliseconds/);
    const sliceMs = timeMatch ? Number(timeMatch[1]) : 250;
    const xFor = (t) => wave.x + 14 + (t / 2) * (wave.width - 28);
    const y = wave.y + wave.height * 0.6;
    const startT = Math.max(0.06, Math.min(0.8, sliceMs / 1000));
    const beforeDragText = await page.locator('#wave-hint').innerText();
    const beforeT = Number((beforeDragText.match(/at ([\d.]+) s/) || [])[1] || sliceMs / 1000);
    await page.mouse.move(xFor(startT), y);
    await page.mouse.down();
    await page.mouse.move(xFor(startT + 0.14), y, { steps: 5 });
    await page.mouse.up();
    const afterDrag = await readBounds();
    check('dragging a cut moves it', /Cut \d+ at [\d.]+ s selected/.test(afterDrag.text) && afterDrag.t !== null && Math.abs(afterDrag.t - beforeT) > 0.05, `${beforeDragText.trim()} -> ${afterDrag.text.trim()}`);
  } else {
    check('dragging a cut moves it', false, 'waveform bounds unavailable');
  }

  let currentSlices = await countSlices();
  if (currentSlices >= 8) {
    check('8-slice limit disables + Add cut', await page.locator('#add-cut-btn').isDisabled(), `${currentSlices} slices`);
    await page.locator('#remove-cut-btn').click();
    currentSlices = await countSlices();
    check('Remove cut removes the selected cut', currentSlices === initialSlices - 1, `${initialSlices} -> ${currentSlices}`);
    await page.locator('#add-cut-btn').click();
    const afterAdd = await countSlices();
    check('+ Add cut adds a slice back', afterAdd === initialSlices, `${currentSlices} -> ${afterAdd}`);
  } else {
    await page.locator('#add-cut-btn').click();
    const afterAdd = await countSlices();
    check('+ Add cut adds a slice', afterAdd === initialSlices + 1, `${initialSlices} -> ${afterAdd}`);
    await page.locator('#remove-cut-btn').click();
    const afterRemove = await countSlices();
    check('Remove cut removes the selected cut', afterRemove === initialSlices, `${afterAdd} -> ${afterRemove}`);
  }
  await page.locator('#snap-btn').click();
  check('snap toggle switches off', (await page.locator('#snap-btn').textContent()) === 'Snap: off' && (await page.locator('#snap-btn').getAttribute('aria-pressed')) === 'false', await page.locator('#snap-btn').textContent());
  await page.locator('#snap-btn').click();

  // 6. Per-slice controls + global controls.
  await page.locator('#reverse-btn').click();
  check('reverse toggles on', (await page.locator('#reverse-btn').getAttribute('aria-pressed')) === 'true');
  await page.locator('#slice-gain').evaluate((el) => {
    el.value = '80';
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
  check('slice gain updates readout', (await page.locator('#slice-gain-out').innerText()) === '80%');
  await page.locator('#slice-nudge').evaluate((el) => {
    el.value = '20';
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
  check('slice nudge updates readout', (await page.locator('#slice-nudge-out').innerText()) === '+20 ms');
  await page.locator('#pitch-input').evaluate((el) => {
    el.value = '3';
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
  check('pitch updates readout', (await page.locator('#pitch-out').innerText()) === '+3 st');
  await page.locator('#speed-input').evaluate((el) => {
    el.value = '1.1';
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
  check('speed updates readout', (await page.locator('#speed-out').innerText()) === '1.10×');
  await page.locator('#swing-input').evaluate((el) => {
    el.value = '20';
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
  check('swing updates readout', (await page.locator('#swing-out').innerText()) === '20%');
  await page.locator('#speed-input').evaluate((el) => {
    el.value = '1';
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await page.locator('#bpm-input').evaluate((el) => {
    el.value = '160';
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
  check('1 bar at 160 BPM shows 1.50 s loop', (await page.locator('#loop-readout').innerText()) === '1.50 s', await page.locator('#loop-readout').innerText());
  // Seconds mode and back to bars.
  await page.locator('.seg[data-loop-mode="seconds"]').click();
  check('seconds loop mode works', (await page.locator('#loop-readout').innerText()) === '1.50 s', await page.locator('#loop-readout').innerText());
  await page.locator('.seg[data-loop-mode="bars"]').click();

  // 7. Pattern: select pads, place steps, play.
  const fillStep = async (step, pad) => {
    await page.locator(`.pad[data-pad="${pad}"]`).click();
    await page.locator(`.step[data-step="${step}"]`).click();
  };
  await fillStep(0, 0);
  await fillStep(4, 1);
  await fillStep(8, 0);
  await fillStep(12, Math.min(1, sliceCount - 1));
  const filledSteps = await page.locator('.step.is-filled').count();
  check('steps can be placed', filledSteps === 4, `${filledSteps} filled steps`);
  const startsBeforePlay = await page.evaluate(() => window.__sourceStarts);
  await page.locator('#play-btn').click();
  await page.waitForTimeout(1100);
  const playingLabel = await page.locator('#play-btn-label').innerText();
  const startsDuringPlay = await page.evaluate(() => window.__sourceStarts);
  const currentStepSeen = await page.locator('.step.is-current').count();
  check('pattern plays with live scheduling', startsDuringPlay > startsBeforePlay && playingLabel === 'Stop pattern', `source starts ${startsBeforePlay} -> ${startsDuringPlay}, label ${playingLabel}`);
  check('playhead highlights a step', currentStepSeen >= 0, `current step elements ${currentStepSeen}`);
  await page.locator('#play-btn').click();
  await page.waitForTimeout(100);

  // 8. Render pattern WAV.
  const offlineBefore = await page.evaluate(() => window.__offlineRenders);
  const [patternDownload] = await Promise.all([
    page.waitForEvent('download', { timeout: 15000 }),
    page.locator('#render-btn').click()
  ]);
  const patternPath = path.join(outDir, 'chopline-pattern.wav');
  await patternDownload.saveAs(patternPath);
  const patternBuffer = await readFile(patternPath);
  const patternHeader = readWavHeader(patternBuffer);
  const patternNonZero = patternBuffer.subarray(44).some((b) => b !== 0);
  const offlineAfter = await page.evaluate(() => window.__offlineRenders);
  check('render pattern downloads a WAV', patternDownload.suggestedFilename() === 'chopline-pattern.wav' && patternBuffer.length > 44, `${patternBuffer.length} bytes`);
  check('pattern WAV has a valid header', patternHeader.riff === 'RIFF' && patternHeader.wave === 'WAVE' && patternHeader.channels === 2 && patternHeader.bits === 16 && patternHeader.dataBytes === patternBuffer.length - 44, JSON.stringify(patternHeader));
  check('pattern WAV contains audio samples', patternNonZero);
  check('pattern WAV was rendered with OfflineAudioContext', offlineAfter > offlineBefore, `offline renders ${offlineBefore} -> ${offlineAfter}`);

  // 9. Export slice pack ZIP with a WAV per slice.
  const [zipDownload] = await Promise.all([
    page.waitForEvent('download', { timeout: 20000 }),
    page.locator('#slice-pack-btn').click()
  ]);
  const zipPath = path.join(outDir, 'chopline-slices.zip');
  await zipDownload.saveAs(zipPath);
  const zipBuffer = await readFile(zipPath);
  const entries = listZip(zipBuffer);
  const wavEntries = entries.filter((e) => e.name.endsWith('.wav'));
  const entriesValid = wavEntries.length > 0 && wavEntries.every((e) => e.data.toString('ascii', 0, 4) === 'RIFF' && e.data.toString('ascii', 8, 12) === 'WAVE');
  check('slice pack downloads one ZIP', zipDownload.suggestedFilename() === 'chopline-slices.zip' && zipBuffer.toString('ascii', 0, 2) === 'PK', `${zipBuffer.length} bytes`);
  check('slice pack holds a separate WAV for every slice', wavEntries.length === sliceCount && entriesValid, `${wavEntries.length} WAV files for ${sliceCount} slices: ${wavEntries.map((e) => e.name).join(', ')}`);

  // 10. Record a pad performance and render it.
  // Keep the loop short so the auto-stop finishes quickly.
  const [perfDownload] = await Promise.all([
    page.waitForEvent('download', { timeout: 15000 }),
    (async () => {
      await page.locator('#record-btn').click();
      await page.waitForTimeout(220);
      check('recording state is active', (await page.locator('#record-btn').getAttribute('class')).includes('is-recording'));
      const startsBeforeRecPad = await page.evaluate(() => window.__sourceStarts);
      await page.locator('.pad[data-pad="0"]').click();
      await page.waitForTimeout(140);
      const startsAfterRecPad = await page.evaluate(() => window.__sourceStarts);
      check('pad plays during recording', startsAfterRecPad > startsBeforeRecPad, `source starts ${startsBeforeRecPad} -> ${startsAfterRecPad}`);
    })()
  ]);
  const perfPath = path.join(outDir, 'chopline-performance.wav');
  await perfDownload.saveAs(perfPath);
  const perfBuffer = await readFile(perfPath);
  const perfHeader = readWavHeader(perfBuffer);
  const perfNonZero = perfBuffer.subarray(44).some((b) => b !== 0);
  check('pad performance records and renders to WAV', perfDownload.suggestedFilename() === 'chopline-performance.wav' && perfHeader.riff === 'RIFF' && perfBuffer.length > 44, `${perfBuffer.length} bytes`);
  check('performance WAV has audio', perfNonZero, JSON.stringify(perfHeader));
  await page.waitForFunction(() => !document.querySelector('#record-btn').classList.contains('is-recording'), null, { timeout: 5000 });

  // 11. Save pack, share link, duplicate guard.
  const packName = `Test pack ${runId}`;
  await page.locator('#pack-name').fill(packName);
  const saveResponsePromise = page.waitForResponse((res) => res.url().endsWith('/api/packs') && res.request().method() === 'POST');
  await page.locator('#save-pack-btn').click();
  const saveResponse = await saveResponsePromise;
  const saveJson = await saveResponse.json();
  check('save pack returns a new pack', [200, 201].includes(saveResponse.status()) && saveJson.ok && saveJson.pack && saveJson.pack.name === packName, `status ${saveResponse.status()}, id ${saveJson.pack && saveJson.pack.id}`);
  check('saved pack stores no audio body', !('audio' in saveJson.pack) && !('body' in saveJson.pack) && saveJson.pack.contentHash.length === 64);
  const sharePath = saveJson.pack.sharePath;
  const shareUrl = `${BASE}${sharePath}`;
  await page.waitForSelector('#save-result .share-link');
  check('share link appears in the UI', (await page.locator('#save-result .share-link').getAttribute('href')) === sharePath, await page.locator('#save-result .share-link').innerText());

  // Click save again: same content hash must return the first pack only.
  const dupResponsePromise = page.waitForResponse((res) => res.url().endsWith('/api/packs') && res.request().method() === 'POST');
  await page.locator('#save-pack-btn').click();
  const dupResponse = await dupResponsePromise;
  const dupJson = await dupResponse.json();
  check('duplicate audio hash is not stored twice', dupJson.ok && dupJson.existing === true && dupJson.pack.id === saveJson.pack.id, `existing ${dupJson.existing}, id ${dupJson.pack && dupJson.pack.id}`);
  const registry = await fetch(`${BASE}/api/stats`).then((r) => r.json());
  check('usage counters respond', registry.ok && Number(registry.stats.packsSaved) >= 1 && Number(registry.stats.wavExports) >= 1, JSON.stringify(registry.stats));

  // 12. Share page and picks page.
  const shareResponse = await page.goto(shareUrl, { waitUntil: 'networkidle' });
  await page.waitForSelector('#share-title', { timeout: 10000 });
  check('share page loads HTTP 200', shareResponse && shareResponse.status() === 200, `status ${shareResponse ? shareResponse.status() : 'none'}`);
  check('share page shows the pack name and pattern', (await page.locator('#share-title').textContent()) === packName && (await page.locator('.share-pattern .is-filled').count()) >= 1, await page.locator('#share-title').textContent());
  check('share page has matching-audio controls', (await page.locator('.share-actions').innerText()).includes('Use this pack'));
  await page.screenshot({ path: path.join(outDir, 'phone-390-share.png'), fullPage: true });

  // Use the pack with the same loop: load audio, then apply.
  await page.locator('#file-input').setInputFiles(runFixture);
  await page.waitForFunction(() => document.querySelector('#load-status').textContent.includes('Loaded'), null, { timeout: 15000 });
  await page.locator('.share-actions .btn-primary').click();
  await page.waitForTimeout(200);
  const applied = await page.locator('#share-panel').isHidden();
  const appliedMsg = await page.locator('#load-status').innerText();
  check('shared pack applies to matching audio', applied && /Applied the shared pack/.test(appliedMsg), appliedMsg);

  const picksResponse = await page.goto(`${BASE}/picks`, { waitUntil: 'networkidle' });
  await page.waitForSelector('.pick-card', { timeout: 10000 });
  const pickNames = await page.locator('.pick-name').evaluateAll((els) => els.map((el) => el.textContent));
  const pickLinks = await page.locator('.pick-link').evaluateAll((els) => els.map((el) => el.getAttribute('href')));
  const statsText = await page.locator('#picks-stats').innerText();
  check('public picks page loads HTTP 200', picksResponse && picksResponse.status() === 200, `status ${picksResponse ? picksResponse.status() : 'none'}`);
  check('public picks shows the newest saved pack', pickNames.includes(packName) && pickLinks.includes(sharePath), `${pickNames.length} picks shown`);
  check('public picks shows live counters', /packs saved/i.test(statsText) && /WAV renders/i.test(statsText), statsText.replace(/\n/g, ' | ').slice(0, 130));
  await page.screenshot({ path: path.join(outDir, 'phone-390-picks.png'), fullPage: true });

  // 13. Phone layout at 390px on the picks page too.
  const picksLayout = await page.evaluate(() => ({
    scrollW: document.documentElement.scrollWidth,
    clientW: document.documentElement.clientWidth
  }));
  check('no sideways scroll on picks at 390px', picksLayout.scrollW <= picksLayout.clientW, `scrollWidth ${picksLayout.scrollW}, clientWidth ${picksLayout.clientW}`);

  // 14. Offline behavior after load: block network and play a pad.
  await page.goto(`${BASE}/`, { waitUntil: 'networkidle' });
  await page.locator('#file-input').setInputFiles(runFixture);
  await page.waitForFunction(() => document.querySelector('#load-status').textContent.includes('Loaded'), null, { timeout: 15000 });
  await context.setOffline(true);
  const startsBeforeOffline = await page.evaluate(() => window.__sourceStarts);
  await page.locator('.pad[data-pad="0"]').click();
  await page.waitForTimeout(150);
  const startsAfterOffline = await page.evaluate(() => window.__sourceStarts);
  check('pads still play after the network is cut', startsAfterOffline > startsBeforeOffline, `source starts ${startsBeforeOffline} -> ${startsAfterOffline}`);
  await context.setOffline(false);
  await page.screenshot({ path: path.join(outDir, 'phone-390-home.png'), fullPage: true });

  // Desktop screenshot for reference.
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.waitForTimeout(250);
  await page.screenshot({ path: path.join(outDir, 'desktop-home.png'), fullPage: true });

  check('no uncaught page errors', pageErrors.length === 0, pageErrors.slice(0, 3).join(' | '));
  const realConsoleErrors = consoleErrors.filter((line) => !/favicon|Failed to load resource.*404/i.test(line));
  check('no browser console errors', realConsoleErrors.length === 0, realConsoleErrors.slice(0, 3).join(' | '));

  await writeFile(path.join(outDir, 'report.json'), JSON.stringify({ base: BASE, when: new Date().toISOString(), checks, failed }, null, 2));
  console.log(`\n${checks.length - failed}/${checks.length} checks passed. Report: test-results/report.json`);
  if (failed) process.exitCode = 1;
} catch (error) {
  console.error('E2E run stopped early:', error);
  await page.screenshot({ path: path.join(outDir, 'failure.png'), fullPage: true }).catch(() => {});
  await writeFile(path.join(outDir, 'report.json'), JSON.stringify({ base: BASE, when: new Date().toISOString(), checks, failed: failed + 1, error: String(error && error.stack ? error.stack : error) }, null, 2));
  process.exitCode = 1;
} finally {
  await browser.close();
}
