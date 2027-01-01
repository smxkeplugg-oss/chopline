/* Chopline — browser loop slicer and 8-pad sampler. All audio work stays local. */
(() => {
  'use strict';

  const MAX_SLICES = 8;
  const STEPS = 16;
  const MIN_LOOP = 1;
  const MAX_LOOP = 30;
  const MIN_GAP = 0.04;
  const PAD_KEYS = ['a', 's', 'd', 'f', 'g', 'h', 'j', 'k'];
  const PAD_KEY_LABELS = ['A', 'S', 'D', 'F', 'G', 'H', 'J', 'K'];
  const SLICE_COLORS = ['#d8ff45', '#ff7a59', '#ffc857', '#6fe3d2', '#7fb8ff', '#c5a3ff', '#ff9bc2', '#f3f0e4'];
  const BARS_ALLOWED = [1, 2, 4];
  const DEFAULT_SETTINGS = { pitch: 0, speed: 1, swing: 0, loopMode: 'bars', bars: 1, seconds: 2, bpm: 120, snap: true };
  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));
  const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
  const roundTo = (value, places) => {
    const m = 10 ** places;
    return Math.round(value * m) / m;
  };
  const r4 = (value) => roundTo(value, 4);
  const pad2 = (value) => String(value).padStart(2, '0');
  const el = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  };

  const ui = {};
  let audioCtx = null;

  const state = {
    audioBuffer: null,
    peaks: null,
    duration: 0,
    fileName: '',
    contentHash: '',
    boundaries: [],
    sliceProps: [],
    pattern: new Array(STEPS).fill(null),
    settings: { ...DEFAULT_SETTINGS },
    selectedPad: 0,
    selectedBoundary: -1,
    sensitivity: 55,
    dragBoundary: -1,
    dragMoved: false,
    pointerDownInfo: null,
    isPlaying: false,
    playTimer: null,
    playRaf: null,
    playStep: -1,
    playheadEvents: [],
    nextStep: 0,
    nextStepTime: 0,
    activeSources: new Set(),
    isRecording: false,
    recEvents: [],
    recStartCtx: 0,
    recStopTimer: null,
    recTicker: null,
    isRendering: false,
    renderMode: '',
    isSaving: false,
    loadToken: 0,
    pendingPack: null,
    sharedPack: null,
    reverseCache: new Map(),
    padRefs: [],
    stepBtns: []
  };

  function hasAudio() {
    return Boolean(state.audioBuffer) && state.boundaries.length >= 2;
  }

  function sliceCount() {
    return Math.max(0, state.boundaries.length - 1);
  }

  function loopDuration() {
    const s = state.settings;
    if (s.loopMode === 'bars') return (s.bars * 4 * 60) / s.bpm;
    return s.seconds;
  }

  function defaultSliceProps() {
    return { reverse: false, gain: 1, nudgeMs: 0 };
  }

  function patternHasHits() {
    const n = sliceCount();
    return state.pattern.some((pad) => Number.isInteger(pad) && pad >= 0 && pad < n);
  }

  function setStatus(kind, message) {
    ui.loadStatus.textContent = message;
    ui.loadStatus.className = 'load-status' + (kind ? ` is-${kind}` : '');
  }

  function setExportStatus(message, kind = '') {
    ui.exportStatus.textContent = message;
    ui.exportStatus.className = 'export-status' + (kind ? ` is-${kind}` : '');
  }

  function setShareStatus(message, kind = '') {
    if (!ui.sharePanel) return;
    const node = $('#share-status', ui.sharePanel);
    if (!node) return;
    node.textContent = message;
    node.className = 'share-status' + (kind ? ` is-${kind}` : '');
  }

  function announce(message) {
    if (!ui.srStatus) return;
    ui.srStatus.textContent = '';
    window.setTimeout(() => {
      ui.srStatus.textContent = message;
    }, 20);
  }

  /* ---------- Audio context and offline helpers ---------- */

  function getAudioCtx() {
    if (!audioCtx) {
      const Ctor = window.AudioContext || window.webkitAudioContext;
      if (!Ctor) throw new Error('This browser does not support Web Audio.');
      audioCtx = new Ctor();
    }
    return audioCtx;
  }

  function resumeAudio() {
    const ctx = getAudioCtx();
    if (ctx.state === 'suspended') ctx.resume().catch(() => {});
    return ctx;
  }

  function offlineCtor() {
    return window.OfflineAudioContext || window.webkitOfflineAudioContext;
  }

  /* ---------- Waveform peaks ---------- */

  function computePeaks(buffer, count = 4096) {
    const length = buffer.length;
    const buckets = Math.max(1, Math.min(count, length));
    const channels = [];
    for (let c = 0; c < buffer.numberOfChannels; c += 1) channels.push(buffer.getChannelData(c));
    const min = new Float32Array(buckets);
    const max = new Float32Array(buckets);
    for (let b = 0; b < buckets; b += 1) {
      const start = Math.floor((b * length) / buckets);
      const end = Math.max(start + 1, Math.floor(((b + 1) * length) / buckets));
      let lo = 1;
      let hi = -1;
      for (let i = start; i < end && i < length; i += 1) {
        let value = 0;
        for (let c = 0; c < channels.length; c += 1) value += channels[c][i];
        value /= channels.length;
        if (value < lo) lo = value;
        if (value > hi) hi = value;
      }
      if (lo > hi) {
        lo = 0;
        hi = 0;
      }
      min[b] = lo;
      max[b] = hi;
    }
    return { min, max, count: buckets };
  }

  function peakRange(peaks, duration, t0, t1) {
    if (!peaks || !duration) return [0, 0];
    const b0 = clamp(Math.floor((clamp(t0, 0, duration) / duration) * peaks.count), 0, peaks.count - 1);
    const b1 = clamp(Math.ceil((clamp(t1, 0, duration) / duration) * peaks.count) - 1, b0, peaks.count - 1);
    let lo = 1;
    let hi = -1;
    for (let b = b0; b <= b1; b += 1) {
      if (peaks.min[b] < lo) lo = peaks.min[b];
      if (peaks.max[b] > hi) hi = peaks.max[b];
    }
    if (lo > hi) return [0, 0];
    return [lo, hi];
  }

  /* ---------- Auto slice: energy flux transient detection ---------- */

  function evenlySplit(duration, parts = 4) {
    const points = [0];
    for (let i = 1; i < parts; i += 1) points.push(r4((duration * i) / parts));
    points.push(duration);
    return points;
  }

  function computeAutoSlice(buffer, sensitivity) {
    const duration = buffer.duration;
    const sampleRate = buffer.sampleRate;
    const length = buffer.length;
    const hop = Math.max(1, Math.round(sampleRate * 0.005));
    const frames = Math.floor(length / hop);
    if (frames < 8) return { points: evenlySplit(duration), foundTransients: false };

    const channels = [];
    for (let c = 0; c < buffer.numberOfChannels; c += 1) channels.push(buffer.getChannelData(c));
    const env = new Float32Array(frames);
    for (let f = 0; f < frames; f += 1) {
      const start = f * hop;
      const end = Math.min(length, start + hop);
      let sum = 0;
      let n = 0;
      for (let c = 0; c < channels.length; c += 1) {
        const data = channels[c];
        for (let i = start; i < end; i += 1) {
          const v = data[i];
          sum += v * v;
          n += 1;
        }
      }
      env[f] = n ? Math.sqrt(sum / n) : 0;
    }

    const flux = new Float32Array(frames);
    let mean = 0;
    let maxFlux = 0;
    for (let f = 1; f < frames; f += 1) {
      const d = env[f] - env[f - 1];
      if (d > 0) flux[f] = d;
      mean += flux[f];
      if (flux[f] > maxFlux) maxFlux = flux[f];
    }
    mean /= frames;
    let variance = 0;
    for (let f = 0; f < frames; f += 1) {
      const d = flux[f] - mean;
      variance += d * d;
    }
    const std = Math.sqrt(variance / frames);

    if (maxFlux <= 1e-5) return { points: evenlySplit(duration), foundTransients: false };

    const sens = clamp(sensitivity, 0, 100) / 100;
    const threshold = Math.max(mean + std * (1.55 - 1.4 * sens), maxFlux * 0.03 * (1 - sens));
    const candidates = [];
    for (let f = 2; f < frames - 2; f += 1) {
      if (flux[f] <= threshold) continue;
      let isPeak = true;
      for (let j = f - 2; j <= f + 2; j += 1) {
        if (j !== f && flux[j] > flux[f]) {
          isPeak = false;
          break;
        }
      }
      if (!isPeak) continue;
      const t = (f * hop) / sampleRate;
      if (t < 0.05 || t > duration - 0.05) continue;
      candidates.push({ t, score: flux[f] });
    }

    const minGap = Math.max(0.06, duration / 128);
    const edge = minGap * 0.8;
    candidates.sort((a, b) => b.score - a.score);
    const chosen = [];
    for (const c of candidates) {
      if (chosen.length >= MAX_SLICES - 1) break;
      if (c.t < edge || duration - c.t < edge) continue;
      if (chosen.some((s) => Math.abs(s.t - c.t) < minGap)) continue;
      chosen.push(c);
    }
    if (!chosen.length) return { points: evenlySplit(duration), foundTransients: false };
    chosen.sort((a, b) => a.t - b.t);
    return {
      points: [0, ...chosen.map((c) => r4(c.t)), r4(duration)],
      foundTransients: true
    };
  }
