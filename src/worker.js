// Chopline Worker: serves the static app and the pack API, both backed by D1.
// Static files (HTML, CSS, JS, icon) live in the site_assets table and are cached per isolate.

let staticCache = null;

const MAX_JSON_BYTES = 24 * 1024;
const PACK_ID_RE = /^cp_[a-z0-9]{10}$/;
const HASH_RE = /^[0-9a-f]{64}$/;
const AUDIO_KEYS = ['audio', 'audioData', 'audio_data', 'wav', 'file', 'samples', 'buffer'];
const BARS_ALLOWED = [1, 2, 4];

const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "media-src 'self' blob:",
  "connect-src 'self'",
  "font-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'"
].join('; ');

const SECURITY_HEADERS = {
  'content-security-policy': CSP,
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'referrer-policy': 'strict-origin-when-cross-origin',
  'permissions-policy': 'camera=(), microphone=(), geolocation=(), payment=()'
};

class ApiError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function baseHeaders(extra = {}) {
  return { ...SECURITY_HEADERS, ...extra };
}

function json(data, status = 200, extra = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: baseHeaders({
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      ...extra
    })
  });
}

function jsonError(status, code, message, extra = {}) {
  return json({ ok: false, error: code, message }, status, extra);
}

function textResponse(body, status, extra = {}) {
  return new Response(body, {
    status,
    headers: baseHeaders({ 'content-type': 'text/plain; charset=utf-8', ...extra })
  });
}

function roundTo(value, places) {
  const m = 10 ** places;
  return Math.round(value * m) / m;
}

