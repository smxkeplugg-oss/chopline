# Chopline

Chopline is a free browser loop slicer and 8-pad sampler. Drop a WAV or MP3 loop, cut it, play pads, shape the sound, and export WAVs. No signup.

- Live app: https://chopline.smokemixlab.workers.dev
- Public picks: https://chopline.smokemixlab.workers.dev/picks
- Health check: https://chopline.smokemixlab.workers.dev/api/health
- Source: https://github.com/smxkeplugg-oss/chopline
- Verified source commit: `dd97c55b2c352faa7f16aaf645978f9089d04947`
- Live D1 asset build: `e87f55381e6d` (4 assets stored, database bound)

## What it does

- Loads audio by file picker, drag and drop, or clipboard paste. Accepts anything the browser can decode, from 1 to 30 seconds.
- Draws the full waveform and finds hits with transient detection. Sensitivity controls how many cuts it finds.
- Lets the user drag cut handles, tap the waveform to add a cut, remove a selected cut, and toggle Snap to the 16-step grid. Up to 8 slices.
- Maps 8 pads to keyboard keys `A S D F G H J K` and to touch. Pressing a pad plays its slice.
- Has a 16-step sequencer under the pads. Select a pad, then tap steps to place or clear it.
- Per slice: reverse, gain, and nudge. Global: pitch in semitones, speed, swing, loop length in bars or seconds, BPM.
- Renders a pattern or a recorded pad take to WAV with `OfflineAudioContext`.
- Exports every slice as a separate WAV inside one ZIP file (`chopline-slices.zip`).
- Saves a chop pack recipe to Cloudflare D1, returns a share link, lists the newest packs on `/picks`, and tracks usage counters.
- Uses one shared audio hash as a registry key. Saving the same audio again returns the first pack and stores no duplicate.
- Share links hold the recipe only: name, slice points, per-slice settings, pattern, and global settings. Audio uploads are rejected, and the server accepts no audio field.
- Phone-first layout. Checked at 390 x 844 for no sideways scroll, 48 px tap targets, and 17 px or larger body text. Includes a headphone warning line.

Landing credit line: Built by Smoke Mix Lab. smokemixlab.org

## How the audio works

Audio decoding, playback, slicing, and WAV rendering all run in the browser. The loaded file and its samples never leave the device. When a pack is saved, the browser sends only the recipe and a SHA-256 hash of the original file. Opening a shared pack asks for the same original loop on the device and checks its hash before applying the pack.

After the page has loaded, pads, pattern playback, rendering, and recording keep working if the network is cut. There is no service worker, so the page itself must be loaded from the network first.

## Stack and host

- Front end: plain HTML, CSS, and JavaScript. No external fonts, images, or libraries at runtime.
- Backend: one Cloudflare Worker named `chopline`, backed by D1 database `chopline-db`.
- Static files (`/index.html`, `/app.js`, `/styles.css`, `/favicon.svg`) are stored in the D1 table `site_assets` and served by the Worker, with a per-isolate memory cache.
- The app uses a Worker instead of a Pages project. The Worker takes the requested name `chopline` on the free tier.
- Live URL is on the `smokemixlab.workers.dev` subdomain.
- The connected Cloudflare integration exposes one account (id `0ffd02ee02c783d91df54ea6b703b74c`). It does not expose a separate `smxkeplugg-oss` Cloudflare account. The GitHub repository is under `smxkeplugg-oss`.

### D1 tables

- `packs`: one row per saved recipe. `content_hash` is unique.
- `pack_registry`: one row per audio hash, enforced by a primary key, a unique `pack_id`, and an `AFTER INSERT` trigger on `packs`.
- `counters`: `packs_saved`, `share_views`, `picks_views`, `wav_exports`, `slice_pack_exports`.
- `site_assets`: the live static files and their build id.

### API

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/api/health` | Database and asset health, asset count, build id |
| GET | `/api/stats` | Usage counters |
| GET | `/api/picks` | Newest 24 packs and counters; increments `picks_views` |
| POST | `/api/packs` | Validate and save a recipe; returns 201 for a new hash, 200 with `existing: true` for a duplicate |
| GET | `/api/packs/:id` | One pack; `?view=1` increments `share_views` |
| POST | `/api/events` | Increment `wav_export` or `slice_pack_export` |

API responses use `cache-control: no-store`. HTML, JS, CSS, and JSON responses include a content security policy and standard security headers.

## Local development

```sh
npm install
npm run build          # joins app/style parts into dist/ and syntax-checks them
npm run fixture        # writes tests/fixtures/test-loop.wav
npm run test:e2e       # real Chromium test against the live URL by default
```

- `CHOPLINE_URL=http://127.0.0.1:8787 npm run test:e2e` runs the same browser test against a local `wrangler dev` server.
- The browser test needs Playwright Chromium (`npx playwright install chromium`). On a machine without Chromium system libraries, install them first.
- Each test run creates a fresh WAV copy with one changed final sample, so it gets a new SHA-256 and can create a new pack. A live run saves one real pack and adds to the live counters.
- `wrangler.toml` points local Wrangler at D1 database `chopline-db`. Apply `schema.sql` before running locally.

### Source layout

- `src/worker.js`: Worker, static serving, API, validation, uniqueness handling.
- `public/index.html`: single-page shell for the sampler, picks, and share views.
- `public/src/app-01.js` to `app-05.js`: client code in order. `scripts/build.mjs` joins them with a newline into `dist/app.js`.
- `public/src/styles-01.css` and `styles-02.css`: styles joined into `dist/styles.css`.
- `tests/e2e.mjs`: Playwright check. `tests/make-fixture.mjs`: WAV fixture generator.
- `schema.sql`: D1 schema, safe to run again.

## Current limitations

- The slice pack is one ZIP download with one WAV per slice. It is not a set of separate downloads.
- Loops must be 1 to 30 seconds. The app supports up to 8 slices, bars of 1, 2, or 4, BPM 60 to 200, and seconds mode from 1 to 30.
- Pad recording is capped at one loop length and stops by its own timer.
- MP3 playback depends on what the browser can decode. The browser test uses a WAV fixture only.
- Only Chromium was tested.
- Live static files were placed in D1 through a one-time seed Worker that has since been replaced. The repository does not yet include an automated asset-sync command.
- The app shell is not cached for offline startup.

## Status and open items

See [SHARED_STATE.md](SHARED_STATE.md) for live status, the last verified commit, known limits, and next work.
