  /* ---------- Shared pack view ---------- */

  function buildPatternCells(pattern, padCount) {
    const wrap = el('div');
    const parts = [];
    let hits = 0;
    for (let i = 0; i < STEPS; i += 1) {
      const raw = Array.isArray(pattern) ? pattern[i] : null;
      const valid = Number.isInteger(raw) && raw >= 0 && raw < padCount;
      const cell = el('span', 'mini-cell');
      cell.setAttribute('aria-hidden', 'true');
      if (valid) {
        cell.classList.add('is-filled');
        cell.dataset.pad = String(raw);
        cell.textContent = `P${raw + 1}`;
        hits += 1;
      }
      wrap.appendChild(cell);
      parts.push(valid ? `step ${i + 1} pad ${raw + 1}` : `step ${i + 1} empty`);
    }
    wrap.setAttribute('role', 'img');
    wrap.setAttribute('aria-label', `Pattern with ${hits} hit${hits === 1 ? '' : 's'}: ${parts.join(', ')}.`);
    return wrap;
  }

  function closeSharePanel() {
    state.pendingPack = null;
    state.sharedPack = null;
    ui.sharePanel.hidden = true;
    ui.sharePanel.replaceChildren();
    if (location.pathname.startsWith('/p/')) history.replaceState({}, '', '/');
    updateLoadPrompt();
    announce('Showing the plain sampler.');
  }

  function renderShareError(message) {
    ui.sharePanel.replaceChildren();
    const head = el('div', 'share-head');
    head.append(el('p', 'section-label', 'SHARED CHOP PACK'));
    const close = el('button', 'btn btn-small', 'Open plain sampler');
    close.type = 'button';
    close.addEventListener('click', closeSharePanel);
    head.append(close);
    ui.sharePanel.append(
      head,
      el('h2', '', 'Pack not available'),
      el('p', 'share-sub', message),
      close
    );
    ui.sharePanel.hidden = false;
  }

  function renderSharePanel(pack) {
    ui.sharePanel.replaceChildren();
    const settings = normalizeLoadedSettings(pack.settings);
    const n = Math.max(0, (Array.isArray(pack.slicePoints) ? pack.slicePoints.length : 1) - 1);
    const dur = Number(pack.duration) || 0;
    const loopSeconds = settings.loopMode === 'bars' ? (settings.bars * 4 * 60) / settings.bpm : settings.seconds;
    const hash = String(pack.contentHash || '');

    const head = el('div', 'share-head');
    head.append(el('p', 'section-label', 'SHARED CHOP PACK'));
    const close = el('button', 'btn btn-small', 'Open plain sampler');
    close.type = 'button';
    close.addEventListener('click', closeSharePanel);
    head.append(close);

    const title = el('h2', '', pack.name || 'Shared pack');
    title.id = 'share-title';
    const sub = el(
      'p',
      'share-sub',
      'This link holds the recipe only. It has no audio. Load the matching loop on this device to use it.'
    );

    const grid = el('div', 'share-grid');
    const addCell = (label, value, valueClass = '') => {
      const cell = el('div');
      cell.append(el('span', '', label), el('strong', valueClass, value));
      grid.appendChild(cell);
    };
    addCell('Loop', `${dur.toFixed(2)} s · ${n} slice${n === 1 ? '' : 's'}`);
    addCell(
      'Length',
      settings.loopMode === 'bars'
        ? `${settings.bars} bar${settings.bars === 1 ? '' : 's'} at ${settings.bpm} BPM · ${loopSeconds.toFixed(2)} s`
        : `${settings.seconds.toFixed(1)} s · ${loopSeconds.toFixed(2)} s`
    );
    addCell(
      'Sound',
      `Pitch ${settings.pitch > 0 ? '+' : ''}${settings.pitch} st · Speed ${settings.speed.toFixed(2)}× · Swing ${settings.swing}%`
    );
    addCell('Audio hash', `sha256 ${hash.slice(0, 16)}…`, 'hash');
    const hashEl = grid.querySelector('.hash');
    if (hashEl) hashEl.title = hash;

    const pattern = buildPatternCells(pack.pattern, n);
    pattern.classList.add('share-pattern');

    const actions = el('div', 'share-actions');
    const useBtn = el('button', 'btn btn-primary', 'Use this pack');
    useBtn.type = 'button';
    useBtn.addEventListener('click', useSharedPack);
    const fileLabel = el('label', 'btn', 'Choose matching audio');
    fileLabel.htmlFor = 'file-input';
    fileLabel.addEventListener('click', () => {
      if (!state.pendingPack) {
        state.pendingPack = state.sharedPack;
        updateLoadPrompt();
      }
    });
    actions.append(useBtn, fileLabel);

    const status = el('p', 'share-status');
    status.id = 'share-status';
    status.setAttribute('role', 'status');

    ui.sharePanel.append(head, title, sub, grid, pattern, actions, status);
    ui.sharePanel.hidden = false;
  }

  function useSharedPack() {
    const pack = state.sharedPack;
    if (!pack) return;
    if (hasAudio()) {
      if (state.contentHash !== pack.contentHash) {
        setShareStatus('The loaded audio has a different hash. Load the original loop this pack was made from.', 'error');
        return;
      }
      try {
        if (state.isPlaying) stopPattern({ silent: true });
        cancelRecording();
        stopLiveSources();
        applyPackState(pack);
        state.pendingPack = null;
        updateLoadPrompt();
        renderAll();
        ui.sharePanel.hidden = true;
        setStatus('ok', `Applied the shared pack “${pack.name}” to your loaded loop.`);
        announce('Shared pack applied.');
      } catch (error) {
        setShareStatus(error && error.message ? error.message : 'Could not apply this pack.', 'error');
      }
      return;
    }
    state.pendingPack = pack;
    updateLoadPrompt();
    setShareStatus(
      `Choose the original loop for “${pack.name}”. Chopline checks the file hash before it applies the pack.`,
      ''
    );
    try {
      ui.fileInput.click();
    } catch {
      /* The matching-audio button stays available. */
    }
  }

  async function loadSharedPack(id) {
    ui.sharePanel.hidden = true;
    ui.sharePanel.replaceChildren();
    try {
      const response = await fetch(`/api/packs/${encodeURIComponent(id)}?view=1`, {
        headers: { Accept: 'application/json' },
        cache: 'no-store'
      });
      const data = await response.json().catch(() => null);
      if (!response.ok || !data || !data.ok) {
        renderShareError(data && data.message ? data.message : 'This pack link is not valid or the pack was removed.');
        return;
      }
      state.sharedPack = data.pack;
      renderSharePanel(data.pack);
    } catch {
      renderShareError('Could not load the shared pack. Check your connection and try again.');
    }
  }

  /* ---------- Public picks ---------- */

  function formatPickDate(iso) {
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return 'Date unknown';
    try {
      return new Intl.DateTimeFormat('en', { year: 'numeric', month: 'short', day: 'numeric' }).format(date);
    } catch {
      return 'Date unknown';
    }
  }

  function renderPicksStats(stats) {
    const items = [
      ['packs saved', stats.packsSaved],
      ['WAV renders', stats.wavExports],
      ['slice packs', stats.slicePackExports],
      ['share views', stats.shareViews],
      ['picks views', stats.picksViews]
    ];
    const fragment = document.createDocumentFragment();
    for (const [label, value] of items) {
      const pill = el('span', 'stat-pill');
      pill.append(el('strong', '', String(Number.isFinite(Number(value)) ? Number(value) : 0)), label);
      fragment.appendChild(pill);
    }
    ui.picksStats.replaceChildren(fragment);
  }

  function picksEmptyPanel() {
    const p = el('p', 'state-panel');
    p.append('No packs saved yet. ');
    const a = el('a', '', 'Open the sampler');
    a.href = '/';
    p.append(a, ' and save the first one.');
    return p;
  }

  function renderPicksCards(packs) {
    if (!packs.length) {
      ui.picksList.replaceChildren(picksEmptyPanel());
      return;
    }
    const fragment = document.createDocumentFragment();
    for (const pack of packs) {
      const settings = normalizeLoadedSettings(pack.settings);
      const n = Math.max(0, (Array.isArray(pack.slicePoints) ? pack.slicePoints.length : 1) - 1);
      const pattern = Array.isArray(pack.pattern) ? pack.pattern : [];
      const hits = pattern.filter((v) => Number.isInteger(v)).length;
      const loopSeconds = Number.isFinite(Number(pack.loopSeconds))
        ? Number(pack.loopSeconds)
        : settings.loopMode === 'bars'
          ? (settings.bars * 4 * 60) / settings.bpm
          : settings.seconds;
      const card = el('article', 'pick-card');
      const top = el('div', 'pick-top');
      top.append(el('span', 'chip', `${n} slice${n === 1 ? '' : 's'}`), el('span', 'pick-date', formatPickDate(pack.createdAt)));
      const name = el('h2', 'pick-name', pack.name || 'Untitled pack');
      const meta = el(
        'p',
        'pick-meta',
        `${loopSeconds.toFixed(2)} s loop · ${settings.bpm} BPM · Pitch ${settings.pitch > 0 ? '+' : ''}${settings.pitch} st · Speed ${settings.speed.toFixed(2)}× · Swing ${settings.swing}%`
      );
      const cells = buildPatternCells(pattern, n);
      cells.classList.add('pick-pattern');
      const slices = el('p', 'pick-slices', `${hits} pattern hit${hits === 1 ? '' : 's'} · ${n} playable pad${n === 1 ? '' : 's'}`);
      const link = el('a', 'pick-link');
      link.href = `/p/${encodeURIComponent(pack.id)}`;
      link.append(el('span', '', 'Open pack'), el('span', '', '→'));
      card.append(top, name, meta, cells, slices, link);
      fragment.appendChild(card);
    }
    ui.picksList.replaceChildren(fragment);
  }

  async function showPicks() {
    document.title = 'Public picks — Chopline';
    ui.viewHome.hidden = true;
    ui.viewPicks.hidden = false;
    setActiveNav('picks');
    ui.picksStats.replaceChildren(el('p', 'state-inline', 'Loading counters…'));
    ui.picksList.replaceChildren(el('p', 'state-panel', 'Loading picks…'));
    try {
      const response = await fetch('/api/picks', {
        headers: { Accept: 'application/json' },
        cache: 'no-store'
      });
      const data = await response.json().catch(() => null);
      if (!response.ok || !data || !data.ok) {
        throw new Error(data && data.message ? data.message : 'Could not load picks right now.');
      }
      renderPicksStats(data.stats || {});
      renderPicksCards(Array.isArray(data.packs) ? data.packs : []);
    } catch (error) {
      ui.picksStats.replaceChildren(el('p', 'state-inline', 'Counters are not available right now.'));
      const panel = el('p', 'state-panel');
      const retry = el('button', 'btn', 'Try again');
      retry.type = 'button';
      retry.addEventListener('click', showPicks);
      panel.append(error && error.message ? error.message : 'Could not load picks right now.', el('br'), retry);
      ui.picksList.replaceChildren(panel);
    }
  }

  /* ---------- Wiring ---------- */

  function setLoopMode(mode) {
    if (mode !== 'bars' && mode !== 'seconds') return;
    if (mode === state.settings.loopMode) return;
    if (state.isRecording || state.isRendering || state.isSaving) return;
    if (state.isPlaying) stopPattern({ silent: true });
    const current = loopDuration();
    state.settings.loopMode = mode;
    if (mode === 'seconds') {
      state.settings.seconds = clamp(roundTo(current, 1), MIN_LOOP, MAX_LOOP);
    } else {
      const barLength = (4 * 60) / state.settings.bpm;
      let best = 1;
      let bestDiff = Infinity;
      for (const b of BARS_ALLOWED) {
        const diff = Math.abs(b * barLength - current);
        if (diff < bestDiff) {
          bestDiff = diff;
          best = b;
        }
      }
      state.settings.bars = best;
    }
    renderReadouts();
    syncControls();
    announce(`Loop length is now set in ${mode}.`);
  }

  function bindEvents() {
    ui.fileInput.addEventListener('change', () => {
      const file = ui.fileInput.files && ui.fileInput.files[0];
      if (!file) return;
      ui.fileInput.value = '';
      loadFile(file);
    });

    ui.dropzone.addEventListener('click', (event) => {
      if (event.target.closest('label, input, button, a')) return;
      if (!ui.fileInput.disabled) ui.fileInput.click();
    });

    let dragDepth = 0;
    const hasFileDrag = (event) => {
      const dt = event.dataTransfer;
      return Boolean(dt && Array.from(dt.types || []).includes('Files'));
    };
    const showOverlay = () => {
      ui.dropOverlay.hidden = false;
      ui.dropzone.classList.add('is-over');
    };
    const hideOverlay = () => {
      dragDepth = 0;
      ui.dropOverlay.hidden = true;
      ui.dropzone.classList.remove('is-over');
    };
    window.addEventListener('dragenter', (event) => {
      if (!hasFileDrag(event)) return;
      event.preventDefault();
      dragDepth += 1;
      showOverlay();
    });
    window.addEventListener('dragover', (event) => {
      if (!hasFileDrag(event)) return;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
    });
    window.addEventListener('dragleave', () => {
      if (!dragDepth) return;
      dragDepth = Math.max(0, dragDepth - 1);
      if (dragDepth === 0) hideOverlay();
    });
    window.addEventListener('drop', (event) => {
      if (!hasFileDrag(event)) return;
      event.preventDefault();
      const file = event.dataTransfer && event.dataTransfer.files ? event.dataTransfer.files[0] : null;
      hideOverlay();
      if (file) loadFile(file);
    });

    window.addEventListener('paste', (event) => {
      const files = event.clipboardData && event.clipboardData.files;
      if (!files || !files.length) return;
      if (state.isRendering || state.isSaving) return;
      event.preventDefault();
      loadFile(files[0]);
    });

    ui.autoSliceBtn.addEventListener('click', applyAutoSlice);
    ui.addCutBtn.addEventListener('click', () => {
      if (!hasAudio() || state.isRecording || state.isRendering || state.isSaving) return;
      const i = clamp(state.selectedPad, 0, sliceCount() - 1);
      const mid = (state.boundaries[i] + state.boundaries[i + 1]) / 2;
      addCutAt(mid);
    });
    ui.removeCutBtn.addEventListener('click', removeSelectedCut);
    ui.snapBtn.addEventListener('click', toggleSnap);

    ui.sensitivity.addEventListener('input', () => {
      state.sensitivity = clamp(Math.round(Number(ui.sensitivity.value) || 0), 0, 100);
      ui.sensitivityOut.textContent = String(state.sensitivity);
    });
    ui.sensitivity.addEventListener('change', () => {
      if (!hasAudio() || state.isRecording || state.isRendering || state.isSaving) return;
      applyAutoSlice();
    });

    ui.waveform.addEventListener('pointerdown', onWavePointerDown);
    ui.waveform.addEventListener('pointermove', onWavePointerMove);
    ui.waveform.addEventListener('pointerup', onWavePointerUp);
    ui.waveform.addEventListener('pointercancel', onWavePointerCancel);

    ui.loopModeBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        if (btn.disabled) return;
        setLoopMode(btn.dataset.loopMode);
      });
    });
    ui.barsInput.addEventListener('change', () => {
      if (ui.barsInput.disabled) return;
      const bars = Number(ui.barsInput.value);
      if (!BARS_ALLOWED.includes(bars)) return;
      if (state.isPlaying) stopPattern({ silent: true });
      state.settings.bars = bars;
      renderReadouts();
      announce(`Loop length set to ${bars} bar${bars === 1 ? '' : 's'}.`);
    });
    ui.bpmInput.addEventListener('input', () => {
      if (ui.bpmInput.disabled) return;
      if (state.isPlaying) stopPattern({ silent: true });
      state.settings.bpm = clamp(Math.round(Number(ui.bpmInput.value) || 120), 60, 200);
      renderReadouts();
    });
    ui.secondsInput.addEventListener('input', () => {
      if (ui.secondsInput.disabled) return;
      if (state.isPlaying) stopPattern({ silent: true });
      state.settings.seconds = clamp(roundTo(Number(ui.secondsInput.value) || 2, 1), MIN_LOOP, MAX_LOOP);
      renderReadouts();
    });
    ui.pitchInput.addEventListener('input', () => {
      if (ui.pitchInput.disabled) return;
      state.settings.pitch = clamp(Math.round(Number(ui.pitchInput.value) || 0), -12, 12);
      renderReadouts();
    });
    ui.speedInput.addEventListener('input', () => {
      if (ui.speedInput.disabled) return;
      state.settings.speed = clamp(roundTo(Number(ui.speedInput.value) || 1, 2), 0.5, 2);
      renderReadouts();
    });
    ui.swingInput.addEventListener('input', () => {
      if (ui.swingInput.disabled) return;
      state.settings.swing = clamp(Math.round(Number(ui.swingInput.value) || 0), 0, 60);
      renderReadouts();
    });

    ui.sliceGain.addEventListener('input', () => {
      if (ui.sliceGain.disabled || !hasAudio()) return;
      const props = state.sliceProps[state.selectedPad];
      if (!props) return;
      props.gain = clamp(roundTo(Number(ui.sliceGain.value) / 100, 2), 0, 1.5);
      ui.sliceGainOut.textContent = `${Math.round(props.gain * 100)}%`;
      renderPads();
    });
    ui.sliceNudge.addEventListener('input', () => {
      if (ui.sliceNudge.disabled || !hasAudio()) return;
      const props = state.sliceProps[state.selectedPad];
      if (!props) return;
      props.nudgeMs = clamp(Math.round(Number(ui.sliceNudge.value) || 0), -100, 100);
      state.reverseCache.clear();
      renderSelection();
      renderPads();
    });
    ui.reverseBtn.addEventListener('click', () => {
      if (ui.reverseBtn.disabled || !hasAudio()) return;
      const props = state.sliceProps[state.selectedPad];
      if (!props) return;
      props.reverse = !props.reverse;
      state.reverseCache.clear();
      renderSelection();
      renderPads();
      announce(props.reverse ? `Slice ${state.selectedPad + 1} reversed.` : `Slice ${state.selectedPad + 1} back to normal.`);
    });

    ui.clearPatternBtn.addEventListener('click', () => {
      if (ui.clearPatternBtn.disabled) return;
      if (state.isPlaying) stopPattern({ silent: true });
      state.pattern = new Array(STEPS).fill(null);
      renderSteps();
      syncControls();
      setExportStatus('Pattern cleared.', '');
      announce('Pattern cleared.');
    });
    ui.playBtn.addEventListener('click', () => {
      if (ui.playBtn.disabled) return;
      if (state.isPlaying) stopPattern();
      else startPattern();
    });
    ui.renderBtn.addEventListener('click', renderPattern);
    ui.recordBtn.addEventListener('click', () => {
      if (state.isRecording) finishRecording();
      else startRecording();
    });
    ui.slicePackBtn.addEventListener('click', exportSlicePack);
    ui.savePackBtn.addEventListener('click', savePack);
    ui.packName.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        if (!ui.savePackBtn.disabled) savePack();
      }
    });

    document.addEventListener('keydown', (event) => {
      if (event.repeat || event.ctrlKey || event.metaKey || event.altKey) return;
      if (!ui.viewPicks.hidden) return;
      const target = event.target;
      if (
        target &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable)
      ) {
        return;
      }
      const key = (event.key || '').toLowerCase();
      const idx = PAD_KEYS.indexOf(key);
      if (idx === -1) return;
      if (!hasAudio() || idx >= sliceCount()) return;
      event.preventDefault();
      handlePadPress(idx);
    });

    let redrawQueued = false;
    const queueRedraw = () => {
      if (redrawQueued || !hasAudio()) return;
      redrawQueued = true;
      window.requestAnimationFrame(() => {
        redrawQueued = false;
        if (!hasAudio()) return;
        renderWaveform();
        for (let i = 0; i < sliceCount(); i += 1) drawPadWave(i);
      });
    };
    if ('ResizeObserver' in window) {
      const observer = new ResizeObserver(queueRedraw);
      observer.observe(ui.waveStage);
      observer.observe(ui.pads);
    } else {
      window.addEventListener('resize', queueRedraw);
    }
  }

  function cacheUi() {
    const ids = {
      viewHome: 'view-home',
      viewPicks: 'view-picks',
      sharePanel: 'share-panel',
      picksStats: 'picks-stats',
      picksList: 'picks-list',
      loadStatus: 'load-status',
      dropzone: 'dropzone',
      fileInput: 'file-input',
      dropTitle: 'drop-title',
      dropHint: 'drop-hint',
      fileBtn: 'file-btn',
      dropOverlay: 'drop-overlay',
      waveform: 'waveform',
      waveStage: 'wave-stage',
      waveEmpty: 'wave-empty',
      autoSliceBtn: 'auto-slice-btn',
      addCutBtn: 'add-cut-btn',
      removeCutBtn: 'remove-cut-btn',
      snapBtn: 'snap-btn',
      sensRow: 'sens-row',
      sensitivity: 'sensitivity',
      sensitivityOut: 'sensitivity-out',
      waveHint: 'wave-hint',
      sliceReadout: 'slice-readout',
      pads: 'pads',
      steps: 'steps',
      clearPatternBtn: 'clear-pattern-btn',
      playBtn: 'play-btn',
      playIcon: 'play-icon',
      playBtnLabel: 'play-btn-label',
      seqHint: 'seq-hint',
      loopReadout: 'loop-readout',
      barsField: 'bars-field',
      barsInput: 'bars-input',
      secondsField: 'seconds-field',
      secondsInput: 'seconds-input',
      secondsOut: 'seconds-out',
      bpmField: 'bpm-field',
      bpmInput: 'bpm-input',
      bpmOut: 'bpm-out',
      loopHint: 'loop-hint',
      selectedSliceChip: 'selected-slice-chip',
      sliceInfo: 'slice-info',
      sliceGain: 'slice-gain',
      sliceGainOut: 'slice-gain-out',
      sliceNudge: 'slice-nudge',
      sliceNudgeOut: 'slice-nudge-out',
      reverseBtn: 'reverse-btn',
      pitchInput: 'pitch-input',
      pitchOut: 'pitch-out',
      speedInput: 'speed-input',
      speedOut: 'speed-out',
      swingInput: 'swing-input',
      swingOut: 'swing-out',
      renderBtn: 'render-btn',
      recordBtn: 'record-btn',
      recordBtnLabel: 'record-btn-label',
      slicePackBtn: 'slice-pack-btn',
      exportHint: 'export-hint',
      exportStatus: 'export-status',
      packName: 'pack-name',
      savePackBtn: 'save-pack-btn',
      saveResult: 'save-result',
      srStatus: 'sr-status'
    };
    for (const [key, id] of Object.entries(ids)) ui[key] = document.getElementById(id);
    ui.loopModeBtns = $$('.seg');
  }

  function setActiveNav(name) {
    $$('.site-nav a[data-nav]').forEach((link) => {
      if (link.dataset.nav === name) link.setAttribute('aria-current', 'page');
      else link.removeAttribute('aria-current');
    });
  }

  function init() {
    cacheUi();
    buildPads();
    buildSteps();
    bindEvents();
    state.settings = { ...DEFAULT_SETTINGS };
    syncInputsFromSettings();
    updateLoadPrompt();
    renderAll();

    const path = location.pathname.replace(/\/+$/, '') || '/';
    if (path === '/picks') {
      showPicks();
      return;
    }
    ui.viewHome.hidden = false;
    ui.viewPicks.hidden = true;
    setActiveNav('sampler');
    document.title = 'Chopline — free browser loop slicer + 8-pad sampler';
    const match = path.match(/^\/p\/(cp_[a-z0-9]{10})$/);
    if (match) {
      loadSharedPack(match[1]);
      return;
    }
    if (path !== '/' && path !== '/index.html') history.replaceState({}, '', '/');
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