function cleanText(value, maxLength) {
  if (typeof value !== 'string') return '';
  const cleaned = value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  return Array.from(cleaned).slice(0, maxLength).join('');
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function validatePack(body) {
  if (!isPlainObject(body)) {
    throw new ApiError(400, 'validation_error', 'Send a JSON object with the pack recipe.');
  }
  if (AUDIO_KEYS.some((key) => Object.prototype.hasOwnProperty.call(body, key))) {
    throw new ApiError(400, 'audio_not_accepted', 'Audio upload is not accepted. Packs store the recipe only.');
  }

  const name = cleanText(body.name, 64);
  if (!name) {
    throw new ApiError(400, 'validation_error', 'Pack name is required (1 to 64 characters).');
  }

  const contentHash = typeof body.contentHash === 'string' ? body.contentHash.toLowerCase() : '';
  if (!HASH_RE.test(contentHash)) {
    throw new ApiError(400, 'validation_error', 'contentHash must be a SHA-256 hex string.');
  }

  const duration = Number(body.duration);
  if (!Number.isFinite(duration) || duration < 1 || duration > 30) {
    throw new ApiError(400, 'validation_error', 'duration must be between 1 and 30 seconds.');
  }
  const cleanDuration = roundTo(duration, 6);

  if (!Array.isArray(body.slicePoints) || body.slicePoints.length < 2 || body.slicePoints.length > 9) {
    throw new ApiError(400, 'validation_error', 'slicePoints must hold 2 to 9 values (1 to 8 slices).');
  }
  const slicePoints = body.slicePoints.map((p) => Number(p));
  if (slicePoints.some((p) => !Number.isFinite(p))) {
    throw new ApiError(400, 'validation_error', 'slicePoints must be numbers.');
  }
  slicePoints[0] = 0;
  slicePoints[slicePoints.length - 1] = cleanDuration;
  for (let i = 0; i < slicePoints.length; i += 1) {
    if (slicePoints[i] < 0 || slicePoints[i] > cleanDuration) {
      throw new ApiError(400, 'validation_error', 'slicePoints must stay inside the loop.');
    }
    slicePoints[i] = roundTo(slicePoints[i], 6);
    if (i > 0 && slicePoints[i] - slicePoints[i - 1] < 0.02) {
      throw new ApiError(400, 'validation_error', 'Each slice must be at least 0.02 seconds long.');
    }
  }

  const sliceCount = slicePoints.length - 1;
  if (!Array.isArray(body.slices) || body.slices.length !== sliceCount) {
    throw new ApiError(400, 'validation_error', 'slices must have one entry per slice.');
  }
  const slices = body.slices.map((slice) => {
    if (!isPlainObject(slice)) {
      throw new ApiError(400, 'validation_error', 'Each slice entry must be an object.');
    }
    const gain = Number(slice.gain);
    const nudgeMs = Number(slice.nudgeMs);
    if (typeof slice.reverse !== 'boolean') {
      throw new ApiError(400, 'validation_error', 'slice.reverse must be true or false.');
    }
    if (!Number.isFinite(gain) || gain < 0 || gain > 1.5) {
      throw new ApiError(400, 'validation_error', 'slice.gain must be between 0 and 1.5.');
    }
    if (!Number.isFinite(nudgeMs) || nudgeMs < -100 || nudgeMs > 100) {
      throw new ApiError(400, 'validation_error', 'slice.nudgeMs must be between -100 and 100.');
    }
    return {
      reverse: slice.reverse,
      gain: roundTo(gain, 3),
      nudgeMs: roundTo(nudgeMs, 1)
    };
  });

  if (!Array.isArray(body.pattern) || body.pattern.length !== 16) {
    throw new ApiError(400, 'validation_error', 'pattern must have 16 steps.');
  }
  const pattern = body.pattern.map((step) => {
    if (step === null) return null;
    if (!Number.isInteger(step) || step < 0 || step >= sliceCount) {
      throw new ApiError(400, 'validation_error', 'Each pattern step must be null or a valid pad index.');
    }
    return step;
  });

  if (!isPlainObject(body.settings)) {
    throw new ApiError(400, 'validation_error', 'settings must be an object.');
  }
  const s = body.settings;
  const pitch = Number(s.pitch);
  const speed = Number(s.speed);
  const swing = Number(s.swing);
  const bars = Number(s.bars);
  const seconds = Number(s.seconds);
  const bpm = Number(s.bpm);
  if (!Number.isInteger(pitch) || pitch < -12 || pitch > 12) {
    throw new ApiError(400, 'validation_error', 'settings.pitch must be an integer from -12 to 12.');
  }
  if (!Number.isFinite(speed) || speed < 0.5 || speed > 2) {
    throw new ApiError(400, 'validation_error', 'settings.speed must be between 0.5 and 2.');
  }
  if (!Number.isFinite(swing) || swing < 0 || swing > 60) {
    throw new ApiError(400, 'validation_error', 'settings.swing must be between 0 and 60.');
  }
  if (s.loopMode !== 'bars' && s.loopMode !== 'seconds') {
    throw new ApiError(400, 'validation_error', 'settings.loopMode must be bars or seconds.');
  }
  if (!Number.isInteger(bars) || !BARS_ALLOWED.includes(bars)) {
    throw new ApiError(400, 'validation_error', 'settings.bars must be 1, 2, or 4.');
  }
  if (!Number.isFinite(seconds) || seconds < 1 || seconds > 30) {
    throw new ApiError(400, 'validation_error', 'settings.seconds must be between 1 and 30.');
  }
  if (!Number.isInteger(bpm) || bpm < 60 || bpm > 200) {
    throw new ApiError(400, 'validation_error', 'settings.bpm must be an integer from 60 to 200.');
  }
  if (typeof s.snap !== 'boolean') {
    throw new ApiError(400, 'validation_error', 'settings.snap must be true or false.');
  }
  const cleanSettings = {
    pitch,
    speed: roundTo(speed, 3),
    swing: roundTo(swing, 1),
    loopMode: s.loopMode,
    bars,
    seconds: roundTo(seconds, 2),
    bpm,
    snap: s.snap
  };
  const loopSeconds = cleanSettings.loopMode === 'bars'
    ? (cleanSettings.bars * 4 * 60) / cleanSettings.bpm
    : cleanSettings.seconds;
  if (loopSeconds > 30.001 || loopSeconds < 1) {
    throw new ApiError(400, 'validation_error', 'Loop length must work out to between 1 and 30 seconds.');
  }

  return {
    name,
    contentHash,
    duration: cleanDuration,
    slicePoints,
    slices,
    pattern,
    settings: cleanSettings
  };
}

function parseJsonColumn(value, fallback) {
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

function rowToPack(row) {
  const settings = parseJsonColumn(row.settings, {});
  const loopSeconds = settings.loopMode === 'bars'
    ? (Number(settings.bars) * 4 * 60) / Number(settings.bpm)
    : Number(settings.seconds);
  return {
    id: row.pack_id,
    name: row.name,
    contentHash: row.content_hash,
    duration: row.duration,
    slicePoints: parseJsonColumn(row.slice_points, []),
    slices: parseJsonColumn(row.slices, []),
    pattern: parseJsonColumn(row.pattern, []),
    settings,
    loopSeconds: roundTo(loopSeconds, 6),
    createdAt: row.created_at,
    sharePath: `/p/${row.pack_id}`
  };
}

function newPackId() {
  const alphabet = 'abcdefghjkmnpqrstuvwxyz23456789';
  const bytes = crypto.getRandomValues(new Uint8Array(10));
  let id = 'cp_';
  for (const byte of bytes) id += alphabet[byte % alphabet.length];
  return id;
}

async function readJsonBody(request) {
  const contentType = (request.headers.get('content-type') || '').toLowerCase();
  if (!contentType.includes('application/json')) {
    throw new ApiError(415, 'unsupported_media_type', 'Send JSON with Content-Type: application/json.');
  }
  const declared = Number(request.headers.get('content-length') || 0);
  if (declared > MAX_JSON_BYTES) {
    throw new ApiError(413, 'payload_too_large', 'The pack recipe is too large. Audio is not accepted.');
  }
  const raw = await request.text();
  if (new TextEncoder().encode(raw).length > MAX_JSON_BYTES) {
    throw new ApiError(413, 'payload_too_large', 'The pack recipe is too large. Audio is not accepted.');
  }
  try {
    return JSON.parse(raw);
  } catch {
    throw new ApiError(400, 'invalid_json', 'The request body is not valid JSON.');
  }
}

async function bumpCounter(db, name) {
  await db.prepare('UPDATE counters SET value = value + 1 WHERE name = ?').bind(name).run();
}

async function readStats(db) {
  const { results } = await db.prepare('SELECT name, value FROM counters').all();
  const map = {};
  for (const row of results || []) map[row.name] = Number(row.value) || 0;
  return {
    packsSaved: map.packs_saved || 0,
    shareViews: map.share_views || 0,
    picksViews: map.picks_views || 0,
    wavExports: map.wav_exports || 0,
    slicePackExports: map.slice_pack_exports || 0
  };
}

async function loadStatic(env) {
  if (staticCache) return staticCache;
  const { results } = await env.DB.prepare('SELECT name, content_type, body, build_id FROM site_assets').all();
  const assets = {};
  let buildId = '';
  for (const row of results || []) {
    assets[row.name] = { body: row.body, contentType: row.content_type };
    if (row.build_id) buildId = row.build_id;
  }
  staticCache = { assets, buildId };
  return staticCache;
}

async function handleApi(request, env, url, pathname, ctx) {
  const method = request.method;
  if (!env.DB) {
    return jsonError(503, 'database_unavailable', 'The pack database is not bound to this Worker.');
  }

  if (pathname === '/api/health') {
    if (method !== 'GET' && method !== 'HEAD') {
      return jsonError(405, 'method_not_allowed', 'Use GET.', { Allow: 'GET, HEAD' });
    }
    try {
      await env.DB.prepare('SELECT 1 AS ok').first();
    } catch (error) {
      console.error('Health check failed', error);
      return jsonError(503, 'database_unavailable', 'The pack database did not answer.');
    }
    const assets = await loadStatic(env);
    const assetCount = Object.keys(assets.assets).length;
    if (!assets.assets['/index.html'] || assetCount < 4) {
      return jsonError(503, 'assets_unavailable', 'The app files are not loaded in the database yet.');
    }
    return json({
      ok: true,
      service: 'chopline',
      db: true,
      assets: assetCount,
      build: assets.buildId,
      time: new Date().toISOString()
    });
  }

  if (pathname === '/api/stats') {
    if (method !== 'GET') return jsonError(405, 'method_not_allowed', 'Use GET.', { Allow: 'GET' });
    return json({ ok: true, stats: await readStats(env.DB) });
  }

  if (pathname === '/api/picks') {
    if (method !== 'GET') return jsonError(405, 'method_not_allowed', 'Use GET.', { Allow: 'GET' });
    await bumpCounter(env.DB, 'picks_views');
    const { results } = await env.DB.prepare(
      'SELECT * FROM packs ORDER BY created_at DESC, pack_id DESC LIMIT 24'
    ).all();
    const stats = await readStats(env.DB);
    return json({ ok: true, packs: (results || []).map(rowToPack), stats });
  }

  if (pathname === '/api/packs') {
    if (method !== 'POST') return jsonError(405, 'method_not_allowed', 'Use POST.', { Allow: 'POST' });
    const body = await readJsonBody(request);
    const pack = validatePack(body);
    const packId = newPackId();
    const createdAt = new Date().toISOString();

    const insert = await env.DB.prepare(
      `INSERT INTO packs
        (pack_id, name, content_hash, duration, slice_points, slices, pattern, settings, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(content_hash) DO NOTHING`
    ).bind(
      packId,
      pack.name,
      pack.contentHash,
      pack.duration,
      JSON.stringify(pack.slicePoints),
      JSON.stringify(pack.slices),
      JSON.stringify(pack.pattern),
      JSON.stringify(pack.settings),
      createdAt
    ).run();
    const inserted = Boolean(insert.meta && insert.meta.changes > 0);

    if (inserted) {
      await env.DB.batch([
        env.DB.prepare(
          `INSERT OR IGNORE INTO pack_registry (content_hash, pack_id, created_at)
           SELECT content_hash, pack_id, created_at FROM packs WHERE content_hash = ?`
        ).bind(pack.contentHash),
        env.DB.prepare("UPDATE counters SET value = value + 1 WHERE name = 'packs_saved'")
      ]);
    }

    const row = await env.DB.prepare('SELECT * FROM packs WHERE content_hash = ?')
      .bind(pack.contentHash)
      .first();
    if (!row) throw new Error('Pack insert did not return a row.');
    const saved = rowToPack(row);
    return json(
      { ok: true, pack: saved, existing: !inserted, sharePath: saved.sharePath },
      inserted ? 201 : 200,
      inserted ? { Location: saved.sharePath } : {}
    );
  }

  const packMatch = pathname.match(/^\/api\/packs\/([^/]+)$/);
  if (packMatch) {
    if (method !== 'GET') return jsonError(405, 'method_not_allowed', 'Use GET.', { Allow: 'GET' });
    const id = packMatch[1];
    if (!PACK_ID_RE.test(id)) return jsonError(404, 'not_found', 'No pack exists with that id.');
    const row = await env.DB.prepare('SELECT * FROM packs WHERE pack_id = ?').bind(id).first();
    if (!row) return jsonError(404, 'not_found', 'No pack exists with that id.');
    if (url.searchParams.get('view') === '1') {
      ctx?.waitUntil?.(bumpCounter(env.DB, 'share_views').catch(() => {}));
    }
    return json({ ok: true, pack: rowToPack(row) });
  }

  if (pathname === '/api/events') {
    if (method !== 'POST') return jsonError(405, 'method_not_allowed', 'Use POST.', { Allow: 'POST' });
    const body = await readJsonBody(request);
    const map = { wav_export: 'wav_exports', slice_pack_export: 'slice_pack_exports' };
    const counter = isPlainObject(body) && typeof body.event === 'string' ? map[body.event] : null;
    if (!counter) {
      throw new ApiError(400, 'validation_error', 'event must be wav_export or slice_pack_export.');
    }
    await bumpCounter(env.DB, counter);
    return json({ ok: true, event: body.event });
  }

  return jsonError(404, 'not_found', 'No API route matches that path.');
}

async function serveStatic(request, pathname, env) {
  const method = request.method;
  if (method !== 'GET' && method !== 'HEAD') {
    return textResponse('Method not allowed.', 405, { Allow: 'GET, HEAD' });
  }

  let key = pathname;
  if (key === '/') key = '/index.html';
  if (key === '/picks' || key === '/p' || key.startsWith('/p/')) key = '/index.html';
  const loaded = await loadStatic(env);
  const asset = loaded.assets[key];
  if (!asset) {
    return textResponse('Not found.', 404);
  }

  const isHtml = asset.contentType.startsWith('text/html');
  const headers = baseHeaders({
    'content-type': asset.contentType,
    'cache-control': isHtml ? 'no-cache' : 'public, max-age=0, must-revalidate',
    'x-chopline-build': loaded.buildId
  });
  return new Response(method === 'HEAD' ? null : asset.body, { status: 200, headers });
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    let pathname = url.pathname;
    if (pathname.length > 1 && pathname.endsWith('/')) pathname = pathname.slice(0, -1);

    try {
      if (pathname === '/api' || pathname.startsWith('/api/')) {
        return await handleApi(request, env, url, pathname, ctx);
      }
      return await serveStatic(request, pathname, env);
    } catch (error) {
      if (error instanceof ApiError) {
        return jsonError(error.status, error.code, error.message);
      }
      console.error('Unhandled error', error && error.stack ? error.stack : error);
      if (pathname.startsWith('/api/')) {
        return jsonError(500, 'server_error', 'Something went wrong on the server. Try again.');
      }
      return textResponse('Something went wrong.', 500);
    }
  }
};
