  /* ---------- Control state ---------- */

  function syncControls() {
    const has = hasAudio();
    const recording = state.isRecording;
    const busy = state.isRendering;
    const saving = state.isSaving;
    const lockEdit = recording || busy;
    const hasHits = patternHasHits();
    const n = sliceCount();
    const boundarySelected = state.selectedBoundary >= 1 && state.selectedBoundary <= n - 1;

    ui.autoSliceBtn.disabled = !has || lockEdit;
    ui.addCutBtn.disabled = !has || lockEdit || n >= MAX_SLICES;
    ui.removeCutBtn.disabled = !has || lockEdit || !boundarySelected;
    ui.snapBtn.disabled = !has || lockEdit;
    ui.snapBtn.setAttribute('aria-pressed', String(Boolean(state.settings.snap)));
    ui.snapBtn.textContent = state.settings.snap ? 'Snap: on' : 'Snap: off';
    ui.sensitivity.disabled = !has || lockEdit;
    ui.sensRow.hidden = !has;

    ui.pitchInput.disabled = !has || lockEdit;
    ui.speedInput.disabled = !has || lockEdit;
    ui.swingInput.disabled = !has || lockEdit;
    ui.loopModeBtns.forEach((btn) => {
      btn.disabled = !has || lockEdit;
    });
    ui.barsInput.disabled = !has || lockEdit;
    ui.secondsInput.disabled = !has || lockEdit;
    ui.bpmInput.disabled = !has || lockEdit;

    ui.sliceGain.disabled = !has || lockEdit;
    ui.sliceNudge.disabled = !has || lockEdit;
    ui.reverseBtn.disabled = !has || lockEdit;

    for (let i = 0; i < MAX_SLICES; i += 1) {
      const ref = state.padRefs[i];
      if (!ref) continue;
      ref.btn.disabled = !has || i >= n || (busy && !recording);
    }

    state.stepBtns.forEach((btn) => {
      btn.disabled = !has || lockEdit;
    });
    ui.clearPatternBtn.disabled = !has || lockEdit || !hasHits;
    ui.playBtn.disabled = !has || lockEdit || !hasHits;
    ui.playBtnLabel.textContent = state.isPlaying ? 'Stop pattern' : 'Play pattern';
    ui.playIcon.textContent = state.isPlaying ? '■' : '▶';

    ui.renderBtn.disabled = !has || lockEdit || !hasHits;
    ui.renderBtn.textContent = busy && state.renderMode === 'pattern' ? 'Rendering…' : 'Render pattern WAV';
    ui.recordBtn.disabled = !has || busy;
    ui.recordBtn.classList.toggle('is-recording', recording);
    if (recording) {
      const elapsed = clamp((audioCtx ? audioCtx.currentTime : 0) - state.recStartCtx, 0, loopDuration());
      ui.recordBtnLabel.textContent = `Stop & render (${elapsed.toFixed(1)} / ${loopDuration().toFixed(1)} s)`;
    } else {
      ui.recordBtnLabel.textContent = 'Record pads';
    }
    ui.slicePackBtn.disabled = !has || lockEdit;
    ui.slicePackBtn.textContent = busy && state.renderMode === 'slices' ? 'Packing slices…' : 'Export slice pack (.zip)';

    ui.fileInput.disabled = busy || saving;
    ui.packName.disabled = !has || saving;
    ui.savePackBtn.disabled = !has || lockEdit || saving;
    ui.savePackBtn.textContent = saving ? 'Saving…' : 'Save chop pack';

    if (!has) {
      ui.exportHint.textContent = 'Load a loop to render it.';
    } else if (recording) {
      ui.exportHint.textContent = 'Recording pads. Tap pads now. Stops by itself when the loop ends.';
    } else if (!hasHits) {
      ui.exportHint.textContent = 'Place steps to render a pattern. Record pads for a live take, up to one loop long.';
    } else {
      ui.exportHint.textContent = 'Render the pattern, record a pad take, or export each slice as its own WAV inside a ZIP.';
    }

    ui.seqHint.textContent = !has
      ? 'Load a loop, then place pads on the steps.'
      : `Pad ${state.selectedPad + 1} is selected. Tap a step to place it. Tap a step that holds this pad to clear it.`;
  }

  /* ---------- Hit scheduling ---------- */

  function scheduleHit(ctx, destination, padIndex, when) {
    if (!hasAudio() || padIndex < 0 || padIndex >= sliceCount()) return null;
    const timing = getSliceTiming(padIndex);
    if (!timing) return null;
    const props = state.sliceProps[padIndex] || defaultSliceProps();
    const gainValue = clamp(props.gain, 0, 1.5);
    if (gainValue <= 0) return null;

    let buffer;
    let offset;
    let bufferDuration;
    if (props.reverse) {
      buffer = getReversedBuffer(padIndex);
      if (!buffer) return null;
      offset = 0;
      bufferDuration = buffer.duration;
    } else {
      buffer = state.audioBuffer;
      offset = timing.start;
      bufferDuration = timing.end - timing.start;
    }
    if (bufferDuration <= 0) return null;

    const speed = clamp(state.settings.speed, 0.5, 2);
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.playbackRate.value = speed;
    if (src.detune) src.detune.value = state.settings.pitch * 100;

    const gain = ctx.createGain();
    const outDuration = bufferDuration / speed;
    const startAt = Math.max(0, when);
    const fade = Math.min(0.006, Math.max(0.001, outDuration * 0.2));
    gain.gain.setValueAtTime(gainValue, startAt);
    gain.gain.setValueAtTime(gainValue, startAt + Math.max(0, outDuration - fade));
    gain.gain.linearRampToValueAtTime(0.00001, startAt + outDuration);

    src.connect(gain);
    gain.connect(destination);
    src.start(startAt, offset, bufferDuration);
    return { src, gain, outDuration };
  }

  function trackLiveSource(src, gain) {
    const item = { src, gain };
    state.activeSources.add(item);
    src.onended = () => {
      state.activeSources.delete(item);
      try {
        src.disconnect();
        gain.disconnect();
      } catch {
        /* Already disconnected. */
      }
    };
    return item;
  }

  function stopLiveSources() {
    for (const item of Array.from(state.activeSources)) {
      try {
        item.src.onended = null;
        item.src.stop();
        item.src.disconnect();
        item.gain.disconnect();
      } catch {
        /* Already stopped. */
      }
      state.activeSources.delete(item);
    }
  }

  function triggerPad(index, options = {}) {
    if (!hasAudio() || index < 0 || index >= sliceCount()) return false;
    const ctx = resumeAudio();
    const when = options.when !== undefined ? options.when : ctx.currentTime + 0.004;
    const hit = scheduleHit(ctx, ctx.destination, index, Math.max(when, ctx.currentTime + 0.001));
    const padRef = state.padRefs[index];
    if (padRef) {
      padRef.btn.classList.add('is-hit');
      padRef.btn.dataset.hits = String(Number(padRef.btn.dataset.hits || '0') + 1);
      window.clearTimeout(padRef.btn._hitTimer);
      padRef.btn._hitTimer = window.setTimeout(() => padRef.btn.classList.remove('is-hit'), 140);
    }
    if (!hit) {
      announce(`Pad ${index + 1} is silent. Slice gain is zero.`);
      return false;
    }
    trackLiveSource(hit.src, hit.gain);
    if (state.isRecording) {
      const t = Math.max(when, ctx.currentTime + 0.001) - state.recStartCtx;
      if (t >= 0 && t < loopDuration()) state.recEvents.push({ pad: index, time: t });
    }
    announce(`Pad ${index + 1} played, slice ${index + 1}.`);
    return true;
  }

  function handlePadPress(index) {
    if (!hasAudio() || index < 0 || index >= sliceCount()) return;
    if (state.selectedPad !== index) {
      state.selectedPad = index;
      state.selectedBoundary = -1;
      renderSelection();
      renderPads();
      renderSteps();
      updateWaveHint();
      updateSliceReadout();
      renderWaveform();
      syncControls();
    }
    triggerPad(index);
  }

  /* ---------- Pattern transport ---------- */

  function applyPlayhead() {
    applyPlayheadUI();
  }

  function schedulerTick() {
    if (!state.isPlaying || !audioCtx) return;
    const ctx = audioCtx;
    const stepDur = loopDuration() / STEPS;
    const horizon = ctx.currentTime + 0.12;
    if (state.nextStepTime < ctx.currentTime - 0.25) {
      const skip = Math.ceil((ctx.currentTime - state.nextStepTime) / stepDur);
      state.nextStepTime += skip * stepDur;
      state.nextStep = (state.nextStep + skip) % STEPS;
      state.playheadEvents = [];
    }
    let guard = 0;
    while (state.nextStepTime < horizon && guard < 64) {
      guard += 1;
      const step = state.nextStep;
      const pad = state.pattern[step];
      let when = state.nextStepTime;
      if (step % 2 === 1) when += stepDur * (state.settings.swing / 100) * 0.5;
      if (Number.isInteger(pad) && pad >= 0 && pad < sliceCount() && when >= ctx.currentTime - 0.02) {
        const hit = scheduleHit(ctx, ctx.destination, pad, Math.max(when, ctx.currentTime + 0.002));
        if (hit) trackLiveSource(hit.src, hit.gain);
      }
      state.playheadEvents.push({ step, time: when });
      if (state.playheadEvents.length > 96) {
        state.playheadEvents.splice(0, state.playheadEvents.length - 96);
      }
      state.nextStep = (step + 1) % STEPS;
      state.nextStepTime += stepDur;
    }
  }

  function playheadLoop() {
    if (!state.isPlaying || !audioCtx) return;
    const now = audioCtx.currentTime;
    const events = state.playheadEvents;
    while (events.length > 1 && events[1].time <= now) events.shift();
    let current = -1;
    if (events.length && events[0].time <= now) {
      const stepDur = loopDuration() / STEPS;
      if (now - events[0].time <= stepDur * 1.25) current = events[0].step;
    }
    if (current !== state.playStep) {
      state.playStep = current;
      applyPlayhead();
    }
    state.playRaf = window.requestAnimationFrame(playheadLoop);
  }

  function startPattern() {
    if (!hasAudio() || state.isRecording || state.isRendering || state.isSaving || !patternHasHits()) return;
    const ctx = resumeAudio();
    if (state.playTimer) window.clearInterval(state.playTimer);
    if (state.playRaf) window.cancelAnimationFrame(state.playRaf);
    state.isPlaying = true;
    state.playStep = -1;
    state.playheadEvents = [];
    state.nextStep = 0;
    state.nextStepTime = ctx.currentTime + 0.08;
    schedulerTick();
    state.playTimer = window.setInterval(schedulerTick, 25);
    state.playRaf = window.requestAnimationFrame(playheadLoop);
    renderSteps();
    syncControls();
    setExportStatus('Pattern playing. Press Stop pattern to end.', '');
    announce('Pattern playing.');
  }

  function stopPattern(options = {}) {
    if (state.playTimer) {
      window.clearInterval(state.playTimer);
      state.playTimer = null;
    }
    if (state.playRaf) {
      window.cancelAnimationFrame(state.playRaf);
      state.playRaf = null;
    }
    const wasPlaying = state.isPlaying;
    state.isPlaying = false;
    state.playStep = -1;
    state.playheadEvents = [];
    state.nextStep = 0;
    stopLiveSources();
    if (ui.steps) {
      renderSteps();
      syncControls();
    }
    if (!options.silent && wasPlaying) {
      setExportStatus('Pattern stopped.', '');
      announce('Pattern stopped.');
    }
  }

  /* ---------- Pad recording ---------- */

  function startRecording() {
    if (!hasAudio() || state.isRecording || state.isRendering || state.isSaving) return;
    if (state.isPlaying) stopPattern({ silent: true });
    stopLiveSources();
    const ctx = resumeAudio();
    state.isRecording = true;
    state.recEvents = [];
    state.recStartCtx = ctx.currentTime + 0.06;
    const dur = loopDuration();
    setExportStatus('Recording pads. Tap pads now. Auto-stops after the loop.', '');
    syncControls();
    renderSteps();
    if (state.recTicker) window.clearInterval(state.recTicker);
    if (state.recStopTimer) window.clearTimeout(state.recStopTimer);
    state.recTicker = window.setInterval(() => {
      if (!state.isRecording) return;
      const elapsed = ctx.currentTime - state.recStartCtx;
      const shown = clamp(elapsed, 0, dur);
      ui.recordBtnLabel.textContent = `Stop & render (${shown.toFixed(1)} / ${dur.toFixed(1)} s)`;
      if (elapsed >= dur + 0.01) finishRecording();
    }, 60);
    state.recStopTimer = window.setTimeout(() => {
      if (state.isRecording) finishRecording();
    }, Math.ceil((dur + 1.5) * 1000));
    announce('Recording pads for one loop.');
  }

  async function finishRecording() {
    if (!state.isRecording) return;
    if (state.recTicker) window.clearInterval(state.recTicker);
    if (state.recStopTimer) window.clearTimeout(state.recStopTimer);
    state.recTicker = null;
    state.recStopTimer = null;
    state.isRecording = false;
    const events = state.recEvents.slice();
    state.recEvents = [];
    renderSteps();
    syncControls();
    if (!events.length) {
      setExportStatus('No pad hits were recorded. Press Record pads and tap a pad before the loop ends.', 'error');
      return;
    }
    state.isRendering = true;
    state.renderMode = 'performance';
    setExportStatus('Rendering performance WAV…', '');
    syncControls();
    try {
      const dur = loopDuration();
      const rendered = await renderOffline(events, dur);
      const blob = encodeWav(rendered);
      downloadBlob(blob, 'chopline-performance.wav');
      trackEvent('wav_export');
      setExportStatus(
        `Performance WAV downloaded: ${events.length} pad hit${events.length === 1 ? '' : 's'}, ${dur.toFixed(2)} s.`,
        'ok'
      );
      announce('Performance WAV ready and downloaded.');
    } catch (error) {
      console.error(error);
      setExportStatus('Could not render the performance. Try again.', 'error');
    } finally {
      state.isRendering = false;
      state.renderMode = '';
      syncControls();
    }
  }

  function cancelRecording() {
    if (state.recTicker) window.clearInterval(state.recTicker);
    if (state.recStopTimer) window.clearTimeout(state.recStopTimer);
    state.recTicker = null;
    state.recStopTimer = null;
    state.isRecording = false;
    state.recEvents = [];
  }

  /* ---------- Offline rendering and exports ---------- */

  function applyEndFade(buffer, seconds) {
    const frames = Math.min(buffer.length, Math.floor(seconds * buffer.sampleRate));
    if (frames < 2) return;
    for (let c = 0; c < buffer.numberOfChannels; c += 1) {
      const data = buffer.getChannelData(c);
      for (let i = 0; i < frames; i += 1) {
        data[buffer.length - 1 - i] *= 1 - i / frames;
      }
    }
  }

  async function renderOffline(hits, duration) {
    const Ctor = offlineCtor();
    if (!Ctor) throw new Error('Offline audio rendering is not supported in this browser.');
    if (!hasAudio()) throw new Error('Load a loop first.');
    const sr = state.audioBuffer.sampleRate;
    const length = Math.max(1, Math.ceil(duration * sr));
    const ctx = new Ctor(2, length, sr);
    for (const hit of hits) {
      const pad = hit.pad;
      if (!Number.isInteger(pad) || pad < 0 || pad >= sliceCount()) continue;
      const when = Number(hit.time);
      if (!Number.isFinite(when) || when < 0 || when >= duration) continue;
      scheduleHit(ctx, ctx.destination, pad, when);
    }
    const rendered = await ctx.startRendering();
    applyEndFade(rendered, Math.min(0.008, duration * 0.25));
    return rendered;
  }

  function patternHits() {
    const dur = loopDuration();
    const stepDur = dur / STEPS;
    const hits = [];
    for (let i = 0; i < STEPS; i += 1) {
      const pad = state.pattern[i];
      if (!Number.isInteger(pad) || pad < 0 || pad >= sliceCount()) continue;
      let time = i * stepDur;
      if (i % 2 === 1) time += stepDur * (state.settings.swing / 100) * 0.5;
      if (time < dur) hits.push({ pad, time });
    }
    return hits;
  }

  async function renderPattern() {
    if (!hasAudio() || state.isRecording || state.isRendering || state.isSaving) return;
    const hits = patternHits();
    if (!hits.length) {
      setExportStatus('Place at least one step before rendering a pattern.', 'error');
      return;
    }
    state.isRendering = true;
    state.renderMode = 'pattern';
    setExportStatus('Rendering pattern WAV…', '');
    syncControls();
    try {
      const dur = loopDuration();
      const rendered = await renderOffline(hits, dur);
      const blob = encodeWav(rendered);
      downloadBlob(blob, 'chopline-pattern.wav');
      trackEvent('wav_export');
      setExportStatus(
        `Pattern WAV downloaded: ${hits.length} hit${hits.length === 1 ? '' : 's'}, ${dur.toFixed(2)} s, ${Math.max(1, Math.round(blob.size / 1024))} KB.`,
        'ok'
      );
      announce('Pattern WAV ready and downloaded.');
    } catch (error) {
      console.error(error);
      setExportStatus('Could not render the pattern. Try again.', 'error');
    } finally {
      state.isRendering = false;
      state.renderMode = '';
      syncControls();
    }
  }

  async function exportSlicePack() {
    if (!hasAudio() || state.isRecording || state.isRendering || state.isSaving) return;
    state.isRendering = true;
    state.renderMode = 'slices';
    setExportStatus('Rendering slices for the pack…', '');
    syncControls();
    try {
      const n = sliceCount();
      const speed = clamp(state.settings.speed, 0.5, 2);
      const files = [];
      for (let i = 0; i < n; i += 1) {
        const timing = getSliceTiming(i);
        if (!timing) continue;
        const sliceDuration = (timing.end - timing.start) / speed;
        const rendered = await renderOffline([{ pad: i, time: 0 }], sliceDuration);
        const wav = encodeWav(rendered);
        const data = new Uint8Array(await wav.arrayBuffer());
        files.push({ name: `chopline-slice-${pad2(i + 1)}.wav`, data });
      }
      if (!files.length) throw new Error('No playable slices to export.');
      const zip = makeZip(files);
      downloadBlob(zip, 'chopline-slices.zip');
      trackEvent('slice_pack_export');
      setExportStatus(`Slice pack downloaded: ${files.length} WAV files in one ZIP.`, 'ok');
      announce('Slice pack ready and downloaded.');
    } catch (error) {
      console.error(error);
      setExportStatus('Could not export the slice pack. Try again.', 'error');
    } finally {
      state.isRendering = false;
      state.renderMode = '';
      syncControls();
    }
  }

  function encodeWav(buffer) {
    const channels = 2;
    const frames = buffer.length;
    const sampleRate = buffer.sampleRate;
    const dataSize = frames * channels * 2;
    const out = new ArrayBuffer(44 + dataSize);
    const view = new DataView(out);
    const writeText = (offset, text) => {
      for (let i = 0; i < text.length; i += 1) view.setUint8(offset + i, text.charCodeAt(i));
    };
    writeText(0, 'RIFF');
    view.setUint32(4, 36 + dataSize, true);
    writeText(8, 'WAVE');
    writeText(12, 'fmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, channels, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * channels * 2, true);
    view.setUint16(32, channels * 2, true);
    view.setUint16(34, 16, true);
    writeText(36, 'data');
    view.setUint32(40, dataSize, true);
    const left = buffer.getChannelData(0);
    const right = buffer.numberOfChannels > 1 ? buffer.getChannelData(1) : left;
    let offset = 44;
    for (let i = 0; i < frames; i += 1) {
      const l = clamp(left[i], -1, 1);
      const r = clamp(right[i], -1, 1);
      view.setInt16(offset, l < 0 ? l * 0x8000 : l * 0x7fff, true);
      view.setInt16(offset + 2, r < 0 ? r * 0x8000 : r * 0x7fff, true);
      offset += 4;
    }
    return new Blob([out], { type: 'audio/wav' });
  }

  const CRC_TABLE = (() => {
    const table = new Uint32Array(256);
    for (let n = 0; n < 256; n += 1) {
      let c = n;
      for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      table[n] = c >>> 0;
    }
    return table;
  })();

  function crc32(data) {
    let c = 0xffffffff;
    for (let i = 0; i < data.length; i += 1) c = CRC_TABLE[(c ^ data[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  }

  function makeZip(files) {
    const encoder = new TextEncoder();
    const now = new Date();
    const dosTime = ((now.getHours() & 31) << 11) | ((now.getMinutes() & 63) << 5) | (Math.floor(now.getSeconds() / 2) & 31);
    const dosDate = (((Math.max(1980, now.getFullYear()) - 1980) & 127) << 9) | (((now.getMonth() + 1) & 15) << 5) | (now.getDate() & 31);
    const localParts = [];
    const centralParts = [];
    let offset = 0;
    for (const file of files) {
      const nameBytes = encoder.encode(file.name);
      const data = file.data;
      const crc = crc32(data);
      const size = data.length;
      const local = new Uint8Array(30 + nameBytes.length);
      const lv = new DataView(local.buffer);
      lv.setUint32(0, 0x04034b50, true);
      lv.setUint16(4, 20, true);
      lv.setUint16(6, 0x0800, true);
      lv.setUint16(8, 0, true);
      lv.setUint16(10, dosTime, true);
      lv.setUint16(12, dosDate, true);
      lv.setUint32(14, crc, true);
      lv.setUint32(18, size, true);
      lv.setUint32(22, size, true);
      lv.setUint16(26, nameBytes.length, true);
      lv.setUint16(28, 0, true);
      local.set(nameBytes, 30);
      localParts.push(local, data);

      const central = new Uint8Array(46 + nameBytes.length);
      const cv = new DataView(central.buffer);
      cv.setUint32(0, 0x02014b50, true);
      cv.setUint16(4, 20, true);
      cv.setUint16(6, 20, true);
      cv.setUint16(8, 0x0800, true);
      cv.setUint16(10, 0, true);
      cv.setUint16(12, dosTime, true);
      cv.setUint16(14, dosDate, true);
      cv.setUint32(16, crc, true);
      cv.setUint32(20, size, true);
      cv.setUint32(24, size, true);
      cv.setUint16(28, nameBytes.length, true);
      cv.setUint16(30, 0, true);
      cv.setUint16(32, 0, true);
      cv.setUint16(34, 0, true);
      cv.setUint16(36, 0, true);
      cv.setUint32(38, 0, true);
      cv.setUint32(42, offset, true);
      central.set(nameBytes, 46);
      centralParts.push(central);
      offset += local.length + size;
    }
    let centralSize = 0;
    for (const part of centralParts) centralSize += part.length;
    const eocd = new Uint8Array(22);
    const ev = new DataView(eocd.buffer);
    ev.setUint32(0, 0x06054b50, true);
    ev.setUint16(4, 0, true);
    ev.setUint16(6, 0, true);
    ev.setUint16(8, files.length, true);
    ev.setUint16(10, files.length, true);
    ev.setUint32(12, centralSize, true);
    ev.setUint32(16, offset, true);
    ev.setUint16(20, 0, true);
    return new Blob([...localParts, ...centralParts, eocd], { type: 'application/zip' });
  }

  function downloadBlob(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 15000);
  }

  function trackEvent(eventName) {
    try {
      fetch('/api/events', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ event: eventName }),
        keepalive: true
      }).catch(() => {});
    } catch {
      /* Usage counters never block local exports. */
    }
  }
