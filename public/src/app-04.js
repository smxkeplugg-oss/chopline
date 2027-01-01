  /* ---------- Manual cut editing ---------- */

  function normalizePointList(raw, duration) {
    const nums = raw.map(Number).filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
    const out = [0];
    for (const p of nums) {
      const v = r4(p);
      if (v <= 0 || v >= duration) continue;
      if (v - out[out.length - 1] >= 0.02 && duration - v >= 0.02) out.push(v);
    }
    out.push(duration);
    if (out.length > MAX_SLICES + 1) return evenlySplit(duration, MAX_SLICES);
    return out;
  }

  function syncInputsFromSettings() {
    renderReadouts();
  }

  function applyAutoSlice() {
    if (!hasAudio() || state.isRecording || state.isRendering || state.isSaving) return;
    if (state.isPlaying) stopPattern({ silent: true });
    const result = computeAutoSlice(state.audioBuffer, state.sensitivity);
    const points = normalizePointList(result.foundTransients ? result.points : evenlySplit(state.duration, 4), state.duration);
    const n = points.length - 1;
    const oldProps = state.sliceProps;
    state.boundaries = points;
    state.sliceProps = Array.from({ length: n }, (_, i) => (oldProps[i] ? { ...oldProps[i] } : defaultSliceProps()));
    state.pattern = state.pattern.map((p) => (Number.isInteger(p) && p >= 0 && p < n ? p : null));
    state.selectedPad = clamp(state.selectedPad, 0, n - 1);
    state.selectedBoundary = -1;
    state.reverseCache.clear();
    setStatus(
      'ok',
      result.foundTransients
        ? `Auto slice found ${n} slice${n === 1 ? '' : 's'} from transients.`
        : `No clear hits found. Auto slice made ${n} even slices.`
    );
    renderAll();
  }

  function addCutAt(rawT) {
    if (!hasAudio() || state.isRecording || state.isRendering || state.isSaving) return false;
    const n = sliceCount();
    if (n >= MAX_SLICES) {
      setStatus('error', 'The 8 pads hold 8 slices. Remove a cut before adding another.');
      return false;
    }
    let t = rawT;
    if (state.settings.snap) {
      const grid = state.duration / STEPS;
      t = Math.round(t / grid) * grid;
    }
    t = clamp(t, MIN_GAP, state.duration - MIN_GAP);
    let k = state.boundaries.findIndex((value, idx) => idx > 0 && t < value) - 1;
    if (k < 0) k = n - 1;
    if (k < 0) k = 0;
    if (k > n - 1) k = n - 1;
    if (t - state.boundaries[k] < MIN_GAP || state.boundaries[k + 1] - t < MIN_GAP) {
      setStatus('error', 'That cut is too close to another cut. Leave at least 0.04 s between cuts.');
      return false;
    }
    t = r4(t);
    state.boundaries.splice(k + 1, 0, t);
    state.sliceProps.splice(k + 1, 0, defaultSliceProps());
    state.pattern = state.pattern.map((p) => (Number.isInteger(p) && p > k ? p + 1 : p));
    if (state.selectedPad > k) state.selectedPad += 1;
    state.selectedBoundary = k + 1;
    state.reverseCache.clear();
    setStatus('ok', `Cut added at ${t.toFixed(2)} s. Drag it, or press Remove cut.`);
    renderAll();
    return true;
  }

  function removeSelectedCut() {
    if (!hasAudio() || state.isRecording || state.isRendering || state.isSaving) return;
    const b = state.selectedBoundary;
    const n = sliceCount();
    if (b < 1 || b > n - 1) return;
    state.boundaries.splice(b, 1);
    state.sliceProps.splice(b, 1);
    state.pattern = state.pattern.map((p) => {
      if (!Number.isInteger(p)) return p;
      if (p === b) return b - 1;
      if (p > b) return p - 1;
      return p;
    });
    if (state.selectedPad === b) state.selectedPad = b - 1;
    else if (state.selectedPad > b) state.selectedPad -= 1;
    state.selectedPad = clamp(state.selectedPad, 0, sliceCount() - 1);
    state.selectedBoundary = -1;
    state.reverseCache.clear();
    setStatus('ok', `Cut removed. ${sliceCount()} slice${sliceCount() === 1 ? '' : 's'} left.`);
    renderAll();
  }

  function toggleSnap() {
    if (!hasAudio() || state.isRecording || state.isRendering || state.isSaving) return;
    state.settings.snap = !state.settings.snap;
    syncControls();
    announce(state.settings.snap ? 'Snap to the 16-step grid is on.' : 'Snap is off.');
  }

  function canvasPoint(event, canvas) {
    const rect = canvas.getBoundingClientRect();
    return {
      x: clamp(event.clientX - rect.left, 0, rect.width),
      y: clamp(event.clientY - rect.top, 0, rect.height),
      rect
    };
  }

  function waveXForTime(t, rect) {
    const padX = 14;
    const plotW = Math.max(1, rect.width - padX * 2);
    return padX + (clamp(t, 0, state.duration) / state.duration) * plotW;
  }

  function timeForWaveX(x, rect) {
    const padX = 14;
    const plotW = Math.max(1, rect.width - padX * 2);
    return clamp((x - padX) / plotW, 0, 1) * state.duration;
  }

  function nearestCut(x, rect) {
    if (!hasAudio()) return null;
    let best = null;
    for (let i = 1; i < sliceCount(); i += 1) {
      const dx = Math.abs(x - waveXForTime(state.boundaries[i], rect));
      if (dx <= 24 && (!best || dx < best.dx)) best = { index: i, dx };
    }
    return best;
  }

  function onWavePointerDown(event) {
    if (!hasAudio() || state.isRecording || state.isRendering || state.isSaving) return;
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    const canvas = ui.waveform;
    const pt = canvasPoint(event, canvas);
    const cut = nearestCut(pt.x, pt.rect);
    try {
      canvas.setPointerCapture(event.pointerId);
    } catch {
      /* Pointer capture is optional. */
    }
    if (cut) {
      state.dragBoundary = cut.index;
      state.dragMoved = false;
      state.pointerDownInfo = null;
      state.selectedBoundary = cut.index;
      updateWaveHint();
      syncControls();
      renderWaveform();
      event.preventDefault();
      return;
    }
    state.pointerDownInfo = {
      x: pt.x,
      y: pt.y,
      time: timeForWaveX(pt.x, pt.rect),
      pointerId: event.pointerId,
      moved: false
    };
  }

  function onWavePointerMove(event) {
    const canvas = ui.waveform;
    if (state.dragBoundary >= 0) {
      if (!hasAudio()) return;
      const pt = canvasPoint(event, canvas);
      let t = timeForWaveX(pt.x, pt.rect);
      if (state.settings.snap) {
        const grid = state.duration / STEPS;
        t = Math.round(t / grid) * grid;
      }
      const b = state.boundaries;
      const i = state.dragBoundary;
      const low = b[i - 1] + MIN_GAP;
      const high = b[i + 1] - MIN_GAP;
      if (low > high) return;
      t = r4(clamp(t, low, high));
      if (t !== b[i]) {
        b[i] = t;
        state.dragMoved = true;
        state.reverseCache.clear();
        updateWaveHint();
        renderWaveform();
      }
      event.preventDefault();
      return;
    }
    if (state.pointerDownInfo) {
      const pt = canvasPoint(event, canvas);
      if (Math.hypot(pt.x - state.pointerDownInfo.x, pt.y - state.pointerDownInfo.y) > 8) {
        state.pointerDownInfo.moved = true;
      }
    }
  }

  function onWavePointerUp(event) {
    const canvas = ui.waveform;
    try {
      if (canvas.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId);
    } catch {
      /* Pointer capture may already be gone. */
    }
    if (state.dragBoundary >= 0) {
      const idx = state.dragBoundary;
      const moved = state.dragMoved;
      state.dragBoundary = -1;
      state.dragMoved = false;
      if (moved) {
        setStatus('ok', `Cut ${idx} moved to ${state.boundaries[idx].toFixed(2)} s.`);
        renderAll();
      } else {
        updateWaveHint();
        syncControls();
      }
      return;
    }
    if (state.pointerDownInfo) {
      const info = state.pointerDownInfo;
      state.pointerDownInfo = null;
      if (!info.moved && info.pointerId === event.pointerId) addCutAt(info.time);
    }
  }

  function onWavePointerCancel() {
    const wasDragging = state.dragBoundary >= 0;
    state.dragBoundary = -1;
    state.dragMoved = false;
    state.pointerDownInfo = null;
    if (wasDragging) renderAll();
  }

  /* ---------- Loading loops ---------- */

  function defaultPackName(fileName) {
    const base = String(fileName || '')
      .replace(/\.[^.]+$/, '')
      .replace(/\s+/g, ' ')
      .trim();
    return Array.from(base).slice(0, 64).join('') || 'My chop pack';
  }

  function normalizeLoadedSettings(raw) {
    const s = { ...DEFAULT_SETTINGS };
    if (!raw || typeof raw !== 'object') return s;
    const pitch = Number(raw.pitch);
    const speed = Number(raw.speed);
    const swing = Number(raw.swing);
    const bars = Number(raw.bars);
    const seconds = Number(raw.seconds);
    const bpm = Number(raw.bpm);
    s.pitch = Number.isFinite(pitch) ? clamp(Math.round(pitch), -12, 12) : 0;
    s.speed = Number.isFinite(speed) ? clamp(roundTo(speed, 2), 0.5, 2) : 1;
    s.swing = Number.isFinite(swing) ? clamp(Math.round(swing), 0, 60) : 0;
    s.loopMode = raw.loopMode === 'seconds' ? 'seconds' : 'bars';
    s.bars = BARS_ALLOWED.includes(bars) ? bars : 1;
    s.seconds = Number.isFinite(seconds) ? clamp(roundTo(seconds, 1), 1, 30) : 2;
    s.bpm = Number.isFinite(bpm) ? clamp(Math.round(bpm), 60, 200) : 120;
    s.snap = typeof raw.snap === 'boolean' ? raw.snap : true;
    return s;
  }

  function updateLoadPrompt() {
    if (state.pendingPack) {
      const pack = state.pendingPack;
      ui.dropTitle.textContent = `Load the matching loop for “${pack.name}”`;
      ui.dropHint.textContent = `Choose the original audio file. The pack stores the recipe only. Its hash starts ${String(pack.contentHash || '').slice(0, 12)}…`;
      ui.fileBtn.textContent = 'Choose matching audio';
      return;
    }
    if (hasAudio()) {
      ui.dropTitle.textContent = 'Load a different loop';
      ui.dropHint.textContent = `Drop a file here or choose a new one. 1 to 30 seconds. Current: ${state.fileName}`;
      ui.fileBtn.textContent = 'Choose audio file';
      return;
    }
    ui.dropTitle.textContent = 'Drop a loop here';
    ui.dropHint.textContent = 'WAV, MP3, or anything your browser can decode. You can also paste a file with Ctrl+V on desktop.';
    ui.fileBtn.textContent = 'Choose audio file';
  }

  function resetFileInput() {
    ui.fileInput.value = '';
  }

  function applyPackState(pack) {
    if (!state.audioBuffer) throw new Error('Load the loop first.');
    const dur = state.duration;
    if (!pack || !Array.isArray(pack.slicePoints)) throw new Error('This pack has no slice points.');
    if (Math.abs(Number(pack.duration) - dur) > 0.05) throw new Error('This pack was cut for a different loop length.');
    const points = pack.slicePoints.map(Number);
    if (points.length < 2 || points.length > MAX_SLICES + 1 || points.some((p) => !Number.isFinite(p))) {
      throw new Error('This pack has invalid slice points.');
    }
    if (Math.abs(points[0]) > 0.001 || Math.abs(points[points.length - 1] - dur) > 0.06) {
      throw new Error('This pack does not fit this loop.');
    }
    const clean = points.slice();
    clean[0] = 0;
    clean[clean.length - 1] = dur;
    for (let i = 1; i < clean.length; i += 1) {
      if (clean[i] - clean[i - 1] < 0.015) throw new Error('This pack has slices that are too close together.');
    }
    const n = clean.length - 1;
    state.boundaries = clean.map((p) => roundTo(p, 6));
    state.sliceProps = Array.from({ length: n }, (_, i) => {
      const s = Array.isArray(pack.slices) ? pack.slices[i] : null;
      return {
        reverse: Boolean(s && s.reverse),
        gain: s && Number.isFinite(Number(s.gain)) ? clamp(Number(s.gain), 0, 1.5) : 1,
        nudgeMs: s && Number.isFinite(Number(s.nudgeMs)) ? clamp(Math.round(Number(s.nudgeMs)), -100, 100) : 0
      };
    });
    const sourcePattern = Array.isArray(pack.pattern) ? pack.pattern : [];
    state.pattern = Array.from({ length: STEPS }, (_, i) => {
      const v = sourcePattern[i];
      return Number.isInteger(v) && v >= 0 && v < n ? v : null;
    });
    state.settings = normalizeLoadedSettings(pack.settings);
    state.selectedPad = 0;
    state.selectedBoundary = -1;
    state.reverseCache.clear();
    syncInputsFromSettings();
    const packName = Array.from(String(pack.name || 'Shared pack')).slice(0, 64).join('') || 'Shared pack';
    ui.packName.value = packName;
    ui.saveResult.hidden = true;
    ui.saveResult.replaceChildren();
  }

  async function loadFile(file) {
    if (!file) return;
    if (state.isRendering || state.isSaving) {
      setStatus('error', 'Wait for the current render or save to finish before loading another loop.');
      resetFileInput();
      return;
    }
    const token = (state.loadToken += 1);
    const name = file.name || 'audio file';
    const looksAudio =
      (file.type && file.type.startsWith('audio/')) ||
      /\.(wav|wave|mp3|m4a|aac|ogg|oga|flac|opus|weba|webm)$/i.test(name);
    if (!looksAudio) {
      setStatus('error', `“${name}” does not look like audio. Pick a WAV, MP3, or another audio file.`);
      resetFileInput();
      return;
    }
    if (file.size === 0) {
      setStatus('error', 'That file is empty.');
      resetFileInput();
      return;
    }
    if (file.size > 100 * 1024 * 1024) {
      setStatus('error', 'That file is over 100 MB. Use a loop from 1 to 30 seconds.');
      resetFileInput();
      return;
    }

    setStatus('', `Reading “${name}”…`);
    try {
      const arrayBuffer = await file.arrayBuffer();
      if (token !== state.loadToken) return;
      if (!(window.crypto && window.crypto.subtle)) {
        throw new Error('This browser cannot hash files for saving packs. Open Chopline over HTTPS.');
      }
      const digest = await window.crypto.subtle.digest('SHA-256', arrayBuffer);
      const hash = Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, '0')).join('');
      if (token !== state.loadToken) return;

      const ctx = getAudioCtx();
      let decoded;
      try {
        decoded = await ctx.decodeAudioData(arrayBuffer.slice(0));
      } catch {
        throw new Error('This browser could not decode that file. Try a WAV or MP3.');
      }
      if (token !== state.loadToken) return;
      if (!decoded || !decoded.length) throw new Error('That audio file has no playable samples.');
      const dur = decoded.duration;
      if (dur < MIN_LOOP || dur > MAX_LOOP) {
        throw new Error(`This loop is ${dur.toFixed(2)} seconds. Chopline takes loops from 1 to 30 seconds.`);
      }

      const pending = state.pendingPack;
      if (pending && hash !== pending.contentHash) {
        throw new Error(`That audio file does not match the shared pack “${pending.name}”. Load the same loop the pack was made from.`);
      }

      if (state.isPlaying) stopPattern({ silent: true });
      cancelRecording();
      stopLiveSources();
      state.audioBuffer = decoded;
      state.duration = dur;
      state.fileName = name;
      state.contentHash = hash;
      state.peaks = computePeaks(decoded, 4096);
      state.reverseCache.clear();
      state.selectedBoundary = -1;
      state.selectedPad = 0;
      ui.exportStatus.textContent = '';
      ui.exportStatus.className = 'export-status';
      ui.saveResult.hidden = true;
      ui.saveResult.replaceChildren();

      if (pending) {
        applyPackState(pending);
        state.pendingPack = null;
        ui.sharePanel.hidden = true;
        setStatus('ok', `Loaded “${name}” (${dur.toFixed(2)} s) and applied the shared pack “${pending.name}”.`);
      } else {
        state.settings = { ...DEFAULT_SETTINGS };
        state.pattern = new Array(STEPS).fill(null);
        const result = computeAutoSlice(decoded, state.sensitivity);
        const points = normalizePointList(result.foundTransients ? result.points : evenlySplit(dur, 4), dur);
        const n = points.length - 1;
        state.boundaries = points;
        state.sliceProps = Array.from({ length: n }, () => defaultSliceProps());
        syncInputsFromSettings();
        ui.packName.value = defaultPackName(name);
        const how = result.foundTransients
          ? `Auto slice found ${n} slice${n === 1 ? '' : 's'} from transients.`
          : `No clear hits found, so auto slice made ${n} even slices.`;
        setStatus('ok', `Loaded “${name}” (${dur.toFixed(2)} s). ${how}`);
      }
      updateLoadPrompt();
      renderAll();
      announce('Loop loaded.');
    } catch (error) {
      if (token !== state.loadToken) return;
      console.error(error);
      setStatus('error', error && error.message ? error.message : 'Could not load that audio file.');
    } finally {
      if (token === state.loadToken) resetFileInput();
    }
  }

  /* ---------- Saving packs ---------- */

  function renderSaveResult(pack, existing) {
    const fragment = document.createDocumentFragment();
    const line = el('p');
    line.appendChild(el('strong', 'saved-title', existing ? 'Already in the registry.' : 'Saved.'));
    line.append(
      existing
        ? ` No duplicate was saved. This audio hash belongs to “${pack.name}”.`
        : ' Your share link is ready. It holds the recipe, not the audio.'
    );
    fragment.appendChild(line);
    const fullUrl = `${location.origin}${pack.sharePath}`;
    const link = el('a', 'share-link', fullUrl);
    link.href = pack.sharePath;
    fragment.appendChild(link);
    const copy = el('button', 'btn btn-small', 'Copy link');
    copy.type = 'button';
    copy.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(fullUrl);
        copy.textContent = 'Link copied';
        announce('Share link copied.');
        window.setTimeout(() => {
          copy.textContent = 'Copy link';
        }, 2000);
      } catch {
        copy.textContent = 'Select the link to copy';
      }
    });
    fragment.appendChild(copy);
    ui.saveResult.replaceChildren(fragment);
    ui.saveResult.hidden = false;
  }

  async function savePack() {
    if (!hasAudio() || state.isSaving || state.isRecording || state.isRendering) return;
    const name = ui.packName.value.replace(/\s+/g, ' ').trim();
    if (!name) {
      ui.saveResult.hidden = false;
      ui.saveResult.replaceChildren(el('p', 'is-error', 'Give the pack a name first.'));
      ui.packName.focus();
      return;
    }
    if (!state.contentHash) {
      ui.saveResult.hidden = false;
      ui.saveResult.replaceChildren(el('p', 'is-error', 'This browser did not hash the audio. Load the loop again.'));
      return;
    }
    state.isSaving = true;
    ui.saveResult.hidden = false;
    ui.saveResult.replaceChildren(el('p', '', 'Saving pack…'));
    syncControls();
    try {
      const n = sliceCount();
      const payout = {
        name,
        contentHash: state.contentHash,
        duration: roundTo(state.duration, 6),
        slicePoints: state.boundaries.map((p) => roundTo(p, 6)),
        slices: state.sliceProps.slice(0, n).map((s) => ({
          reverse: Boolean(s.reverse),
          gain: roundTo(clamp(s.gain, 0, 1.5), 3),
          nudgeMs: roundTo(clamp(s.nudgeMs, -100, 100), 1)
        })),
        pattern: state.pattern.map((p) => (Number.isInteger(p) && p >= 0 && p < n ? p : null)),
        settings: {
          pitch: state.settings.pitch,
          speed: roundTo(state.settings.speed, 3),
          swing: state.settings.swing,
          loopMode: state.settings.loopMode,
          bars: state.settings.bars,
          seconds: roundTo(state.settings.seconds, 2),
          bpm: state.settings.bpm,
          snap: Boolean(state.settings.snap)
        }
      };
      const response = await fetch('/api/packs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(payout)
      });
      const data = await response.json().catch(() => null);
      if (!response.ok || !data || !data.ok) {
        throw new Error(data && data.message ? data.message : 'The pack could not be saved right now.');
      }
      renderSaveResult(data.pack, Boolean(data.existing));
      announce(data.existing ? 'This pack was already saved. No duplicate was made.' : 'Pack saved.');
    } catch (error) {
      console.error(error);
      const message = error && error.message ? error.message : 'Could not save the pack. Check your connection and try again.';
      ui.saveResult.hidden = false;
      ui.saveResult.replaceChildren(el('p', 'is-error', message));
      announce('Pack was not saved.');
    } finally {
      state.isSaving = false;
      syncControls();
    }
  }
