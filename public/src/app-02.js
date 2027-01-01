  /* ---------- Slice timing and reversed buffers ---------- */

  function getSliceTiming(i) {
    const b = state.boundaries;
    if (i < 0 || i >= b.length - 1) return null;
    const dur = state.duration;
    const rawStart = b[i];
    const rawEnd = b[i + 1];
    const props = state.sliceProps[i] || defaultSliceProps();
    const offset = props.nudgeMs / 1000;
    let start = clamp(rawStart + offset, 0, dur);
    let end = clamp(rawEnd + offset, 0, dur);
    if (end - start < 0.01) {
      start = rawStart;
      end = rawEnd;
    }
    if (end - start < 0.005) return null;
    return { start, end, rawStart, rawEnd };
  }

  function getReversedBuffer(i) {
    const timing = getSliceTiming(i);
    if (!timing || !state.audioBuffer) return null;
    const sr = state.audioBuffer.sampleRate;
    const s0 = Math.max(0, Math.round(timing.start * sr));
    const s1 = Math.min(state.audioBuffer.length, Math.round(timing.end * sr));
    const length = s1 - s0;
    if (length < 1) return null;
    const key = `${s0}:${s1}`;
    if (state.reverseCache.has(key)) return state.reverseCache.get(key);
    const out = new AudioBuffer({
      length,
      numberOfChannels: state.audioBuffer.numberOfChannels,
      sampleRate: sr
    });
    for (let c = 0; c < out.numberOfChannels; c += 1) {
      const src = state.audioBuffer.getChannelData(c);
      const dst = out.getChannelData(c);
      for (let k = 0; k < length; k += 1) dst[k] = src[s1 - 1 - k];
    }
    state.reverseCache.set(key, out);
    return out;
  }

  /* ---------- Canvas drawing ---------- */

  function fitCanvas(canvas) {
    const rect = canvas.getBoundingClientRect();
    if (rect.width < 2 || rect.height < 2) return null;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.round(rect.width * dpr);
    const h = Math.round(rect.height * dpr);
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { ctx, width: rect.width, height: rect.height };
  }

  function roundRectPath(ctx, x, y, w, h, r) {
    const radius = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + radius, y);
    ctx.lineTo(x + w - radius, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
    ctx.lineTo(x + w, y + h - radius);
    ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
    ctx.lineTo(x + radius, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
    ctx.lineTo(x, y + radius);
    ctx.quadraticCurveTo(x, y, x + radius, y);
    ctx.closePath();
  }

  function drawPadWave(i) {
    const ref = state.padRefs[i];
    if (!ref) return;
    const fitted = fitCanvas(ref.canvas);
    if (!fitted) return;
    const { ctx, width, height } = fitted;
    ctx.clearRect(0, 0, width, height);
    if (!hasAudio() || i >= sliceCount() || !state.peaks) return;
    const timing = getSliceTiming(i);
    if (!timing) return;
    ctx.fillStyle = SLICE_COLORS[i];
    const mid = height / 2;
    const columns = Math.max(1, Math.floor(width));
    for (let x = 0; x < columns; x += 1) {
      const t0 = timing.start + ((timing.end - timing.start) * x) / columns;
      const t1 = timing.start + ((timing.end - timing.start) * (x + 1)) / columns;
      const [lo, hi] = peakRange(state.peaks, state.duration, t0, t1);
      const yTop = mid - clamp(hi, -1, 1) * mid * 0.9;
      const yBot = mid - clamp(lo, -1, 1) * mid * 0.9;
      ctx.fillRect(x, yTop, 1, Math.max(1, yBot - yTop));
    }
  }

  function drawWaveColumns(ctx, xStart, xEnd, padX, plotW, cssW, cy, half, color) {
    ctx.fillStyle = color;
    const x0 = Math.max(Math.floor(padX), Math.floor(xStart));
    const x1 = Math.min(Math.ceil(cssW - padX) - 1, Math.ceil(xEnd));
    for (let x = x0; x <= x1; x += 1) {
      const t0 = ((x - padX) / plotW) * state.duration;
      const t1 = ((x + 1 - padX) / plotW) * state.duration;
      const [lo, hi] = peakRange(state.peaks, state.duration, t0, t1);
      const yTop = cy - clamp(hi, -1, 1) * half * 0.94;
      const yBot = cy - clamp(lo, -1, 1) * half * 0.94;
      ctx.fillRect(x, yTop, 1, Math.max(1, yBot - yTop));
    }
  }

  function renderWaveform() {
    const canvas = ui.waveform;
    const fitted = fitCanvas(canvas);
    if (!fitted) return;
    const { ctx, width: cssW, height: cssH } = fitted;
    ctx.clearRect(0, 0, cssW, cssH);
    ctx.fillStyle = '#0b0c09';
    ctx.fillRect(0, 0, cssW, cssH);
    if (!hasAudio() || !state.peaks) {
      canvas.setAttribute('aria-label', 'Loop waveform. Load a loop to see it.');
      return;
    }
    const dur = state.duration;
    const padX = 14;
    const plotW = Math.max(1, cssW - padX * 2);
    const top = 32;
    const bottom = 26;
    const cy = (top + cssH - bottom) / 2;
    const half = Math.max(8, (cssH - bottom - top) / 2);
    const xFor = (t) => padX + (clamp(t, 0, dur) / dur) * plotW;
    const n = sliceCount();

    for (let i = 0; i < n; i += 1) {
      const x0 = xFor(state.boundaries[i]);
      const x1 = xFor(state.boundaries[i + 1]);
      if (i % 2 === 1) {
        ctx.fillStyle = 'rgba(255,255,255,0.028)';
        ctx.fillRect(x0, 0, x1 - x0, cssH);
      }
      if (i === state.selectedPad) {
        ctx.fillStyle = 'rgba(216,255,69,0.075)';
        ctx.fillRect(x0, 0, x1 - x0, cssH);
      }
    }

    ctx.strokeStyle = 'rgba(255,255,255,0.07)';
    ctx.lineWidth = 1;
    for (let k = 0; k <= STEPS; k += 1) {
      const x = Math.round(xFor((dur * k) / STEPS)) + 0.5;
      ctx.globalAlpha = k % 4 === 0 ? 1 : 0.55;
      ctx.beginPath();
      ctx.moveTo(x, top - 8);
      ctx.lineTo(x, cssH - bottom + 8);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;

    ctx.strokeStyle = 'rgba(255,255,255,0.08)';
    ctx.beginPath();
    ctx.moveTo(padX, Math.round(cy) + 0.5);
    ctx.lineTo(cssW - padX, Math.round(cy) + 0.5);
    ctx.stroke();

    drawWaveColumns(ctx, padX, cssW - padX, padX, plotW, cssW, cy, half, 'rgba(243,240,228,0.84)');
    if (state.selectedPad >= 0 && state.selectedPad < n) {
      const sx0 = xFor(state.boundaries[state.selectedPad]);
      const sx1 = xFor(state.boundaries[state.selectedPad + 1]);
      drawWaveColumns(ctx, sx0, sx1, padX, plotW, cssW, cy, half, SLICE_COLORS[state.selectedPad]);
    }

    for (let i = 1; i < n; i += 1) {
      const x = xFor(state.boundaries[i]);
      const selected = state.selectedBoundary === i;
      ctx.strokeStyle = selected ? '#ffffff' : 'rgba(216,255,69,0.74)';
      ctx.lineWidth = selected ? 2 : 1.5;
      ctx.beginPath();
      ctx.moveTo(x, 22);
      ctx.lineTo(x, cssH);
      ctx.stroke();
      const kw = 22;
      const kh = 22;
      const kx = clamp(x - kw / 2, 2, cssW - kw - 2);
      const ky = 7;
      const kcx = kx + kw / 2;
      roundRectPath(ctx, kx, ky, kw, kh, 7);
      ctx.fillStyle = selected ? '#ffffff' : '#10120a';
      ctx.fill();
      if (!selected) {
        ctx.strokeStyle = '#d8ff45';
        ctx.lineWidth = 1.5;
        ctx.stroke();
      }
      ctx.strokeStyle = selected ? '#10120a' : '#d8ff45';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(kcx - 3, ky + 7);
      ctx.lineTo(kcx - 3, ky + 15);
      ctx.moveTo(kcx + 3, ky + 7);
      ctx.lineTo(kcx + 3, ky + 15);
      ctx.stroke();
    }

    ctx.font = '700 11px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
    ctx.textBaseline = 'alphabetic';
    for (let i = 0; i < n; i += 1) {
      const x0 = xFor(state.boundaries[i]);
      const x1 = xFor(state.boundaries[i + 1]);
      if (x1 - x0 < 27) continue;
      const label = pad2(i + 1);
      const tw = ctx.measureText(label).width;
      const bx = x0 + 6;
      const by = cssH - 22;
      roundRectPath(ctx, bx, by, tw + 11, 16, 4);
      ctx.fillStyle = 'rgba(11,12,9,0.82)';
      ctx.fill();
      ctx.fillStyle = i === state.selectedPad ? SLICE_COLORS[i] : 'rgba(243,240,228,0.8)';
      ctx.fillText(label, bx + 6, cssH - 10);
    }

    canvas.setAttribute(
      'aria-label',
      `Waveform with ${n} slice${n === 1 ? '' : 's'}. Drag the cut handles to move cuts, or tap empty waveform to add a cut.`
    );
  }

  /* ---------- Build and render pads, steps, selection ---------- */

  function buildPads() {
    ui.pads.replaceChildren();
    state.padRefs = [];
    for (let i = 0; i < MAX_SLICES; i += 1) {
      const btn = el('button', 'pad');
      btn.type = 'button';
      btn.dataset.pad = String(i);
      btn.disabled = true;
      btn.dataset.hits = '0';
      const top = el('span', 'pad-top');
      const key = el('kbd', 'pad-key', PAD_KEY_LABELS[i]);
      const num = el('span', 'pad-num', pad2(i + 1));
      top.append(key, num);
      const canvas = el('canvas', 'pad-wave');
      canvas.width = 180;
      canvas.height = 60;
      canvas.setAttribute('aria-hidden', 'true');
      const meta = el('span', 'pad-meta');
      const slice = el('span', 'pad-slice', 'EMPTY');
      const badges = el('span', 'pad-badges');
      meta.append(slice, badges);
      btn.append(top, canvas, meta);
      btn.addEventListener('pointerdown', (event) => {
        if (btn.disabled) return;
        event.preventDefault();
        handlePadPress(i, 'pointer');
      });
      btn.addEventListener('click', (event) => {
        if (event.detail === 0) handlePadPress(i, 'key');
      });
      ui.pads.appendChild(btn);
      state.padRefs.push({ btn, key, num, canvas, slice, badges });
    }
  }

  function renderPads() {
    const n = hasAudio() ? sliceCount() : 0;
    for (let i = 0; i < MAX_SLICES; i += 1) {
      const ref = state.padRefs[i];
      const active = i < n;
      ref.btn.disabled = !active;
      ref.btn.classList.toggle('is-selected', active && i === state.selectedPad);
      ref.badges.replaceChildren();
      if (!active) {
        ref.slice.textContent = 'EMPTY';
        ref.btn.setAttribute('aria-label', `Pad ${i + 1}, key ${PAD_KEY_LABELS[i]}, empty`);
        drawPadWave(i);
        continue;
      }
      const timing = getSliceTiming(i);
      const props = state.sliceProps[i] || defaultSliceProps();
      const ms = timing ? Math.round((timing.end - timing.start) * 1000) : 0;
      ref.slice.textContent = `${ms} ms`;
      if (props.reverse) ref.badges.appendChild(el('span', 'badge', 'REV'));
      if (Math.round(props.gain * 100) !== 100) {
        ref.badges.appendChild(el('span', 'badge', `${Math.round(props.gain * 100)}%`));
      }
      const extras = [];
      if (props.reverse) extras.push('reversed');
      if (Math.round(props.gain * 100) !== 100) extras.push(`gain ${Math.round(props.gain * 100)} percent`);
      if (i === state.selectedPad) extras.push('selected for pattern edits');
      ref.btn.setAttribute(
        'aria-label',
        `Pad ${i + 1}, key ${PAD_KEY_LABELS[i]}, slice ${i + 1}, ${ms} milliseconds${extras.length ? `, ${extras.join(', ')}` : ''}`
      );
      drawPadWave(i);
    }
  }

  function buildSteps() {
    ui.steps.replaceChildren();
    state.stepBtns = [];
    for (let i = 0; i < STEPS; i += 1) {
      const btn = el('button', 'step');
      btn.type = 'button';
      btn.dataset.step = String(i);
      btn.disabled = true;
      btn.append(el('span', 'step-num', pad2(i + 1)), el('span', 'step-pad'));
      btn.addEventListener('click', () => {
        if (btn.disabled || !hasAudio() || state.isRecording) return;
        const current = state.pattern[i];
        state.pattern[i] = current === state.selectedPad ? null : state.selectedPad;
        renderSteps();
        syncControls();
        announce(state.pattern[i] === null ? `Step ${i + 1} cleared.` : `Step ${i + 1} set to pad ${state.pattern[i] + 1}.`);
      });
      ui.steps.appendChild(btn);
      state.stepBtns.push(btn);
    }
  }

  function applyPlayheadUI() {
    state.stepBtns.forEach((btn, i) => {
      const on = state.isPlaying && state.playStep === i;
      btn.classList.toggle('is-current', on);
      if (on) btn.setAttribute('aria-current', 'step');
      else btn.removeAttribute('aria-current');
    });
  }

  function renderSteps() {
    const n = sliceCount();
    const disabled = !hasAudio() || state.isRecording;
    state.stepBtns.forEach((btn, i) => {
      const raw = state.pattern[i];
      const valid = Number.isInteger(raw) && raw >= 0 && raw < n;
      const padEl = btn.querySelector('.step-pad');
      btn.disabled = disabled;
      btn.classList.toggle('is-filled', valid);
      if (valid) {
        btn.dataset.pad = String(raw);
        padEl.textContent = `P${raw + 1}`;
        btn.setAttribute('aria-label', `Step ${i + 1}, pad ${raw + 1}. Tap to clear.`);
      } else {
        delete btn.dataset.pad;
        padEl.textContent = '';
        btn.setAttribute('aria-label', `Step ${i + 1}, empty. Tap to place pad ${state.selectedPad + 1}.`);
      }
    });
    applyPlayheadUI();
  }

  function renderSelection() {
    if (!hasAudio()) {
      state.selectedBoundary = -1;
      ui.selectedSliceChip.textContent = '—';
      ui.sliceInfo.textContent = 'Load a loop to edit a slice.';
      ui.sliceGain.disabled = true;
      ui.sliceNudge.disabled = true;
      ui.reverseBtn.disabled = true;
      ui.reverseBtn.setAttribute('aria-pressed', 'false');
      ui.reverseBtn.textContent = 'Reverse: off';
      ui.sliceGainOut.textContent = '100%';
      ui.sliceNudgeOut.textContent = '0 ms';
      return;
    }
    const n = sliceCount();
    state.selectedPad = clamp(state.selectedPad, 0, n - 1);
    if (state.selectedBoundary < 1 || state.selectedBoundary > n - 1) state.selectedBoundary = -1;
    const i = state.selectedPad;
    const props = state.sliceProps[i] || defaultSliceProps();
    const timing = getSliceTiming(i);
    const rawStart = state.boundaries[i];
    const rawEnd = state.boundaries[i + 1];
    ui.selectedSliceChip.textContent = `SLICE ${pad2(i + 1)}`;
    if (timing && props.nudgeMs !== 0) {
      ui.sliceInfo.textContent =
        `Pad ${i + 1}: ${rawStart.toFixed(2)}–${rawEnd.toFixed(2)} s. Nudge ${props.nudgeMs > 0 ? '+' : ''}${props.nudgeMs} ms uses audio at ${timing.start.toFixed(2)}–${timing.end.toFixed(2)} s.`;
    } else if (timing) {
      ui.sliceInfo.textContent = `Pad ${i + 1}: ${rawStart.toFixed(2)}–${rawEnd.toFixed(2)} s (${Math.max(1, Math.round((timing.end - timing.start) * 1000))} ms).`;
    } else {
      ui.sliceInfo.textContent = 'This slice is too short to play. Move a cut.';
    }
    const gainPct = Math.round(clamp(props.gain, 0, 1.5) * 100);
    ui.sliceGain.value = String(gainPct);
    ui.sliceGainOut.textContent = `${gainPct}%`;
    ui.sliceNudge.value = String(props.nudgeMs);
    ui.sliceNudgeOut.textContent = `${props.nudgeMs > 0 ? '+' : ''}${props.nudgeMs} ms`;
    ui.reverseBtn.setAttribute('aria-pressed', String(Boolean(props.reverse)));
    ui.reverseBtn.textContent = props.reverse ? 'Reverse: on' : 'Reverse: off';
  }

  function renderReadouts() {
    const s = state.settings;
    const dur = loopDuration();
    ui.loopReadout.textContent = `${dur.toFixed(2)} s`;
    ui.loopModeBtns.forEach((btn) => {
      const on = btn.dataset.loopMode === s.loopMode;
      btn.classList.toggle('is-active', on);
      btn.setAttribute('aria-pressed', String(on));
    });
    ui.barsField.hidden = s.loopMode !== 'bars';
    ui.bpmField.hidden = s.loopMode !== 'bars';
    ui.secondsField.hidden = s.loopMode !== 'seconds';
    ui.barsInput.value = String(s.bars);
    ui.bpmInput.value = String(s.bpm);
    ui.bpmOut.textContent = String(s.bpm);
    ui.secondsInput.value = String(s.seconds);
    ui.secondsOut.textContent = s.seconds.toFixed(1);
    ui.pitchInput.value = String(s.pitch);
    ui.pitchOut.textContent = `${s.pitch > 0 ? '+' : ''}${s.pitch} st`;
    ui.speedInput.value = String(s.speed);
    ui.speedOut.textContent = `${s.speed.toFixed(2)}×`;
    ui.swingInput.value = String(s.swing);
    ui.swingOut.textContent = `${s.swing}%`;
    ui.sensitivity.value = String(state.sensitivity);
    ui.sensitivityOut.textContent = String(state.sensitivity);
    ui.loopHint.textContent = s.loopMode === 'bars'
      ? 'The 16 steps fill the loop once. Bar length follows BPM.'
      : 'The 16 steps fill the loop once. Seconds set the loop length.';
    ui.snapBtn.setAttribute('aria-pressed', String(Boolean(s.snap)));
    ui.snapBtn.textContent = s.snap ? 'Snap: on' : 'Snap: off';
  }

  function updateWaveHint() {
    if (!hasAudio()) {
      ui.waveHint.textContent = 'Load a loop to find slice points.';
      return;
    }
    const n = sliceCount();
    if (state.selectedBoundary >= 1 && state.selectedBoundary <= n - 1) {
      const t = state.boundaries[state.selectedBoundary];
      ui.waveHint.textContent = `Cut ${state.selectedBoundary} at ${t.toFixed(2)} s selected. Drag it, or press Remove cut.`;
      return;
    }
    ui.waveHint.textContent = n >= MAX_SLICES
      ? 'Drag a cut line to move it. Eight slices is the limit. Press a cut, then Remove cut to free a pad.'
      : 'Drag a cut line to move it. Tap empty waveform to add a cut (up to 8 slices).';
  }

  function updateSliceReadout() {
    if (!hasAudio()) {
      ui.sliceReadout.textContent = '0 slices';
      return;
    }
    const n = sliceCount();
    ui.sliceReadout.textContent = `${n} slice${n === 1 ? '' : 's'} · ${state.duration.toFixed(2)} s`;
  }

  function renderAll() {
    ui.waveEmpty.hidden = hasAudio();
    renderWaveform();
    renderSelection();
    renderPads();
    renderSteps();
    renderReadouts();
    updateWaveHint();
    updateSliceReadout();
    syncControls();
  }
